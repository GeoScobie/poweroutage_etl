/**
 * Copel (Paraná, Brazil) Outage Adapter
 *
 * Official public ANEEL REN 1.137 JSON (no auth):
 *   GET https://cdn.copel.com/aneel-informacoes/api/portal/mapa_poligonos_data
 *
 * Hardened with fetchBrJson (timeouts, retries, libcurl + WARP_PROXY_URL fallback)
 * and America/Sao_Paulo (BRT UTC-3) timestamp normalization.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  fetchBrJson,
  normalizeBrazilCause,
  normalizeBrazilCrewStatus,
  parseBrazilDateTime,
  titleCasePt,
} from '../utils/brazil.ts';
import { cleanText } from '../utils/normalize.ts';

const COPEL_URL = 'https://cdn.copel.com/aneel-informacoes/api/portal/mapa_poligonos_data';

interface CopelOcorrencia {
  id_ocorrencia?: string | null;
  municipio?: string | null;
  bairro?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tipo_principal?: string | null;
  eh_programada?: boolean | null;
  data_inicio?: string | null;
  status_equipe?: string | null;
  qtd_consumidores?: number | null;
  tipo_evento?: string | null;
  previsao_restabelecimento?: string | null;
}

export class BrCopelAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'br-pr-copel',
    utility_name: 'Copel (Paraná)',
    country: 'BR',
    region: 'BR-PR',
    source_platform: 'copel-json',
    bbox: [-26.72, -54.62, -22.51, -48.02],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const data = await fetchBrJson<{ ocorrencias?: CopelOcorrencia[] }>(COPEL_URL, {
      origin: 'https://www.copel.com',
      timeoutMs: 20_000,
    });
    const ocorrencias = Array.isArray(data?.ocorrencias) ? data.ocorrencias : [];

    const dedup = new Map<string, NormalizedOutage>();

    for (const o of ocorrencias) {
      const rawId = cleanText(o.id_ocorrencia);
      if (!rawId || dedup.has(rawId)) continue;

      const lat = typeof o.latitude === 'number' && Number.isFinite(o.latitude) ? o.latitude : null;
      const lng =
        typeof o.longitude === 'number' && Number.isFinite(o.longitude) ? o.longitude : null;
      const location =
        lat !== null && lng !== null && (lat !== 0 || lng !== 0)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const outageType: OutageType = o.eh_programada === true ? 'planned' : 'unplanned';
      const causeRaw = cleanText(o.tipo_evento) ?? cleanText(o.tipo_principal);
      const crewRaw = cleanText(o.status_equipe);
      const muniRaw = cleanText(o.municipio);
      const bairroRaw = cleanText(o.bairro);

      dedup.set(rawId, {
        id: `${this.meta.utility_id}:${rawId}`,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: muniRaw ? titleCasePt(muniRaw) : null,
        area: bairroRaw ? titleCasePt(bairroRaw) : null,
        outage_type: outageType,
        customers_affected:
          typeof o.qtd_consumidores === 'number' && Number.isFinite(o.qtd_consumidores)
            ? Math.max(0, Math.round(o.qtd_consumidores))
            : 0,
        customers_affected_masked: false,
        cause_category: normalizeBrazilCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeBrazilCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: parseBrazilDateTime(o.data_inicio),
        etr: parseBrazilDateTime(o.previsao_restabelecimento),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCustomers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
