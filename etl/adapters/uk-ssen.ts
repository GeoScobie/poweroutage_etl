/**
 * Scottish and Southern Electricity Networks (SSEN) Real-Time Outage Adapter
 *
 * Covers Northern Scotland (SHEPD) and Central Southern England (SEPD) (~3.8M customers).
 * Endpoint: https://external.distribution.prd.ssen.co.uk/opendataportal-prd/v4/api/getallfaults
 * License: CC BY 4.0 (https://data.ssen.co.uk/@ssen-distribution/realtime_outage_dataset)
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

interface SsenFault {
  title?: string | null;
  reference?: string | null;
  loggedAtUtc?: string | null;
  type?: string | null;
  location?: {
    latitude?: number | null;
    longitude?: number | null;
  } | null;
  estimatedArrivalOnSiteUtc?: string | null;
  estimatedRestorationTimeUtc?: string | null;
  estimatedFaultUpdateTimeUtc?: string | null;
  engineerOnSiteTimeUtc?: string | null;
  message?: string | null;
  affectedAreas?: string[] | null;
  jobStatus?: string | null;
  jobSubType?: string | null;
  mergedTo?: string | null;
  customerCount?: number | null;
}

interface SsenResponse {
  timestampUtc?: string | null;
  faults?: SsenFault[] | null;
}

const SSEN_URL =
  'https://external.distribution.prd.ssen.co.uk/opendataportal-prd/v4/api/getallfaults';

const SCOTLAND_POSTCODE_RE = /^(AB|DD|DG|EH|FK|G|HS|IV|KA|KW|KY|ML|PA|PH|TD|ZE)\d/i;
const MAX_PSI_AGE_MS = 14 * 24 * 3600 * 1000;
const MAX_PSI_FUTURE_START_MS = 24 * 3600 * 1000;
const MAX_PSI_FUTURE_ETR_MS = 30 * 24 * 3600 * 1000;

function resolveSsenRegion(
  lat: number | null,
  postcodes: string[] | null | undefined,
  title: string | null
): 'GB-SCT' | 'GB-ENG' {
  if (lat !== null && Number.isFinite(lat)) {
    // SHEPD (Northern Scotland) is north of 55.5N; SEPD (Central Southern England) is south of 52.5N.
    return lat >= 55.0 ? 'GB-SCT' : 'GB-ENG';
  }
  const firstPc = postcodes?.[0]?.trim() ?? title?.trim() ?? '';
  if (SCOTLAND_POSTCODE_RE.test(firstPc)) return 'GB-SCT';
  return 'GB-ENG';
}

export class UkSsenAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-ssen',
    utility_name: 'Scottish and Southern Electricity Networks',
    country: 'GB',
    region: 'GB-ENG',
    source_platform: 'ssen-opendata',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();
    const resp = await fetchJson<SsenResponse>(SSEN_URL, { timeoutMs: 15_000 });
    const faults = Array.isArray(resp?.faults) ? resp.faults : [];
    const feedUpdatedAt = toIsoUtc(resp?.timestampUtc) ?? ingestedAt;

    const dedup = new Map<string, NormalizedOutage>();

    for (const f of faults) {
      if (cleanText(f.mergedTo)) continue;

      const jobStatus = cleanText(f.jobStatus)?.toUpperCase() ?? '';
      if (jobStatus === 'FI' || /restored|closed|complete|cancel/i.test(jobStatus)) {
        continue;
      }

      const rawType = cleanText(f.type)?.toUpperCase() ?? '';
      const outageType: OutageType =
        rawType === 'PSI' || /planned/i.test(rawType) ? 'planned' : 'unplanned';

      const startTime = toIsoUtc(f.loggedAtUtc);
      const etr = toIsoUtc(f.estimatedRestorationTimeUtc);

      // Filter out stale/placeholder year-long planned interruptions (e.g. logged months ago with ETR next year)
      if (outageType === 'planned') {
        const startMs = startTime ? Date.parse(startTime) : NaN;
        const etrMs = etr ? Date.parse(etr) : NaN;
        if (Number.isFinite(startMs)) {
          if (nowMs - startMs > MAX_PSI_AGE_MS || startMs - nowMs > MAX_PSI_FUTURE_START_MS) {
            continue;
          }
        }
        if (Number.isFinite(etrMs) && etrMs - nowMs > MAX_PSI_FUTURE_ETR_MS) {
          continue;
        }
      }

      const ref = cleanText(f.reference) ?? stableHash(JSON.stringify(f));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const lat = typeof f.location?.latitude === 'number' ? f.location.latitude : null;
      const lng = typeof f.location?.longitude === 'number' ? f.location.longitude : null;
      const location =
        lat !== null &&
        lng !== null &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        (lat !== 0 || lng !== 0)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const title = cleanText(f.title);
      const region = resolveSsenRegion(location?.lat ?? null, f.affectedAreas, title);

      const postcodes = Array.isArray(f.affectedAreas)
        ? f.affectedAreas.map((p) => cleanText(p)).filter(Boolean).join(', ')
        : null;

      const customers =
        typeof f.customerCount === 'number' && Number.isFinite(f.customerCount) && f.customerCount >= 0
          ? f.customerCount
          : null;

      const crewRaw = cleanText(f.engineerOnSiteTimeUtc)
        ? 'Engineers on site'
        : jobStatus === 'OR'
          ? 'Crew en route'
          : outageType === 'planned'
            ? 'Scheduled'
            : 'Engineers investigating';

      const causeRaw = cleanText(f.message) ?? (rawType ? `${rawType} fault` : null);

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region,
        municipality: title,
        area: postcodes || title,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: customers === null,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: feedUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: feedUpdatedAt,
      customers_served: 3_800_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
