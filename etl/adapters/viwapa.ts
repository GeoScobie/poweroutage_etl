/**
 * Virgin Islands Water and Power Authority (VIWAPA) Outage Adapter
 *
 * Covers St. Thomas, St. Croix, and St. John (U.S. Virgin Islands, ~54.7k customers).
 * Endpoints:
 *   - http://outageviewer.viwapa.vi:7575/data/outageSummary
 *   - http://outageviewer.viwapa.vi:7575/data/outages.json
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const VIWAPA_SUMMARY_URL = 'http://outageviewer.viwapa.vi:7575/data/outageSummary';
const VIWAPA_OUTAGES_URL = 'http://outageviewer.viwapa.vi:7575/data/outages.json';

interface ViwapaSummary {
  customersAffected?: number;
  customersOutNow?: number;
  customersServed?: number;
  updateTime?: string;
}

interface ViwapaOutageItem {
  outageRecID?: string | null;
  outageName?: string | null;
  outagePoint?: {
    lat?: number;
    lng?: number;
  } | null;
  outageStartTime?: string | null;
  estimatedTimeOfRestoral?: string | null;
  outageEndTime?: string | null;
  verified?: boolean;
  cause?: string | null;
  crewAssigned?: boolean;
  customersOutInitially?: number | null;
  customersOutNow?: number | null;
  customersRestored?: number | null;
  streetsAffected?: string[] | null;
  outageModifiedTime?: string | null;
  outageWorkStatus?: string | null;
}

function classifyUsviIsland(name: string | null, loc: GeoPoint | null): string {
  const upper = (name ?? '').toUpperCase();
  if (upper.startsWith('STX')) return 'St. Croix';
  if (upper.startsWith('STJ')) return 'St. John';
  if (loc) {
    if (loc.lat < 18.0) return 'St. Croix';
    if (loc.lng > -64.815) return 'St. John';
    return 'St. Thomas';
  }
  return 'St. Thomas';
}

export class ViwapaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-vi-viwapa',
    utility_name: 'Virgin Islands Water & Power Authority (VIWAPA)',
    country: 'US',
    region: 'US-VI',
    source_platform: 'viwapa-oms',
    bbox: [17.65, -65.1, 18.45, -64.55],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [summary, rawItems] = await Promise.all([
      fetchJson<ViwapaSummary>(VIWAPA_SUMMARY_URL, {
        timeoutMs: 15_000,
        retries: 1,
      }).catch(() => null),
      fetchJson<ViwapaOutageItem[]>(VIWAPA_OUTAGES_URL, {
        timeoutMs: 15_000,
        retries: 1,
      }),
    ]);

    const items = Array.isArray(rawItems) ? rawItems : [];
    const summaryUpdated = toIsoUtc(summary?.updateTime) ?? ingestedAt;

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of items) {
      if (item.outageEndTime) continue;

      const sourceOutageId =
        cleanText(item.outageRecID) ??
        cleanText(item.outageName) ??
        stableHash(JSON.stringify(item));
      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      if (dedup.has(id)) continue;

      const lat = item.outagePoint?.lat;
      const lng = item.outagePoint?.lng;
      const location: GeoPoint | null =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const island = classifyUsviIsland(cleanText(item.outageName), location);
      const streets = Array.isArray(item.streetsAffected)
        ? item.streetsAffected
            .map((s) => cleanText(s))
            .filter(Boolean)
            .slice(0, 5)
            .join(', ')
        : null;

      const causeRaw = cleanText(item.cause);
      const workStatus = cleanText(item.outageWorkStatus);
      const crewRaw =
        workStatus ?? (item.crewAssigned ? 'Crew Assigned' : 'Awaiting Crew');

      const customersOut =
        typeof item.customersOutNow === 'number' && Number.isFinite(item.customersOutNow)
          ? item.customersOutNow
          : typeof item.customersOutInitially === 'number' &&
              Number.isFinite(item.customersOutInitially)
            ? item.customersOutInitially
            : null;

      dedup.set(id, {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: island,
        area: streets || cleanText(item.outageName),
        outage_type: 'unplanned',
        customers_affected: customersOut,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, 'unplanned'),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: toIsoUtc(item.outageStartTime),
        etr: toIsoUtc(item.estimatedTimeOfRestoral),
        source_updated_at: toIsoUtc(item.outageModifiedTime) ?? summaryUpdated,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          feeder: cleanText(item.outageName),
          verified: Boolean(item.verified),
        },
      });
    }

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    const reportedCust =
      typeof summary?.customersOutNow === 'number' && Number.isFinite(summary.customersOutNow)
        ? Math.max(summary.customersOutNow, extractedCust)
        : extractedCust;

    const served =
      typeof summary?.customersServed === 'number' && summary.customersServed > 0
        ? summary.customersServed
        : 54_730;

    return {
      source_updated_at: summaryUpdated,
      customers_served: served,
      customers_affected_reported: reportedCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
