/**
 * Green Mountain Power (Vermont) — Direct REST API v2 Outage Adapter
 *
 * Official public REST endpoints powering https://greenmountainpower.com/outages/:
 *   GET https://api.greenmountainpower.com/api/v2/outages/incidents?active=true
 *   GET https://api.greenmountainpower.com/api/v2/outages/incidents/summary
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
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const GMP_INCIDENTS_URL = 'https://api.greenmountainpower.com/api/v2/outages/incidents?active=true';
const GMP_SUMMARY_URL = 'https://api.greenmountainpower.com/api/v2/outages/incidents/summary';
const GMP_BBOX: [number, number, number, number] = [42.7, -73.5, 45.05, -71.45];

interface GmpIncident {
  id?: number | string;
  isActive?: boolean;
  isPlanned?: boolean;
  customerCount?: number;
  cause?: { value?: string | null } | null;
  status?: { value?: string | null } | null;
  town?: string | null;
  county?: string | null;
  location?: { lat?: number; lon?: number } | null;
  createdAt?: string | null;
  estimatedRestoredAt?: string | null;
  modifiedAt?: string | null;
}

interface GmpSummary {
  customerCount?: number;
  eventCount?: number;
  updatedAt?: string | null;
}

export class GreenMountainPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-vt-gmp',
    utility_name: 'Green Mountain Power',
    country: 'US',
    region: 'US-VT',
    source_platform: 'gmp-api-v2',
    bbox: GMP_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [incidents, summary] = await Promise.all([
      fetchJson<GmpIncident[]>(GMP_INCIDENTS_URL, { timeoutMs: 12_000, allow404: true }),
      fetchJson<GmpSummary>(GMP_SUMMARY_URL, { timeoutMs: 10_000, allow404: true }).catch(() => null),
    ]);

    const sourceUpdatedAt = toIsoUtc(summary?.updatedAt) ?? ingestedAt;
    const list = Array.isArray(incidents) ? incidents : [];

    const outages: NormalizedOutage[] = [];
    let summedCustomers = 0;

    for (const item of list) {
      if (item.isActive === false) continue;
      const lat = Number(item.location?.lat);
      const lng = Number(item.location?.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < GMP_BBOX[0] ||
        lat > GMP_BBOX[2] ||
        lng < GMP_BBOX[1] ||
        lng > GMP_BBOX[3]
      ) {
        continue;
      }

      const customers = Math.max(1, Number(item.customerCount) || 1);
      summedCustomers += customers;
      const sourceId =
        item.id != null ? String(item.id) : `${lat.toFixed(5)},${lng.toFixed(5)}`;

      const rawCause = cleanText(item.cause?.value);
      const causeRaw = rawCause && rawCause.toLowerCase() !== 'not entered' ? rawCause : null;
      const rawStatus = cleanText(item.status?.value)?.replace(/_/g, ' ') ?? null;
      const town = cleanText(item.town);
      const county = cleanText(item.county);
      const countyLabel = county ? (county.toLowerCase().endsWith('county') ? county : `${county} County`) : null;

      outages.push({
        id: `us-vt-gmp:${stableHash(sourceId)}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-VT',
        municipality: town ?? countyLabel,
        area: countyLabel ?? town,
        outage_type: item.isPlanned ? 'planned' : 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(rawStatus),
        crew_status_raw: rawStatus,
        start_time: toIsoUtc(item.createdAt),
        etr: toIsoUtc(item.estimatedRestoredAt),
        source_updated_at: toIsoUtc(item.modifiedAt) ?? sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: 271_700,
      customers_affected_reported:
        typeof summary?.customerCount === 'number' ? summary.customerCount : summedCustomers,
      outages_reported:
        typeof summary?.eventCount === 'number' ? summary.eventCount : outages.length,
      outages,
    };
  }
}
