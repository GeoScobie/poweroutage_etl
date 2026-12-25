/**
 * Reusable Duke Energy Outage Adapter (NC/SC, FL, IN, OH/KY)
 *
 * Official public Duke Energy Outage Map API (used by https://outagemap.duke-energy.com/):
 *   GET https://prod.apigee.duke-energy.app/outage-maps/v1/outages?jurisdiction={DEC|DEF|DEI|DEM}
 *
 * Jurisdictions:
 *   - DEC: Duke Energy Carolinas & Progress (NC / SC)
 *   - DEF: Duke Energy Florida (FL)
 *   - DEI: Duke Energy Indiana (IN)
 *   - DEM: Duke Energy Ohio & Kentucky (OH / KY)
 *
 * Returns WGS84 points, optional convexHull polygons, customer counts, and planned/unplanned status.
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
import { normalizeCause, normalizeCrewStatus, stableHash } from '../utils/normalize.ts';

export type DukeJurisdiction = 'DEC' | 'DEF' | 'DEI' | 'DEM';

export interface DukeEnergyAdapterConfig {
  utility_id: string;
  utility_name: string;
  region: string;
  jurisdiction: DukeJurisdiction;
}

interface DukeHullPoint {
  lat?: number;
  lng?: number;
}

interface DukeOutageItem {
  sourceEventNumber?: string | number | null;
  deviceLatitudeLocation?: number | null;
  deviceLongitudeLocation?: number | null;
  customersAffectedNumber?: number | null;
  convexHull?: DukeHullPoint[] | null;
  outageCause?: string | null;
  causeDescription?: string | null;
  crewStatTxt?: string | null;
}

interface DukeOutageResponse {
  data?: DukeOutageItem[] | null;
}

// Public non-sensitive client config published by https://outagemap.duke-energy.com/
const DUKE_EMP_BASE = 'https://prod.apigee.duke-energy.app/outage-maps/v1/outages';
const DUKE_CLIENT_AUTH =
  'Basic ' +
  Buffer.from(
    'hdAoFtA9A6ZhILfDRTP99Wsx6gvGFF5yqz2qJjpbTvBsJNGn:TZitVZWEcEY9YG2y2HtWeLDdisK3jwjxBpC5G7mnYJzuyGpPog68iIQQIhA0AKC6'
  ).toString('base64');

export class DukeEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: DukeEnergyAdapterConfig;

  constructor(cfg: DukeEnergyAdapterConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      source_platform: 'duke-energy-json',
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const url = `${DUKE_EMP_BASE}?jurisdiction=${encodeURIComponent(this.cfg.jurisdiction)}`;

    const payload = await fetchJson<DukeOutageResponse>(url, {
      headers: {
        Authorization: DUKE_CLIENT_AUTH,
        Accept: 'application/json',
      },
      timeoutMs: 20_000,
      retries: 2,
    });

    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of rows) {
      const lat = Number(item.deviceLatitudeLocation);
      const lng = Number(item.deviceLongitudeLocation);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        continue;
      }

      const customers = Math.max(0, Math.round(Number(item.customersAffectedNumber ?? 0) || 0));
      totalCustomers += customers;

      let polygon: GeoPolygon | null = null;
      if (Array.isArray(item.convexHull) && item.convexHull.length >= 3) {
        const pairs: Array<[number, number]> = [];
        for (const p of item.convexHull) {
          if (Number.isFinite(p?.lat) && Number.isFinite(p?.lng)) {
            pairs.push([Number(p.lat), Number(p.lng)]);
          }
        }
        polygon = latLngPairsToPolygon(pairs);
      }

      const rawCause = (item.causeDescription || item.outageCause || '').trim() || null;
      const isPlanned = Boolean(rawCause && /planned/i.test(rawCause));
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeCategory = isPlanned ? 'planned_maintenance' : normalizeCause(rawCause);
      const crewRaw = item.crewStatTxt ? String(item.crewStatTxt).trim() : null;

      const sourceId =
        item.sourceEventNumber != null && String(item.sourceEventNumber).trim() !== ''
          ? String(item.sourceEventNumber).trim()
          : stableHash(`${this.cfg.utility_id}:${lat.toFixed(5)}:${lng.toFixed(5)}:${customers}`);

      outages.push({
        id: `${this.cfg.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: this.cfg.region,
        municipality: null,
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: causeCategory,
        cause_raw: rawCause,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: null,
        etr: null,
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
