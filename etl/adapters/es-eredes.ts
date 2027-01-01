/**
 * E-Redes (EDP, Spain) Outage Adapter
 *
 * Official public unauthenticated GCS JSON:
 *   https://storage.googleapis.com/apdes-prd-interactivemap-resources/outages/eredes/latests/outages.json
 *
 * Array of { id, affectedSupplyPoints, latitude, longitude, text, status, dateStart, dateEnd }
 * Always poll the official source every cycle. No aggregators.
 *
 * EU-4: the same EDP España GCS bucket publishes Begasa (Lugo, Galicia) and
 * Viesgo (Cantabria, parts of Asturias, Galicia, Castile and León) with an
 * identical schema, so this adapter is configurable per utility:
 *   Begasa: .../outages/begasa/latests/outages.json
 *   Viesgo: .../outages/viesgo/latests/outages.json
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, normalizeCrewStatus } from '../utils/normalize.ts';

const EREDES_OUTAGES_URL =
  'https://storage.googleapis.com/apdes-prd-interactivemap-resources/outages/eredes/latests/outages.json';

interface EredesOutage {
  id?: number | string | null;
  affectedSupplyPoints?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  text?: string | null;
  status?: string | null;
  dateStart?: number | null;
  dateEnd?: number | null;
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function msToIso(ms: unknown): string | null {
  const n = finiteNumber(ms);
  if (n === null || n < 1_000_000_000_000) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface EsEredesConfig {
  utility_id: string;
  utility_name: string;
  url: string;
  region: string;
  bbox: [number, number, number, number];
}

const EREDES_CONFIG: EsEredesConfig = {
  utility_id: 'es-eredes',
  utility_name: 'E-Redes (EDP Spain)',
  url: EREDES_OUTAGES_URL,
  region: 'ES-AS',
  bbox: [43.0, -7.2, 43.6, -4.5],
};

export class EsEredesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly url: string;
  private readonly label: string;

  constructor(config: EsEredesConfig = EREDES_CONFIG) {
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: 'ES',
      region: config.region,
      source_platform: 'eredes-json',
      bbox: config.bbox,
    };
    this.url = config.url;
    this.label = config.utility_name;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const raw = await fetchJson<EredesOutage[]>(this.url, {
      timeoutMs: 15_000,
      retries: 2,
    });

    if (!Array.isArray(raw)) {
      throw new Error(this.label + ' outages.json returned a non-array payload');
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of raw) {
      const sourceId = cleanText(String(item.id ?? ''));
      if (!sourceId) continue;

      const id = this.meta.utility_id + ':' + sourceId;
      if (dedup.has(id)) continue;

      const lat = finiteNumber(item.latitude);
      const lng = finiteNumber(item.longitude);
      const customers = finiteNumber(item.affectedSupplyPoints);
      const municipality = cleanText(item.text);
      const statusRaw = cleanText(item.status);

      if (statusRaw && /finalizado|restored|cerrado/i.test(statusRaw) && (customers ?? 0) === 0) {
        continue;
      }

      dedup.set(id, {
        id,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality,
        area: municipality,
        outage_type: 'unplanned',
        customers_affected: customers !== null ? Math.max(0, Math.round(customers)) : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(null, 'unplanned'),
        cause_raw: statusRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: msToIso(item.dateStart),
        etr: msToIso(item.dateEnd),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location:
          lat !== null && lng !== null
            ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
            : null,
        polygon: null,
        metadata: {
          status: statusRaw,
          affected_supply_points_raw: item.affectedSupplyPoints ?? null,
        },
      });
    }

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: extractedCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
