/**
 * Copel (Paraná, Brazil) Outage Adapter
 *
 * Official public JSON (no auth):
 *   GET https://cdn.copel.com/aneel-informacoes/api/portal/mapa_poligonos_data
 *
 * Returns { ocorrencias: [...] } with lat/long points, qtd_consumidores, municipio, data_inicio, etc.
 * Always poll the official source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { toIsoUtc, cleanText, normalizeCause, normalizeCrewStatus } from '../utils/normalize.ts';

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
    bbox: [-26.7, -54.6, -22.5, -48.0], // approximate Paraná
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const res = await fetch(COPEL_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DisasterDB/1.0; +https://disasterdb.com)',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new Error(`Copel HTTP ${res.status} ${res.statusText}`);
    }

    const data = (await res.json()) as { ocorrencias?: CopelOcorrencia[] };
    const ocorrencias = Array.isArray(data.ocorrencias) ? data.ocorrencias : [];

    const outages: NormalizedOutage[] = [];

    for (const o of ocorrencias) {
      const rawId = cleanText(o.id_ocorrencia);
      if (!rawId) continue;

      const lat = typeof o.latitude === 'number' ? o.latitude : null;
      const lon = typeof o.longitude === 'number' ? o.longitude : null;
      const location =
        lat != null && lon != null
          ? { type: 'Point' as const, coordinates: [lon, lat] }
          : null;

      const outageType: OutageType = o.eh_programada === true ? 'planned' : 'unplanned';

      outages.push({
        id: `${this.meta.utility_id}:${rawId}`,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(o.municipio),
        area: cleanText(o.bairro),
        outage_type: outageType,
        customers_affected: typeof o.qtd_consumidores === 'number' ? o.qtd_consumidores : 0,
        customers_affected_masked: false,
        cause_category: normalizeCause(cleanText(o.tipo_evento) || cleanText(o.tipo_principal), outageType),
        cause_raw: cleanText(o.tipo_evento) || cleanText(o.tipo_principal),
        crew_status: normalizeCrewStatus(cleanText(o.status_equipe)),
        crew_status_raw: cleanText(o.status_equipe),
        start_time: toIsoUtc(o.data_inicio),
        etr: toIsoUtc(o.previsao_restabelecimento),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const totalCustomers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
      county_areas: [], // points only; no native polygons in this feed
    };
  }
}
