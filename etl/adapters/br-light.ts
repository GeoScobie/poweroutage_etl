/**
 * Light (Rio de Janeiro, Brazil) Outage Adapter
 *
 * Official public ANEEL REN 1.137 JSON endpoints (no auth):
 *   GET https://mapa-ocorrencias.light.com.br/chi/totalizador/estado/RJ
 *   GET https://mapa-ocorrencias.light.com.br/chi/ocorrencias/municipio
 *
 * Covers Rio de Janeiro capital, Baixada Fluminense, and Vale do Paraíba (~4.19M customers),
 * with per-incident numeroOcorrencia, bairro, tipoOcorrencia, situacaoOcorrencia,
 * qtdConsumidorAtingido, and dataHoraReclamacao joined to disk-cached IBGE RJ polygons.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  fetchBrJson,
  loadIbgeStateMunicipalities,
  normalizeBrazilCause,
  normalizeBrazilCrewStatus,
  parseBrazilDateTime,
  parseBrazilInt,
  stripBrazilDiacritics,
  titleCasePt,
} from '../utils/brazil.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

const LIGHT_ORIGIN = 'https://mapa-ocorrencias.light.com.br';
const LIGHT_TOTALIZADOR_URL = `${LIGHT_ORIGIN}/chi/totalizador/estado/RJ`;
const LIGHT_MUNICIPIOS_URL = `${LIGHT_ORIGIN}/chi/ocorrencias/municipio`;
const RJ_FALLBACK_CENTER: GeoPoint = { lat: -22.9068, lng: -43.1729 };

const LIGHT_MUNI_ALIASES: Record<string, string> = {
  'PARATI': 'PARATY',
  'TRAJANO DE MORAIS': 'TRAJANO DE MORAES',
  'PATY DO ALFERES': 'PATY DO ALFERES',
  'ENG PAULO DE FRONTIN': 'ENGENHEIRO PAULO DE FRONTIN',
};

interface LightTotalizador {
  estado?: string | null;
  totalConsumidoresAtingidos?: number | null;
  totalClientesConcessao?: number | null;
  totalEquipes?: number | null;
  totalOcorrencias?: number | null;
  atualizadoEm?: string | null;
}

interface LightOcorrencia {
  numeroOcorrencia?: string | number | null;
  bairro?: string | null;
  tipoOcorrencia?: string | null;
  situacaoOcorrencia?: string | null;
  qtdConsumidorAtingido?: number | string | null;
  dataHoraReclamacao?: string | null;
  previsaoRetorno?: string | null;
  status?: string | null;
  totalEquipes?: number | null;
}

interface LightMunicipio {
  municipio?: string | null;
  totalOcorrencias?: number | null;
  totalConsumidoresAtingidos?: number | null;
  totalClientesMunicipio?: number | null;
  totalEquipes?: number | null;
  ocorrencias?: LightOcorrencia[] | null;
}

export class BrLightAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'br-rj-light',
    utility_name: 'Light (Rio de Janeiro)',
    country: 'BR',
    region: 'BR-RJ',
    source_platform: 'light-ren1137-json',
    bbox: [-23.1, -44.65, -22.0, -42.95],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [totalizador, municipios, ibge] = await Promise.all([
      fetchBrJson<LightTotalizador>(LIGHT_TOTALIZADOR_URL, {
        origin: LIGHT_ORIGIN,
        timeoutMs: 20_000,
      }).catch(() => null),
      fetchBrJson<LightMunicipio[]>(LIGHT_MUNICIPIOS_URL, {
        origin: LIGHT_ORIGIN,
        timeoutMs: 25_000,
      }),
      loadIbgeStateMunicipalities('RJ'),
    ]);

    if (!Array.isArray(municipios)) {
      throw new Error('Invalid Light RJ /chi/ocorrencias/municipio response');
    }

    const sourceUpdatedAt = parseBrazilDateTime(totalizador?.atualizadoEm) ?? ingestedAt;
    const dedup = new Map<string, NormalizedOutage>();
    const countyAreas: AdapterCountyArea[] = [];

    let sumCustServed = 0;
    let sumCustOut = 0;

    for (const m of municipios) {
      const rawMuni = cleanText(m.municipio);
      if (!rawMuni) continue;

      const normKey = stripBrazilDiacritics(rawMuni);
      const aliasedKey = LIGHT_MUNI_ALIASES[normKey] ?? normKey;
      const geo = ibge.byName.get(aliasedKey) ?? ibge.byName.get(normKey);
      const displayName = geo?.name ?? titleCasePt(rawMuni);

      const custServed = parseBrazilInt(m.totalClientesMunicipio);
      if (custServed !== null) sumCustServed += custServed;

      const muniOut = parseBrazilInt(m.totalConsumidoresAtingidos) ?? 0;
      const muniOccCount = parseBrazilInt(m.totalOcorrencias) ?? 0;
      sumCustOut += muniOut;

      countyAreas.push({
        country: 'BR',
        region: this.meta.region,
        name: displayName,
        area_type: 'municipality',
        outages_count: muniOccCount,
        customers_affected: muniOut,
        customers_served: custServed,
        location: geo?.centroid ?? RJ_FALLBACK_CENTER,
        bbox: geo?.bbox ?? null,
        polygon: muniOut > 0 || muniOccCount > 0 ? (geo?.polygon ?? null) : null,
      });

      for (const oc of m.ocorrencias ?? []) {
        const rawId = oc.numeroOcorrencia != null ? String(oc.numeroOcorrencia).trim() : '';
        const bairroRaw = cleanText(oc.bairro);
        const startIso = parseBrazilDateTime(oc.dataHoraReclamacao);
        const sourceId =
          rawId || stableHash(`${displayName}|${bairroRaw ?? ''}|${startIso ?? ''}`);
        if (dedup.has(sourceId)) continue;

        const tipoRaw = cleanText(oc.tipoOcorrencia);
        const isPlanned =
          Boolean(tipoRaw) &&
          !/n[aã]o\s+programad/i.test(tipoRaw!) &&
          /programad/i.test(tipoRaw!);
        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
        const crewRaw = cleanText(oc.situacaoOcorrencia);
        const customers = parseBrazilInt(oc.qtdConsumidorAtingido) ?? 0;

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'BR',
          region: this.meta.region,
          municipality: displayName,
          area: bairroRaw ? titleCasePt(bairroRaw) : null,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: false,
          cause_category: normalizeBrazilCause(tipoRaw, outageType),
          cause_raw: tipoRaw,
          crew_status: normalizeBrazilCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: startIso,
          etr: parseBrazilDateTime(oc.previsaoRetorno),
          source_updated_at: sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: geo?.centroid ?? RJ_FALLBACK_CENTER,
          polygon: null,
        });
      }
    }

    const outages = Array.from(dedup.values());
    const customersServed =
      parseBrazilInt(totalizador?.totalClientesConcessao) ??
      (sumCustServed > 0 ? sumCustServed : null);
    const customersAffectedReported =
      parseBrazilInt(totalizador?.totalConsumidoresAtingidos) ?? sumCustOut;
    const outagesReported =
      parseBrazilInt(totalizador?.totalOcorrencias) ?? outages.length;

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: customersServed,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outagesReported,
      outages,
      county_areas: countyAreas,
    };
  }
}
