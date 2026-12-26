/**
 * Danville Utilities (Virginia) — Direct JSON Outage Adapter
 *
 * Official public JSON endpoint powering https://www.danvilleutilities.com/app/outage/outageMap.jsp:
 *   GET https://www.danvilleutilities.com/outages/outage.json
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
import { cleanText, normalizeCrewStatus, stableHash } from '../utils/normalize.ts';

const DANVILLE_URL = 'https://www.danvilleutilities.com/outages/outage.json';
const DANVILLE_BBOX: [number, number, number, number] = [36.357, -79.681, 36.872, -79.152];

interface DanvilleMidpoint {
  fieldOutageCode?: string | number | null;
  fieldLATITUDE?: string | number | null;
  fieldLONGITUDE?: string | number | null;
  fieldStreetNamesAffected?: string | null;
  fieldPointType?: string | null;
  fieldCrewOnsite?: boolean | null;
  fieldCustomersAffected?: number | string | null;
  fieldNumCustomers?: number | string | null;
}

interface DanvilleResponse {
  midpoints?: DanvilleMidpoint[] | null;
}

export class DanvilleUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-va-danville',
    utility_name: 'Danville Utilities',
    country: 'US',
    region: 'US-VA',
    source_platform: 'custom-json',
    bbox: DANVILLE_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<DanvilleResponse>(DANVILLE_URL, { timeoutMs: 15_000 });
    const list = Array.isArray(raw?.midpoints) ? raw.midpoints : [];

    const dedup = new Map<string, NormalizedOutage>();
    const [minLat, minLng, maxLat, maxLng] = DANVILLE_BBOX;

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const lat = Number(item.fieldLATITUDE);
      const lng = Number(item.fieldLONGITUDE);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < minLat ||
        lat > maxLat ||
        lng < minLng ||
        lng > maxLng
      ) {
        continue;
      }
      const location: GeoPoint = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };

      const rawCust = item.fieldCustomersAffected ?? item.fieldNumCustomers;
      const parsedCust =
        rawCust !== null && rawCust !== undefined && String(rawCust).trim() !== ''
          ? Number(rawCust)
          : null;
      const customers =
        parsedCust !== null && Number.isFinite(parsedCust) ? Math.max(1, Math.round(parsedCust)) : null;

      const rawId =
        item.fieldOutageCode !== null && item.fieldOutageCode !== undefined && String(item.fieldOutageCode).trim() !== ''
          ? String(item.fieldOutageCode).trim()
          : stableHash([this.meta.utility_id, `${location.lat},${location.lng}`, cleanText(item.fieldStreetNamesAffected) ?? ''].join('|'));

      const crewRaw = item.fieldCrewOnsite ? 'Crew Onsite' : null;
      const id = `${this.meta.utility_id}:${rawId}`;
      const record: NormalizedOutage = {
        id,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Danville',
        area: cleanText(item.fieldStreetNamesAffected),
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: crewRaw ? normalizeCrewStatus(crewRaw) : 'unknown',
        crew_status_raw: crewRaw,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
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
      source_updated_at: ingestedAt,
    };
  }
}
