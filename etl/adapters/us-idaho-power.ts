/**
 * Idaho Power Outage Adapter (ID / eastern OR)
 *
 * Official public JSON API (no auth):
 *   GET https://apiedge.idahopower.com/api/Outage/GetCurrentOutageInformation
 *
 * Returns WGS84 points, full WGS84 outageBoundary polygons, customer counts,
 * cities, causes, crew status, and start/ETR timestamps (America/Boise).
 * Direct utility API only. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { latLngPairsToPolygon } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const IDAHO_POWER_URL =
  'https://apiedge.idahopower.com/api/Outage/GetCurrentOutageInformation';

interface IdahoBoundaryPoint {
  latitude?: number;
  longitude?: number;
}

interface IdahoOutageItem {
  omsOutageId?: string | number | null;
  omsCustomerCount?: number | null;
  omsOutageStartDate?: string | null;
  omsEstimatedOutageRestorationDate?: string | null;
  omsStatusDescription?: string | null;
  outageMapCode?: string | null;
  probableCause?: string | null;
  isPlannedOutage?: boolean | null;
  latitude?: number | null;
  longitude?: number | null;
  outageBoundary?: IdahoBoundaryPoint[] | null;
  outageCity?: Array<{ outageCityName?: string | null }> | null;
  outageCounty?: Array<{ outageCountyName?: string | null }> | null;
}

interface IdahoPowerResponse {
  object?: {
    outages?: IdahoOutageItem[] | null;
  } | null;
}

function titleCase(s: string | null | undefined): string | null {
  if (!s) return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  return trimmed
    .toLowerCase()
    .replace(/[a-z]/g, (c) => c.toUpperCase());
}

export class IdahoPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-id-idaho-power',
    utility_name: 'Idaho Power',
    country: 'US',
    region: 'US-ID',
    source_platform: 'idaho-power-json',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<IdahoPowerResponse>(IDAHO_POWER_URL, {
      timeoutMs: 15_000,
      retries: 2,
    });

    const items = Array.isArray(data?.object?.outages) ? data.object.outages : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of items) {
      const lat = Number(item.latitude);
      const lng = Number(item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        continue;
      }

      const customers = Math.max(0, Math.round(Number(item.omsCustomerCount ?? 0) || 0));
      totalCustomers += customers;

      let polygon: GeoPolygon | null = null;
      if (Array.isArray(item.outageBoundary) && item.outageBoundary.length >= 3) {
        const pairs: Array<[number, number]> = [];
        for (const p of item.outageBoundary) {
          if (Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude)) {
            pairs.push([Number(p.latitude), Number(p.longitude)]);
          }
        }
        polygon = latLngPairsToPolygon(pairs);
      }

      const isPlanned = Boolean(item.isPlannedOutage);
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const rawCause = item.probableCause ? String(item.probableCause).trim() : null;
      const causeCategory = isPlanned ? 'planned_maintenance' : normalizeCause(rawCause);
      const crewRaw = (item.omsStatusDescription || item.outageMapCode || '').trim() || null;

      const city = titleCase(item.outageCity?.[0]?.outageCityName);
      const county = titleCase(item.outageCounty?.[0]?.outageCountyName);

      const sourceId =
        item.omsOutageId != null && String(item.omsOutageId).trim() !== ''
          ? String(item.omsOutageId).trim()
          : stableHash(`us-id-idaho-power:${lat.toFixed(5)}:${lng.toFixed(5)}:${item.omsOutageStartDate || ''}`);

      outages.push({
        id: `us-id-idaho-power:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: 'us-id-idaho-power',
        utility_name: 'Idaho Power',
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-ID',
        municipality: city,
        area: county || city,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: causeCategory,
        cause_raw: rawCause,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: localDateTimeToIsoUtc(item.omsOutageStartDate, 'America/Boise'),
        etr: localDateTimeToIsoUtc(item.omsEstimatedOutageRestorationDate, 'America/Boise'),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon,
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
