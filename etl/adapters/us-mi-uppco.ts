/**
 * Upper Peninsula Power Company / UPPCO (Michigan) — Direct S3 GeoJSON Adapter
 *
 * Official public S3 GeoJSON powering https://www.uppco.com/outages-safety/outage-center/:
 *   GET https://mi-uppco-pep1-prd-use2-data.s3.us-east-2.amazonaws.com/_uppco-outage-files/processed-outages/sorted_uppco_county.json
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
import { cleanText, normalizeCause, stableHash, toIsoUtc } from '../utils/normalize.ts';

const UPPCO_URL =
  'https://mi-uppco-pep1-prd-use2-data.s3.us-east-2.amazonaws.com/_uppco-outage-files/processed-outages/sorted_uppco_county.json';
const UPPCO_BBOX: [number, number, number, number] = [44.926, -90.262, 48.456, -85.705];

interface UppcoPointOutage {
  id?: string | number | null;
  outage_id?: string | number | null;
  num_cust?: number | null;
  coordinates?: [number, number] | null;
  cause?: string | null;
  etr?: string | null;
  start_time?: string | null;
  status?: string | null;
}

interface UppcoCountyFeature {
  properties?: {
    NAME?: string | null;
    LABEL?: string | null;
    TotalCustomers?: number | null;
    CustomersOut?: number | null;
    outages?: UppcoPointOutage[] | null;
  } | null;
}

interface UppcoFeatureCollection {
  features?: UppcoCountyFeature[] | null;
}

export class UpperPeninsulaPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-mi-uppco',
    utility_name: 'Upper Peninsula Power Company',
    country: 'US',
    region: 'US-MI',
    source_platform: 'custom-json',
    bbox: UPPCO_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<UppcoFeatureCollection>(UPPCO_URL, { timeoutMs: 15_000 });
    const features = Array.isArray(raw?.features) ? raw.features : [];

    const dedup = new Map<string, NormalizedOutage>();
    const [minLat, minLng, maxLat, maxLng] = UPPCO_BBOX;
    let totalServed = 0;

    for (const feat of features) {
      const props = feat?.properties;
      if (!props) continue;
      if (typeof props.TotalCustomers === 'number' && Number.isFinite(props.TotalCustomers)) {
        totalServed += Math.round(props.TotalCustomers);
      }
      const countyName = cleanText(props.LABEL) ?? cleanText(props.NAME);
      const list = Array.isArray(props.outages) ? props.outages : [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const cust =
          typeof item.num_cust === 'number' && Number.isFinite(item.num_cust)
            ? Math.round(item.num_cust)
            : null;
        if (cust !== null && cust <= 0) continue;

        let location: GeoPoint | null = null;
        if (Array.isArray(item.coordinates) && item.coordinates.length >= 2) {
          const lng = Number(item.coordinates[0]);
          const lat = Number(item.coordinates[1]);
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
        }

        const rawId =
          item.outage_id ?? item.id
            ? String(item.outage_id ?? item.id).trim()
            : stableHash(
                [
                  this.meta.utility_id,
                  countyName ?? '',
                  location ? `${location.lat},${location.lng}` : 'noloc',
                  String(cust ?? ''),
                ].join('|')
              );

        const causeRaw = cleanText(item.cause);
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
          area: countyName,
          outage_type: 'unplanned',
          customers_affected: cust,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw),
          cause_raw: causeRaw,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: toIsoUtc(item.start_time),
          etr: toIsoUtc(item.etr),
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon: null,
        };
        dedup.set(id, record);
      }
    }

    return {
      outages: [...dedup.values()],
      customers_served: totalServed > 0 ? totalServed : null,
      customers_affected_reported: null,
      outages_reported: null,
      source_updated_at: ingestedAt,
    };
  }
}
