/**
 * NIPSCO (Northern Indiana Public Service Company) — Direct NiSource JSON Outage Adapter
 *
 * Official public REST endpoint powering https://www.nipsco.com/outages/power-outages:
 *   GET https://www.nipsco.com/nisource-api/ldc/GetPowerOutages
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const NIPSCO_URL = 'https://www.nipsco.com/nisource-api/ldc/GetPowerOutages';
const NIPSCO_TZ = 'America/Chicago';
const NIPSCO_BBOX: [number, number, number, number] = [40.4, -87.6, 41.8, -84.7];

interface NipscoOutageItem {
  affected?: number;
  cause?: string | null;
  city?: string | null;
  lat?: number | string;
  lng?: number | string;
  reported?: string | null;
  restore?: string | null;
  status?: string | null;
  zip?: string | null;
  comment?: string | null;
}

interface NipscoResponse {
  outageList?: NipscoOutageItem[];
}

function parseNipscoTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) return toIsoUtc(s);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
  if (!m) return null;
  return localDateTimeToIsoUtc(`${m[1]} ${m[2]}`, NIPSCO_TZ);
}

function titleCase(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export class NipscoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-in-nipsco',
    utility_name: 'NIPSCO',
    country: 'US',
    region: 'US-IN',
    source_platform: 'nipsco-nisource-json',
    bbox: NIPSCO_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<NipscoResponse>(NIPSCO_URL, { timeoutMs: 12_000 });
    const list = Array.isArray(data?.outageList) ? data.outageList : [];

    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of list) {
      const lat = typeof item.lat === 'number' ? item.lat : Number.parseFloat(String(item.lat ?? ''));
      const lng = typeof item.lng === 'number' ? item.lng : Number.parseFloat(String(item.lng ?? ''));
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < NIPSCO_BBOX[0] ||
        lat > NIPSCO_BBOX[2] ||
        lng < NIPSCO_BBOX[1] ||
        lng > NIPSCO_BBOX[3]
      ) {
        continue;
      }

      const customers = Math.max(1, Number(item.affected) || 1);
      totalCustomers += customers;

      const city = titleCase(item.city);
      const zip = cleanText(item.zip);
      const causeRaw = cleanText(item.cause);
      const statusRaw = cleanText(item.status);
      const reportedIso = parseNipscoTime(item.reported);
      const sourceId = `${lat.toFixed(5)},${lng.toFixed(5)}:${item.reported ?? ''}`;

      outages.push({
        id: `us-in-nipsco:${stableHash(sourceId)}`,
        source_outage_id: stableHash(sourceId),
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-IN',
        municipality: city,
        area: city && zip ? `${city} (${zip})` : city ?? (zip ? `ZIP ${zip}` : null),
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: reportedIso,
        etr: parseNipscoTime(item.restore),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: 485_959,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
