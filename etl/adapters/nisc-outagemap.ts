/**
 * Reusable NISC "Outage Web Map" (outagemap.coop / SmartHub) Adapter
 *
 * Powers NISC-hosted cooperative, mutual, and PUD outage maps, e.g. the
 * Washington co-ops and PUDs on https://{coop}.outagemap.coop/.
 *
 * Official public JSON (no auth), served from NISC's data host:
 *   GET https://outagemap-data.cloud.coop/{coop}/Hosted_Outage_Map/config.json
 *   GET https://outagemap-data.cloud.coop/{coop}/Hosted_Outage_Map/summary.json
 *
 * summary.json:
 *   { totalServed, lastUpdate (epoch ms), regionDataSets: [...],
 *     outages: [{ id, nbrOut, timeOff (epoch ms), planned?, cause?, causeGroup?,
 *                 estimateTime? (epoch ms), crewAssigned?, x, y }] }
 *
 * Coordinates: x/y are offsets (Web Mercator metres) from the south-west corner of
 * config.json mapSettings.boundaryExtent [minX, minY, maxX, maxY]. Absolute
 * Web Mercator = (x + minX, y + minY), then converted to WGS84.
 *
 * CRS note: config.json mapSettings.mapSpatialReference often names the co-op's
 * source GIS projection (e.g. "NAD83 / Indiana East (ftUS)", EPSG:2965, or
 * Michigan North ft), but boundaryExtent and the outage x/y offsets are Web
 * Mercator metres. The NISC viewer adds boundaryExtent[0..1] to x/y and draws the
 * result on an EPSG:3857 OpenLayers map without reprojecting from
 * mapSpatialReference, so the Web Mercator conversion below is correct for
 * state-plane tenants too.
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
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

const NISC_DATA_HOST = 'https://outagemap-data.cloud.coop';
const DEFAULT_CONFIG_NAME = 'Hosted_Outage_Map';
const WEB_MERCATOR_HALF_WORLD = 20037508.342789244;
const CONFIG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const configCache = new Map<string, { config: NiscConfig; fetchedAt: number }>();

export interface NiscOutageMapAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** NISC tenant slug, e.g. "opalco" for https://opalco.outagemap.coop/ */
  coop: string;
  /** Config name (default "Hosted_Outage_Map") */
  configName?: string;
  /** Data host override (default https://outagemap-data.cloud.coop) */
  dataHost?: string;
  bbox?: [number, number, number, number];
  /** Optional geographic predicate to drop out-of-state incidents on multi-state co-ops */
  filterLocation?: (point: GeoPoint) => boolean;
  /**
   * Override for customers served when summary.json totalServed does not match the
   * utility's tracked customer count (e.g. Ontonagon County REA reports 5226 while
   * its county breakdown sums to 2544). When set, this value is published instead.
   */
  customersServedOverride?: number;
}

interface NiscConfig {
  mapSettings?: {
    boundaryExtent?: number[];
  };
}

interface NiscOutage {
  id?: string | number | null;
  nbrOut?: number | null;
  timeOff?: number | null;
  planned?: boolean | null;
  cause?: string | null;
  causeGroup?: string | null;
  estimateTime?: number | null;
  crewAssigned?: boolean | null;
  x?: number | null;
  y?: number | null;
}

interface NiscSummary {
  totalServed?: number | null;
  lastUpdate?: number | null;
  outages?: NiscOutage[];
}

/** Converts Web Mercator metres to WGS84 degrees. */
export function webMercatorToWgs84(mx: number, my: number): GeoPoint {
  const lng = (mx / WEB_MERCATOR_HALF_WORLD) * 180;
  const lat =
    (2 * Math.atan(Math.exp((my / WEB_MERCATOR_HALF_WORLD) * Math.PI)) - Math.PI / 2) *
    (180 / Math.PI);
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function isValidWgs84(p: GeoPoint | null): p is GeoPoint {
  return (
    p !== null &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lng) <= 180
  );
}

export class NiscOutageMapAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly summaryUrl: string;
  private readonly configUrl: string;
  private readonly filterLocation?: (point: GeoPoint) => boolean;
  private readonly customersServedOverride: number | null;

  constructor(config: NiscOutageMapAdapterConfig) {
    const host = (config.dataHost ?? NISC_DATA_HOST).replace(/\/+$/, '');
    const configName = encodeURIComponent(config.configName ?? DEFAULT_CONFIG_NAME);
    const base = `${host}/${encodeURIComponent(config.coop)}/${configName}`;
    this.summaryUrl = `${base}/summary.json`;
    this.configUrl = `${base}/config.json`;
    this.filterLocation = config.filterLocation;
    this.customersServedOverride =
      typeof config.customersServedOverride === 'number' && config.customersServedOverride > 0
        ? Math.round(config.customersServedOverride)
        : null;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'nisc-outagemap',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const now = Date.now();
    const cached = configCache.get(this.configUrl);
    const hasFreshCache = cached !== undefined && now - cached.fetchedAt < CONFIG_CACHE_TTL_MS;

    const [summary, fetchedCfg] = await Promise.all([
      fetchJson<NiscSummary>(this.summaryUrl, { timeoutMs: 15_000 }),
      hasFreshCache
        ? Promise.resolve(cached.config)
        : fetchJson<NiscConfig>(this.configUrl, { timeoutMs: 15_000 }),
    ]);

    if (!summary || typeof summary !== 'object') {
      throw new Error(`NISC summary missing for ${this.meta.utility_id}`);
    }

    let cfg = fetchedCfg;
    if (!hasFreshCache && cfg && typeof cfg === 'object') {
      configCache.set(this.configUrl, { config: cfg, fetchedAt: Date.now() });
    }

    let extent = cfg?.mapSettings?.boundaryExtent;
    const rawOutagesPreview = Array.isArray(summary.outages) ? summary.outages : [];
    if (
      hasFreshCache &&
      rawOutagesPreview.length > 0 &&
      (!Array.isArray(extent) || !Number.isFinite(extent[0]) || !Number.isFinite(extent[1]))
    ) {
      // Refresh stale/incomplete cached config once before failing georeferencing.
      cfg = await fetchJson<NiscConfig>(this.configUrl, { timeoutMs: 15_000 });
      if (cfg && typeof cfg === 'object') {
        configCache.set(this.configUrl, { config: cfg, fetchedAt: Date.now() });
      }
      extent = cfg?.mapSettings?.boundaryExtent;
    }
    const originX = Array.isArray(extent) && Number.isFinite(extent[0]) ? Number(extent[0]) : null;
    const originY = Array.isArray(extent) && Number.isFinite(extent[1]) ? Number(extent[1]) : null;

    const rawOutages = Array.isArray(summary.outages) ? summary.outages : [];
    if (rawOutages.length > 0 && (originX === null || originY === null)) {
      throw new Error(
        `NISC config for ${this.meta.utility_id} lacks mapSettings.boundaryExtent; cannot georeference ${rawOutages.length} outages`
      );
    }

    const sourceUpdatedAt = toIsoUtc(summary.lastUpdate) ?? ingestedAt;
    const dedup = new Map<string, NormalizedOutage>();

    for (const o of rawOutages) {
      const customers =
        typeof o.nbrOut === 'number' && Number.isFinite(o.nbrOut) ? Math.round(o.nbrOut) : null;
      // The NISC viewer itself hides records with no customers out.
      if (customers !== null && customers <= 0) continue;

      let location: GeoPoint | null = null;
      if (
        originX !== null &&
        originY !== null &&
        typeof o.x === 'number' &&
        typeof o.y === 'number' &&
        Number.isFinite(o.x) &&
        Number.isFinite(o.y)
      ) {
        const p = webMercatorToWgs84(o.x + originX, o.y + originY);
        if (isValidWgs84(p)) location = p;
      }

      if (this.filterLocation && (!location || !this.filterLocation(location))) {
        continue;
      }

      const sourceOutageId =
        o.id !== null && o.id !== undefined && String(o.id).trim()
          ? String(o.id).trim()
          : stableHash(`${o.x}|${o.y}|${o.timeOff}|${customers}`);
      if (dedup.has(sourceOutageId)) continue;

      const outageType: OutageType = o.planned === true ? 'planned' : 'unplanned';
      const causeRaw = cleanText(o.cause) ?? cleanText(o.causeGroup);
      const crewRaw =
        typeof o.crewAssigned === 'boolean' ? (o.crewAssigned ? 'Crew assigned' : null) : null;

      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(
          causeRaw && /^none selected$/i.test(causeRaw) ? null : causeRaw,
          outageType
        ),
        cause_raw: causeRaw && /^none selected$/i.test(causeRaw) ? null : causeRaw,
        crew_status: crewRaw ? normalizeCrewStatus(crewRaw) : 'unknown',
        crew_status_raw: crewRaw,
        start_time: toIsoUtc(o.timeOff),
        etr: toIsoUtc(o.estimateTime),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    const served =
      this.customersServedOverride ??
      (typeof summary.totalServed === 'number' && summary.totalServed > 0
        ? Math.round(summary.totalServed)
        : null);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: served,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
