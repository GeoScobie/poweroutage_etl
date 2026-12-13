/**
 * E-Redes (EDP, Spain) Outage Adapter
 *
 * Official public unauthenticated GCS JSON:
 *   https://storage.googleapis.com/apdes-prd-interactivemap-resources/outages/eredes/latests/outages.json
 *
 * Array of { id, affectedSupplyPoints, latitude, longitude, text, status, dateStart, dateEnd }
 * Always poll the official source every cycle. No aggregators.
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

export class EsEredesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'es-eredes',
    utility_name: 'E-Redes (EDP Spain)',
    country: 'ES',
    region: 'ES-AS',
    source_platform: 'eredes-json',
    bbox: [43.0, -7.2, 43.6, -4.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const raw = await fetchJson<EredesOutage[]>(EREDES_OUTAGES_URL, {
      timeoutMs: 15_000,
      retries: 2,
    });

    if (!Array.isArray(raw)) {
      throw new Error('E-Redes outages.json returned a non-array payload');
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
