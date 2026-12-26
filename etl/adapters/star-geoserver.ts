/**
 * Shared STAR Energy Services "star-mapping" Public Outage Map Adapter
 *
 * Powers Minnesota cooperative public outage maps hosted by STAR Energy Services
 * (e.g. Runestone Electric Association, BENCO Electric Cooperative).
 *
 * Official public GeoServer WFS GeoJSON (no auth), requested in WGS84:
 *   GET <baseUrl>/geoserver/<workspace>/wfs?service=WFS&version=1.1.0&request=GetFeature
 *       &typename=<workspace>:<layer>&outputFormat=application/json&srsname=EPSG:4326
 *
 * Layers are either outage features (outagecount, dispatched) or township polygons
 * (twnname, outagecount, served) where only townships with outagecount > 0 are active.
 *
 * Always poll the official utility source directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

export interface StarGeoServerConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Host base URL, e.g. "https://runestone.star-mapping.com" */
  baseUrl: string;
  /** GeoServer workspace, e.g. "RunestonePublic" */
  workspace: string;
  /** Layer name inside the workspace, e.g. "PublicOutage" */
  layer: string;
  bbox?: [number, number, number, number];
}

interface WfsFeature {
  id?: string | number;
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

interface WfsCollection {
  type?: string;
  features?: WfsFeature[];
  timeStamp?: string;
}

function toPolygon(geom: WfsFeature['geometry']): GeoPolygon | null {
  if (!geom || !geom.coordinates) return null;
  if (geom.type === 'Polygon') {
    return { type: 'Polygon', coordinates: geom.coordinates as number[][][] };
  }
  if (geom.type === 'MultiPolygon') {
    const polys = geom.coordinates as number[][][][];
    if (!polys.length) return null;
    // Use the largest ring-bearing part for the representative polygon.
    let best = polys[0];
    for (const p of polys) {
      if ((p[0]?.length ?? 0) > (best[0]?.length ?? 0)) best = p;
    }
    return { type: 'Polygon', coordinates: best };
  }
  return null;
}

function pointOf(geom: WfsFeature['geometry']): GeoPoint | null {
  if (!geom || !geom.coordinates) return null;
  if (geom.type === 'Point') {
    const [lng, lat] = geom.coordinates as number[];
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    return null;
  }
  if (geom.type === 'MultiPoint') {
    const pts = geom.coordinates as number[][];
    if (pts.length && Number.isFinite(pts[0][0]) && Number.isFinite(pts[0][1])) {
      return { lat: pts[0][1], lng: pts[0][0] };
    }
  }
  return polygonCentroid(toPolygon(geom));
}

export class StarGeoServerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: StarGeoServerConfig;
  private readonly url: string;

  constructor(cfg: StarGeoServerConfig) {
    this.cfg = cfg;
    const base = cfg.baseUrl.replace(/\/+$/, '');
    const ws = encodeURIComponent(cfg.workspace);
    this.url =
      `${base}/geoserver/${ws}/wfs?service=WFS&version=1.1.0&request=GetFeature` +
      `&typename=${ws}:${encodeURIComponent(cfg.layer)}&outputFormat=application/json&srsname=EPSG:4326`;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'star-geoserver-wfs',
      ...(cfg.bbox ? { bbox: cfg.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<WfsCollection>(this.url, { timeoutMs: 20_000 });
    if (!data || !Array.isArray(data.features)) {
      throw new Error(`STAR GeoServer WFS for ${this.meta.utility_id} did not return a FeatureCollection`);
    }
    const sourceUpdatedAt =
      data.timeStamp && !Number.isNaN(Date.parse(data.timeStamp)) ? new Date(data.timeStamp).toISOString() : ingestedAt;

    const dedup = new Map<string, NormalizedOutage>();
    let servedSum = 0;
    let sawServed = false;

    for (const f of data.features) {
      const p = f.properties ?? {};
      const served = Number(p.served);
      if (p.served !== undefined && p.served !== null && Number.isFinite(served)) {
        servedSum += served;
        sawServed = true;
      }
      const count = Number(p.outagecount);
      if (!Number.isFinite(count) || count <= 0) continue;

      let location = pointOf(f.geometry);
      if (location) {
        if (
          Math.abs(location.lat) > 90 || Math.abs(location.lng) > 180 ||
          (location.lat === 0 && location.lng === 0)
        ) {
          location = null;
        } else {
          location = { lat: Number(location.lat.toFixed(6)), lng: Number(location.lng.toFixed(6)) };
        }
      }
      if (this.cfg.bbox && location) {
        const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
        if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) continue;
      }

      const township = cleanText(p.twnname);
      const rawId = p.outageid ?? f.id;
      const sourceOutageId = township
        ? `twp-${township.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
        : rawId !== undefined && rawId !== null && String(rawId).trim()
          ? String(rawId).trim()
          : stableHash(JSON.stringify([location, count]));
      if (dedup.has(sourceOutageId)) continue;

      const dispatched = cleanText(p.dispatched);
      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: township,
        area: township ? `${township} Township` : null,
        outage_type: 'unplanned',
        customers_affected: Math.round(count),
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: dispatched ? (/^(y|yes|true|1)$/i.test(dispatched) ? 'assigned' : 'unknown') : 'unknown',
        crew_status_raw: dispatched,
        start_time: null,
        etr: null,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: sawServed && servedSum > 0 ? Math.round(servedSum) : null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
      outages,
    };
  }
}
