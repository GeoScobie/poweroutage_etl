/**
 * Meriwether Lewis Electric Cooperative (Tennessee) — Direct JSON Outage Adapter
 *
 * Official public JSON endpoint powering https://outages.mlec.com/:
 *   GET https://outages.mlec.com/api/outages
 *
 * Always poll the official utility source directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCrewStatus, stableHash, toIsoUtc } from '../utils/normalize.ts';

const MLEC_URL = 'https://outages.mlec.com/api/outages';
const MLEC_BBOX: [number, number, number, number] = [35.238, -88.194, 36.533, -87.056];

interface MlecOutageItem {
  outage_id?: string | number | null;
  centroid_lat?: number | null;
  centroid_lon?: number | null;
  affected_count?: number | null;
  status?: string | null;
  public_area_name?: string | null;
  reported_at?: string | null;
  last_updated?: string | null;
  estimated_restoration?: string | null;
}

interface MlecResponse {
  generated_at?: string | null;
  outages?: MlecOutageItem[] | null;
}

export class MeriwetherLewisAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-tn-mlec',
    utility_name: 'Meriwether Lewis Electric Cooperative',
    country: 'US',
    region: 'US-TN',
    source_platform: 'custom-json',
    bbox: MLEC_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<MlecResponse>(MLEC_URL, { timeoutMs: 15_000 });
    const sourceUpdatedAt = toIsoUtc(raw?.generated_at) ?? ingestedAt;
    const list = Array.isArray(raw?.outages) ? raw.outages : [];

    const dedup = new Map<string, NormalizedOutage>();
    const [minLat, minLng, maxLat, maxLng] = MLEC_BBOX;

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (/restored|closed/i.test(String(item.status ?? ''))) continue;

      const cust =
        typeof item.affected_count === 'number' && Number.isFinite(item.affected_count)
          ? Math.round(item.affected_count)
          : null;
      if (cust !== null && cust <= 0) continue;

      const lat = Number(item.centroid_lat);
      const lng = Number(item.centroid_lon);
      let location: GeoPoint | null = null;
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat >= minLat &&
        lat <= maxLat &&
        lng >= minLng &&
        lng <= maxLng
      ) {
        location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      } else {
        continue;
      }

      const rawId =
        item.outage_id !== null && item.outage_id !== undefined && String(item.outage_id).trim() !== ''
          ? String(item.outage_id).trim()
          : stableHash([this.meta.utility_id, `${location.lat},${location.lng}`, cleanText(item.reported_at) ?? ''].join('|'));

      const statusRaw = cleanText(item.status);
      const id = `${this.meta.utility_id}:${rawId}`;
      const record: NormalizedOutage = {
        id,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: cleanText(item.public_area_name),
        outage_type: 'unplanned',
        customers_affected: cust,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: toIsoUtc(item.reported_at),
        etr: toIsoUtc(item.estimated_restoration),
        source_updated_at: toIsoUtc(item.last_updated) ?? sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      };
      dedup.set(id, record);
    }

    return {
      outages: [...dedup.values()],
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
      source_updated_at: sourceUpdatedAt,
    };
  }
}
