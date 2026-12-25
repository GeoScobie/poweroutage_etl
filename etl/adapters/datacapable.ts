/**
 * Reusable DataCapable Outage Map Adapter
 *
 * DataCapable ("Utilisocial") hosts public outage map JSON for several utilities.
 * Two URL shapes are in use:
 *   - cache:  https://{tenant}.datacapable.com/datacapable/v2/cache/p/{provider}/r/{region}/map/events
 *             (CenterPoint Energy Texas keeps its own dedicated adapter in tx-centerpoint.ts)
 *   - direct: https://{tenant}.datacapable.com/datacapable/v2/p/{provider}/map/events
 *             (Seattle City Light: https://scl.datacapable.com/datacapable/v2/p/scl/map/events)
 *
 * Returns an array of events with flat latitude/longitude (WGS84), numPeople,
 * startTime / etrTime / lastUpdatedTime (unix ms), status, cause, identifier,
 * optional city/state, optional additionalProperties (AREA_CITY, AREA_COUNTY, city, states, stateList),
 * and optional Esri polygons ({ rings, spatialReference }).
 *
 * Always poll the official source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, normalizeCrewStatus, toIsoUtc } from '../utils/normalize.ts';

const SHARED_FETCH_CACHE_TTL_MS = 10_000;
const sharedFetchCache = new Map<string, { promise: Promise<DataCapableEvent[] | null>; fetchedAt: number }>();

function fetchDataCapableEventsCached(eventsUrl: string): Promise<DataCapableEvent[] | null> {
  const now = Date.now();
  const cached = sharedFetchCache.get(eventsUrl);
  if (cached && now - cached.fetchedAt < SHARED_FETCH_CACHE_TTL_MS) {
    return cached.promise;
  }
  const promise = fetchJson<DataCapableEvent[]>(eventsUrl, { timeoutMs: 20_000 }).catch((err) => {
    sharedFetchCache.delete(eventsUrl);
    throw err;
  });
  sharedFetchCache.set(eventsUrl, { promise, fetchedAt: now });
  return promise;
}

export interface DataCapableAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Full events endpoint URL */
  eventsUrl: string;
  bbox?: [number, number, number, number];
  /** Keep events reporting zero customers (default false, matching CenterPoint) */
  includeZeroCustomerEvents?: boolean;
  /** Optional 2-letter US state filter for multi-state DataCapable feeds (e.g. Xcel Energy) */
  stateFilter?: string;
  /** Strictly drop non-electric (water/wastewater/sewer/gas/fiber) events on combined municipal utilities */
  electricOnly?: boolean;
}

interface DataCapableEvent {
  id?: number | string | null;
  startTime?: number | null;
  lastUpdatedTime?: number | null;
  etrTime?: number | null;
  numPeople?: number | null;
  status?: string | null;
  identifier?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  cause?: string | null;
  title?: string | null;
  description?: string | null;
  type?: string | null;
  city?: string | null;
  county?: string | null;
  state?: string | null;
  additionalProperties?: Array<{ property?: string; value?: string | number | string[] }> | null;
  polygons?: {
    rings?: number[][][];
    spatialReference?: { wkid?: number; latestWkid?: number };
  } | null;
}

function esriPolygonToGeoJson(poly: DataCapableEvent['polygons']): GeoPolygon | null {
  if (!poly || !Array.isArray(poly.rings) || poly.rings.length === 0) return null;
  const wkid = poly.spatialReference?.latestWkid ?? poly.spatialReference?.wkid ?? 4326;
  if (wkid !== 4326) return null;
  const rings = poly.rings
    .filter((ring) => Array.isArray(ring) && ring.length >= 4)
    .map((ring) =>
      ring
        .filter((pt) => Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
        .map((pt) => [Number(pt[0]), Number(pt[1])])
    )
    .filter((ring) => ring.length >= 4);
  return rings.length > 0 ? { type: 'Polygon', coordinates: rings } : null;
}

const NON_ELECTRIC_EVENT_RE =
  /\b(water|wastewater|sewer|hydrant|main\s*break|boil\s*(?:water\s*)?advisory|natural\s*gas|gas\s*leak|smoke\s*testing|fiber|internet|broadband|telecom|stormwater|sanitation)\b/i;
const ELECTRIC_EVENT_RE = /\b(electric|power|substation|feeder|transformer|wire|pole|breaker|grid)\b/i;

function isNonElectricEvent(e: DataCapableEvent): boolean {
  const parts: string[] = [];
  if (e.title) parts.push(e.title);
  if (e.description) parts.push(e.description);
  if (e.type) parts.push(e.type);
  if (e.cause) parts.push(e.cause);
  if (Array.isArray(e.additionalProperties)) {
    for (const prop of e.additionalProperties) {
      if (prop.value != null) {
        parts.push(Array.isArray(prop.value) ? prop.value.join(' ') : String(prop.value));
      }
    }
  }
  const haystack = parts.join(' ');
  if (!haystack) return false;
  return NON_ELECTRIC_EVENT_RE.test(haystack) && !ELECTRIC_EVENT_RE.test(haystack);
}

function matchesStateFilter(e: DataCapableEvent, targetState: string): boolean {
  const target = targetState.trim().toUpperCase();
  if (e.state && e.state.trim().toUpperCase() === target) return true;
  if (Array.isArray(e.additionalProperties)) {
    for (const prop of e.additionalProperties) {
      const key = (prop.property ?? '').toLowerCase();
      if (key === 'states' || key === 'statelist' || key === 'state') {
        if (Array.isArray(prop.value)) {
          if (prop.value.some((v) => String(v).trim().toUpperCase() === target)) return true;
        } else if (prop.value != null) {
          const parts = String(prop.value)
            .split(/[,\s]+/)
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean);
          if (parts.includes(target)) return true;
        }
      }
    }
  }
  return false;
}

export class DataCapableAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: DataCapableAdapterConfig;

  constructor(config: DataCapableAdapterConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'datacapable-json',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const events = this.cfg.stateFilter
      ? await fetchDataCapableEventsCached(this.cfg.eventsUrl)
      : await fetchJson<DataCapableEvent[]>(this.cfg.eventsUrl, { timeoutMs: 20_000 });
    if (!Array.isArray(events)) {
      throw new Error(this.meta.utility_name + ' DataCapable response was not an array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    let latestUpdatedMs = 0;

    for (const e of events) {
      if (this.cfg.stateFilter && !matchesStateFilter(e, this.cfg.stateFilter)) continue;
      if (this.cfg.electricOnly && isNonElectricEvent(e)) continue;

      const rawId =
        e.identifier != null && String(e.identifier).trim()
          ? String(e.identifier).trim()
          : e.id != null
            ? String(e.id)
            : null;
      if (!rawId || dedup.has(rawId)) continue;

      const lat = typeof e.latitude === 'number' ? e.latitude : null;
      const lng = typeof e.longitude === 'number' ? e.longitude : null;
      if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const customers = typeof e.numPeople === 'number' ? e.numPeople : 0;
      if (customers <= 0 && !this.cfg.includeZeroCustomerEvents) continue;

      let city: string | null = cleanText(e.city);
      let county: string | null = cleanText(e.county);
      if (Array.isArray(e.additionalProperties)) {
        for (const prop of e.additionalProperties) {
          const key = prop.property;
          const val = Array.isArray(prop.value) ? prop.value[0] : prop.value;
          if ((key === 'AREA_CITY' || key === 'city') && val) city = cleanText(String(val));
          if ((key === 'AREA_COUNTY' || key === 'counties') && val) county = cleanText(String(val));
        }
      }

      const causeRaw = cleanText(e.cause);
      const statusRaw = cleanText(e.status);
      const outageType: OutageType =
        causeRaw?.toLowerCase().includes('planned') ||
        statusRaw?.toLowerCase().includes('planned') ||
        e.title?.toLowerCase().includes('planned')
          ? 'planned'
          : 'unplanned';

      if (typeof e.lastUpdatedTime === 'number' && e.lastUpdatedTime > latestUpdatedMs) {
        latestUpdatedMs = e.lastUpdatedTime;
      }

      const location: GeoPoint = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };

      dedup.set(rawId, {
        id: this.meta.utility_id + ':' + rawId,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: city,
        area: county,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: e.startTime ? toIsoUtc(e.startTime) : null,
        etr: e.etrTime ? toIsoUtc(e.etrTime) : null,
        source_updated_at: e.lastUpdatedTime ? toIsoUtc(e.lastUpdatedTime) : ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: esriPolygonToGeoJson(e.polygons),
      });
    }

    const outages = Array.from(dedup.values());
    const totalCustomers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestUpdatedMs > 0 ? new Date(latestUpdatedMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
