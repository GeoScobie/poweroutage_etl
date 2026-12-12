/**
 * Puerto Rico — LUMA Energy Regional Outage Adapter
 *
 * Covers all 7 Puerto Rico service regions (~1.47M customers):
 *   San Juan, Bayamón, Carolina, Caguas, Arecibo, Mayagüez, and Ponce.
 * Endpoint:
 *   https://api.miluma.lumapr.com/miluma-outage-api/outage/regionsWithoutService
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, toIsoUtc } from '../utils/normalize.ts';

const LUMA_REGIONS_URL =
  'https://api.miluma.lumapr.com/miluma-outage-api/outage/regionsWithoutService';

interface LumaRegionEntry {
  name?: string;
  totalClients?: number;
  totalClientsWithoutService?: number;
  totalClientsAffectedByPlannedOutage?: number;
  totalClientsAffectedByLoadShed?: number;
  percentageClientsWithoutService?: number;
}

interface LumaResponse {
  regions?: LumaRegionEntry[];
  totals?: {
    totalClients?: number;
    totalClientsWithoutService?: number;
    totalClientsAffectedByPlannedOutage?: number;
  };
  timestamp?: string;
}

const PR_REGION_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  'san juan': { lat: 18.424, lng: -66.06 },
  bayamon: { lat: 18.388, lng: -66.165 },
  carolina: { lat: 18.381, lng: -65.957 },
  caguas: { lat: 18.234, lng: -66.035 },
  arecibo: { lat: 18.45, lng: -66.72 },
  mayaguez: { lat: 18.201, lng: -67.14 },
  ponce: { lat: 18.011, lng: -66.614 },
};

function parseLumaTimestamp(raw: string | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  // Format: "12/11/2026 08:40 PM" (AST, UTC-4)
  const m = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m) {
    const [, mo, d, y, hStr, min, ampm] = m;
    let h = Number(hStr);
    if (ampm.toUpperCase() === 'PM' && h < 12) h += 12;
    if (ampm.toUpperCase() === 'AM' && h === 12) h = 0;
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), h + 4, Number(min), 0);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return toIsoUtc(cleaned);
}

export class LumaPuertoRicoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-pr-luma',
    utility_name: 'LUMA Energy (Puerto Rico)',
    country: 'US',
    region: 'US-PR',
    source_platform: 'luma-miluma-api',
    bbox: [17.85, -67.35, 18.55, -65.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<LumaResponse>(LUMA_REGIONS_URL, {
      timeoutMs: 12_000,
    });

    const regions = Array.isArray(data?.regions) ? data.regions : [];
    const updatedIso = parseLumaTimestamp(data?.timestamp) ?? ingestedAt;

    const outages: NormalizedOutage[] = [];
    const countyAreas: AdapterCountyArea[] = [];

    for (const reg of regions) {
      const name = cleanText(reg.name);
      if (!name) continue;
      const key = name.toLowerCase();
      const loc = PR_REGION_CENTROIDS[key] ?? { lat: 18.22, lng: -66.45 };
      const custOut =
        typeof reg.totalClientsWithoutService === 'number'
          ? reg.totalClientsWithoutService
          : 0;
      const custTotal =
        typeof reg.totalClients === 'number' ? reg.totalClients : null;
      const plannedCust =
        typeof reg.totalClientsAffectedByPlannedOutage === 'number'
          ? reg.totalClientsAffectedByPlannedOutage
          : 0;

      countyAreas.push({
        country: 'US',
        region: 'US-PR',
        name: `${name} Region`,
        area_type: 'municipality',
        outages_count: custOut > 0 ? 1 : 0,
        customers_affected: custOut,
        customers_served: custTotal,
        location: loc,
        bbox: null,
        polygon: null,
      });

      if (custOut > 0) {
        const isPlannedMajority = plannedCust > 0 && plannedCust >= custOut * 0.6;
        const outageType = isPlannedMajority ? 'planned' : 'unplanned';
        const slug = key.replace(/[^a-z0-9]+/g, '-');
        outages.push({
          id: `${this.meta.utility_id}:${slug}`,
          source_outage_id: slug,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'US',
          region: 'US-PR',
          municipality: `${name} Region`,
          area:
            plannedCust > 0
              ? `${plannedCust.toLocaleString()} planned / ${(custOut - plannedCust).toLocaleString()} unplanned`
              : 'Regional aggregate outage',
          outage_type: outageType,
          customers_affected: custOut,
          customers_affected_masked: false,
          cause_category: isPlannedMajority ? 'planned_maintenance' : 'under_investigation',
          cause_raw: isPlannedMajority ? 'Planned maintenance' : 'Regional service interruption',
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: updatedIso,
          ingested_at: ingestedAt,
          location: loc,
          polygon: null,
        });
      }
    }

    const totalTracked =
      typeof data?.totals?.totalClients === 'number'
        ? data.totals.totalClients
        : countyAreas.reduce((s, c) => s + (c.customers_served ?? 0), 0);

    const totalOut =
      typeof data?.totals?.totalClientsWithoutService === 'number'
        ? data.totals.totalClientsWithoutService
        : outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedIso,
      customers_served: totalTracked || 1_468_000,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
