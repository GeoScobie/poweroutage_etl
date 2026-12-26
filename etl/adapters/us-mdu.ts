/**
 * Montana-Dakota Utilities Co. (ND / MT / WY / SD) — Direct JSON Outage Adapter
 *
 * Official public JSON endpoints powering https://customer.montana-dakota.com/outage-map:
 *   GET https://customer.montana-dakota.com/outage-map/fn-outages   (fixed-network AMI outages)
 *   GET https://customer.montana-dakota.com/outage-map/ivr-outages  (customer-reported IVR outages)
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
import { cleanText, stableHash, toIsoUtc } from '../utils/normalize.ts';

const MDU_FN_URL = 'https://customer.montana-dakota.com/outage-map/fn-outages';
const MDU_IVR_URL = 'https://customer.montana-dakota.com/outage-map/ivr-outages';
const MDU_BBOX: [number, number, number, number] = [42.5, -110.5, 49.2, -96.5];

interface MduOutageItem {
  id?: string | number | null;
  premiseId?: string | number | null;
  outageDateTime?: string | null;
  address?: string | null;
  outages?: number | null;
  latitude?: number | null;
  longitude?: number | null;
}

interface MduResponse {
  status?: string;
  valid?: boolean;
  object?: MduOutageItem[] | null;
}

export class MontanaDakotaUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-nd-mdu',
    utility_name: 'Montana-Dakota Utilities',
    country: 'US',
    region: 'US-ND',
    source_platform: 'custom-json',
    bbox: MDU_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [fnRes, ivrRes] = await Promise.all([
      fetchJson<MduResponse>(MDU_FN_URL, { timeoutMs: 15_000 }),
      fetchJson<MduResponse>(MDU_IVR_URL, { timeoutMs: 15_000 }),
    ]);

    const items: Array<{ src: string; item: MduOutageItem }> = [
      ...(Array.isArray(fnRes?.object) ? fnRes.object.map((item) => ({ src: 'fn', item })) : []),
      ...(Array.isArray(ivrRes?.object) ? ivrRes.object.map((item) => ({ src: 'ivr', item })) : []),
    ];

    const dedup = new Map<string, NormalizedOutage>();
    const [minLat, minLng, maxLat, maxLng] = MDU_BBOX;

    for (const { src, item } of items) {
      if (!item || typeof item !== 'object') continue;
      const cust =
        typeof item.outages === 'number' && Number.isFinite(item.outages)
          ? Math.round(item.outages)
          : null;
      if (cust !== null && cust <= 0) continue;

      const lat = typeof item.latitude === 'number' ? item.latitude : Number(item.latitude);
      const lng = typeof item.longitude === 'number' ? item.longitude : Number(item.longitude);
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
        item.id !== null && item.id !== undefined && String(item.id).trim() !== ''
          ? `${src}-${String(item.id).trim()}`
          : stableHash([this.meta.utility_id, src, `${location.lat},${location.lng}`, String(cust ?? '')].join('|'));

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
        area: cleanText(item.address),
        outage_type: 'unplanned',
        customers_affected: cust,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: toIsoUtc(item.outageDateTime),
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
