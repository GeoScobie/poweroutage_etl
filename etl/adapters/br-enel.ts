/**
 * Enel Brasil (Enel São Paulo, Enel Rio de Janeiro, Enel Ceará) Outage Adapter
 *
 * Official public ANEEL REN 1.137 AEM JSON servlet (no auth):
 *   GET https://www.enel.com.br/bin/enel/servlet/ocorrencias?site=pt-saopaulo | pt | pt-ceara
 *
 * Returns live per-municipality clientesTotais, clientesSemLuz, totalItems, and
 * qtdEquipeEmAtividade (~16.2M total tracked customers across BR-SP, BR-RJ, and BR-CE),
 * joined to disk-cached IBGE API v3 municipality GeoJSON polygons & centroids.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import {
  fetchBrJson,
  loadIbgeStateMunicipalities,
  parseBrazilDateTime,
  parseBrazilInt,
  stripBrazilDiacritics,
  titleCasePt,
} from '../utils/brazil.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

export interface BrEnelAdapterConfig {
  utility_id: string;
  utility_name: string;
  uf: 'SP' | 'RJ' | 'CE';
  /** Enel AEM site parameter: "pt-saopaulo", "pt" (Rio), or "pt-ceara" */
  site: 'pt-saopaulo' | 'pt' | 'pt-ceara';
  bbox: [number, number, number, number];
  fallbackCenter: GeoPoint;
}

interface EnelServletPayload {
  meta?: {
    lastUpdate?: string | null;
    totalMunicipios?: number | null;
    totalEquipes?: number | null;
    estagioOperacao?: string | null;
  };
  data?: EnelMunicipalityRow[];
}

interface EnelMunicipalityRow {
  municipio?: string | null;
  totalItems?: number | string | null;
  clientesTotais?: number | string | null;
  clientesSemLuz?: number | string | null;
  qtdEquipeEmAtividade?: number | string | null;
  qtdEquipeTotal?: number | string | null;
}

const ENEL_SERVLET_BASE = 'https://www.enel.com.br/bin/enel/servlet/ocorrencias';

/** Known Enel -> IBGE spelling aliases (diacritic-stripped uppercase). */
const ENEL_MUNI_ALIASES: Record<string, string> = {
  'EMBU': 'EMBU DAS ARTES',
  'VARGEM GRANDE': 'VARGEM GRANDE PAULISTA',
  'MOGI MIRIM': 'MOJI MIRIM',
  'PARATI': 'PARATY',
  'TRAJANO DE MORAIS': 'TRAJANO DE MORAES',
  'ITAPAGE': 'ITAPAJE',
  'ERERE': 'ERERE',
  'SAO LUIS DO CURU': 'SAO LUIS DO CURU',
  'SAO LUIZ DO PARAITINGA': 'SAO LUIZ DO PARAITINGA',
};

export class BrEnelAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: BrEnelAdapterConfig;

  constructor(config: BrEnelAdapterConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: 'BR',
      region: `BR-${config.uf}`,
      source_platform: 'enel-brasil-json',
      bbox: config.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const url = `${ENEL_SERVLET_BASE}?site=${encodeURIComponent(this.cfg.site)}`;

    const [payload, ibge] = await Promise.all([
      fetchBrJson<EnelServletPayload>(url, {
        origin: 'https://www.enel.com.br',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Referer: `https://www.enel.com.br/${this.cfg.site}/Informativos/ocorrencias-de-falta-de-luz.html`,
        },
        timeoutMs: 20_000,
      }),
      loadIbgeStateMunicipalities(this.cfg.uf),
    ]);

    if (!payload || !Array.isArray(payload.data)) {
      throw new Error(`Invalid Enel Brasil response for ${this.meta.utility_id}`);
    }

    const sourceUpdatedAt = parseBrazilDateTime(payload.meta?.lastUpdate) ?? ingestedAt;

    const outages: NormalizedOutage[] = [];
    const countyAreas: AdapterCountyArea[] = [];
    let totalServedSum = 0;
    let totalOutSum = 0;
    let totalItemsSum = 0;

    for (const row of payload.data) {
      const rawName = cleanText(row.municipio);
      if (!rawName) continue;

      const normKey = stripBrazilDiacritics(rawName);
      const aliasedKey = ENEL_MUNI_ALIASES[normKey] ?? normKey;
      const geo = ibge.byName.get(aliasedKey) ?? ibge.byName.get(normKey);

      const displayName = geo?.name ?? titleCasePt(rawName);
      const custServed = parseBrazilInt(row.clientesTotais);
      if (custServed !== null) totalServedSum += custServed;

      const occCount = parseBrazilInt(row.totalItems) ?? 0;
      const custOut = parseBrazilInt(row.clientesSemLuz) ?? 0;
      const crews = parseBrazilInt(row.qtdEquipeEmAtividade) ?? 0;

      totalOutSum += custOut;
      totalItemsSum += occCount;

      if (custOut > 0 || occCount > 0 || (custServed !== null && custServed > 0)) {
        countyAreas.push({
          country: 'BR',
          region: this.meta.region,
          name: displayName,
          area_type: 'municipality',
          outages_count: occCount,
          customers_affected: custOut,
          customers_served: custServed,
          location: geo?.centroid ?? this.cfg.fallbackCenter,
          bbox: geo?.bbox ?? null,
          polygon: custOut > 0 || occCount > 0 ? (geo?.polygon ?? null) : null,
        });
      }

      if (occCount > 0 || custOut > 0) {
        const slug = geo?.ibgeId ?? stableHash(displayName);
        outages.push({
          id: `${this.meta.utility_id}:muni-${slug}`,
          source_outage_id: `muni-${slug}`,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'BR',
          region: this.meta.region,
          municipality: displayName,
          area: occCount === 1 ? '1 ocorrência aberta' : `${occCount} ocorrências abertas`,
          outage_type: 'unplanned',
          customers_affected: custOut,
          customers_affected_masked: false,
          cause_category: 'under_investigation',
          cause_raw: null,
          crew_status: crews > 0 ? 'on_site' : 'unknown',
          crew_status_raw: crews > 0 ? `${crews} equipes em atividade` : null,
          start_time: null,
          etr: null,
          source_updated_at: sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: geo?.centroid ?? this.cfg.fallbackCenter,
          polygon: geo?.polygon ?? null,
          metadata: {
            ibge_id: geo?.ibgeId ?? null,
            municipality_occurrences: occCount,
            active_crews: crews,
          },
        });
      }
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: totalServedSum > 0 ? totalServedSum : null,
      customers_affected_reported: totalOutSum,
      outages_reported: totalItemsSum > 0 ? totalItemsSum : outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
