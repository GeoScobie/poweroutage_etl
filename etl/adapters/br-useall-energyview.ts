/**
 * Reusable Useall "EnergyView" Brazilian Electric Cooperative Adapter
 *
 * Powers Brazil's ANEEL REN 1.137/2025 real-time outage dashboards built by
 * Useall Software (Criciúma, SC) for rural electric cooperatives (permissionárias)
 * across Santa Catarina (FECOERUSC), Rio Grande do Sul (FECOERGS), and São Paulo (INFRACOOP),
 * including CEGERO, COORSEL, CERMOFUL, CERGRAL, COOPERALIANÇA, CERILUZ, CERFOX,
 * CELETRO, CRELUZ, CERIPA, and DCELT Energia.
 *
 * Note: energyview.useallcloud.com.br is gated by Cloudflare WAF for non-BR egress IPs.
 * See deploy/BRAZIL_EXPANSION_HANDOFF.md for discovered tenant UUIDs and BR proxy setup.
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

export interface UseallEnergyViewConfig {
  utility_id: string;
  utility_name: string;
  /** Two-letter Brazilian state code, e.g. "SC", "RS", "SP" */
  uf: string;
  /** EnergyView JSON API endpoint returning dashboard state / occurrences */
  apiUrl: string;
  /** Public EnergyView portal origin for Referer/Origin headers */
  portalOrigin?: string;
  bbox?: [number, number, number, number];
  fallbackCenter: GeoPoint;
}

interface EnergyViewOccurrence {
  id?: string | number | null;
  numeroOcorrencia?: string | number | null;
  codigo?: string | number | null;
  municipio?: string | null;
  cidade?: string | null;
  bairro?: string | null;
  municipioBairro?: string | null;
  dataHora?: string | null;
  dataInicio?: string | null;
  previsao?: string | null;
  previsaoRetorno?: string | null;
  tipo?: string | null;
  programada?: boolean | null;
  status?: string | null;
  situacao?: string | null;
  consumidores?: number | string | null;
  unidadesSemEnergia?: number | string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
}

interface EnergyViewCityRow {
  ibge?: string | number | null;
  municipio?: string | null;
  unidade?: string | null;
  naoProgramados?: number | string | null;
  programados?: number | string | null;
  total?: number | string | null;
  ocorrencias?: number | string | null;
}

interface EnergyViewPayload {
  ultimaAtualizacao?: string | null;
  dataAtualizacao?: string | null;
  totalUnidadesConsumidoras?: number | string | null;
  unidadesSemEnergia?: number | string | null;
  ocorrenciasAbertas?: EnergyViewOccurrence[];
  ocorrencias?: EnergyViewOccurrence[];
  cidadesAfetadas?: EnergyViewCityRow[];
  dados?: {
    ultimaAtualizacao?: string | null;
    totalUnidadesConsumidoras?: number | string | null;
    unidadesSemEnergia?: number | string | null;
    ocorrenciasAbertas?: EnergyViewOccurrence[];
    cidadesAfetadas?: EnergyViewCityRow[];
  };
}

function splitMunicipioBairro(raw: string | null): {
  municipio: string | null;
  bairro: string | null;
} {
  if (!raw) return { municipio: null, bairro: null };
  const parts = raw.split(/\s*[\/\-–]\s*/).filter(Boolean);
  if (parts.length >= 2) {
    return {
      municipio: titleCasePt(parts[0]),
      bairro: titleCasePt(parts.slice(1).join(' - ')),
    };
  }
  return { municipio: titleCasePt(raw), bairro: null };
}

export class UseallEnergyViewAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: UseallEnergyViewConfig;

  constructor(config: UseallEnergyViewConfig) {
    this.cfg = config;
    const uf = config.uf.trim().toUpperCase();
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: 'BR',
      region: `BR-${uf}`,
      source_platform: 'useall-energyview',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const uf = this.cfg.uf.trim().toUpperCase();

    const [raw, ibge] = await Promise.all([
      fetchBrJson<EnergyViewPayload>(this.cfg.apiUrl, {
        origin: this.cfg.portalOrigin,
        timeoutMs: 18_000,
      }),
      loadIbgeStateMunicipalities(uf),
    ]);

    if (!raw || typeof raw !== 'object') {
      throw new Error(`Empty Useall EnergyView response for ${this.meta.utility_id}`);
    }

    const root = raw.dados ?? raw;
    const sourceUpdatedAt =
      parseBrazilDateTime(root.ultimaAtualizacao ?? raw.dataAtualizacao) ?? ingestedAt;

    const customersServed = parseBrazilInt(root.totalUnidadesConsumidoras);
    const totalReportedOut = parseBrazilInt(root.unidadesSemEnergia);

    const rawOccurrences = Array.isArray(root.ocorrenciasAbertas)
      ? root.ocorrenciasAbertas
      : Array.isArray(raw.ocorrencias)
        ? raw.ocorrencias
        : [];

    const dedup = new Map<string, NormalizedOutage>();

    for (const oc of rawOccurrences) {
      const statusRaw = cleanText(oc.status ?? oc.situacao);
      if (statusRaw && /^(fechad|encerrad|concluid|normalizad)/i.test(statusRaw)) {
        continue;
      }

      const split = splitMunicipioBairro(cleanText(oc.municipioBairro));
      const muniRaw = cleanText(oc.municipio ?? oc.cidade) ?? split.municipio;
      const muniTitle = muniRaw ? titleCasePt(muniRaw) : null;
      const bairroTitle = cleanText(oc.bairro)
        ? titleCasePt(cleanText(oc.bairro)!)
        : split.bairro;

      const muniGeo = muniTitle
        ? ibge.byName.get(stripBrazilDiacritics(muniTitle))
        : undefined;

      const lat = Number(oc.latitude);
      const lng = Number(oc.longitude);
      const location: GeoPoint | null =
        Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : muniGeo?.centroid ?? this.cfg.fallbackCenter;

      const tipoRaw = cleanText(oc.tipo);
      const isPlanned =
        oc.programada === true ||
        (Boolean(tipoRaw) &&
          !/n[aã]o\s+programad/i.test(tipoRaw!) &&
          /programad/i.test(tipoRaw!));
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const customers =
        parseBrazilInt(oc.consumidores) ?? parseBrazilInt(oc.unidadesSemEnergia);

      const rawId = oc.numeroOcorrencia ?? oc.codigo ?? oc.id;
      const sourceId =
        rawId !== null && rawId !== undefined && String(rawId).trim()
          ? String(rawId).trim()
          : stableHash(`${muniTitle ?? ''}|${bairroTitle ?? ''}|${oc.dataHora ?? ''}`);
      if (dedup.has(sourceId)) continue;

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'BR',
        region: this.meta.region,
        municipality: muniGeo?.name ?? muniTitle,
        area: bairroTitle,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeBrazilCause(tipoRaw, outageType),
        cause_raw: tipoRaw,
        crew_status: normalizeBrazilCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: parseBrazilDateTime(oc.dataHora ?? oc.dataInicio),
        etr: parseBrazilDateTime(oc.previsaoRetorno ?? oc.previsao),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const countyAreas: AdapterCountyArea[] = [];
    for (const c of root.cidadesAfetadas ?? []) {
      const rawName = cleanText(c.municipio ?? c.unidade);
      if (!rawName) continue;
      const totalOut =
        parseBrazilInt(c.total) ??
        (parseBrazilInt(c.naoProgramados) ?? 0) + (parseBrazilInt(c.programados) ?? 0);
      if (totalOut <= 0) continue;

      const geo =
        (c.ibge ? ibge.byId.get(String(c.ibge)) : undefined) ??
        ibge.byName.get(stripBrazilDiacritics(rawName));

      countyAreas.push({
        country: 'BR',
        region: this.meta.region,
        name: geo?.name ?? titleCasePt(rawName),
        area_type: 'municipality',
        outages_count: parseBrazilInt(c.ocorrencias) ?? 1,
        customers_affected: totalOut,
        customers_served: null,
        location: geo?.centroid ?? this.cfg.fallbackCenter,
        bbox: geo?.bbox ?? null,
        polygon: geo?.polygon ?? null,
      });
    }

    const outages = Array.from(dedup.values());
    const extractedOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: customersServed,
      customers_affected_reported: totalReportedOut ?? extractedOut,
      outages_reported: outages.length,
      outages,
      ...(countyAreas.length > 0 ? { county_areas: countyAreas } : {}),
    };
  }
}
