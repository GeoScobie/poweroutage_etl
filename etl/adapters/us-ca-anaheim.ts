/**
 * Anaheim Public Utilities (City of Anaheim, CA) — Electric Outage Map adapter
 *
 * Official public GeoJSON (no auth), served by the APU outage viewer at
 * https://gis.anaheim.net/electricoutages/map_currentonly.html:
 *   GET https://gis.anaheim.net/electricoutages/ActiveIncidents.cshtml
 *   GET https://gis.anaheim.net/electricoutages/PreviousIncidents.cshtml?date1=M/D/YYYY&date2=M/D/YYYY
 *       (historical; the viewer's "Past Outages" mode, max 90-day range)
 *
 * Response (Content-Type text/html, body is JSON):
 *   { "type": "FeatureCollection", "features": [
 *       { "type": "Feature",
 *         "geometry": { "type": "Point", "coordinates": [lng, lat] },   // WGS84 (viewer: SpatialReference 4326)
 *         "properties": { "ID": <incident id>, "startTime": ..., "endTime": ... } }, ... ] }
 *
 * The viewer (CreateMultiPoints) emits ONE FEATURE PER AFFECTED CUSTOMER and groups
 * features by properties.ID; the popup "Customers" value is the number of features
 * sharing that ID. This adapter does the same: group by ID, customers_affected =
 * feature count, location = centre of the group's extent (as the viewer plots it).
 * For current outages the popup labels endTime "Expected End" (ETR); for past
 * outages it is the actual end.
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface AnaheimOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Endpoint URL (default Anaheim ActiveIncidents.cshtml) */
  url?: string;
  /** IANA timezone for naive local timestamps (default America/Los_Angeles) */
  timezone?: string;
  /** Optional service-territory bounding box [minLat, minLng, maxLat, maxLng] */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface AnaheimFeature {
  type?: string;
  geometry?: {
    type?: string;
    coordinates?: unknown;
    x?: unknown;
    y?: unknown;
  } | null;
  properties?: Record<string, unknown> | null;
}

interface AnaheimCollection {
  type?: string;
  features?: AnaheimFeature[] | null;
}

const DEFAULT_URL = 'https://gis.anaheim.net/electricoutages/ActiveIncidents.cshtml';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function to24h(h: number, ampm: string | undefined): number {
  if (!ampm) return h;
  const pm = /pm/i.test(ampm);
  if (pm && h < 12) return h + 12;
  if (!pm && h === 12) return 0;
  return h;
}

/**
 * Parses Anaheim timestamps. Handles ASP.NET "/Date(ms)/" (and "/Date(ms-0700)/"),
 * epoch numbers, ISO strings with offsets, and naive US local strings
 * ("M/D/YYYY h:mm[:ss] AM", "YYYY-MM-DD HH:mm[:ss]") in the given timezone.
 */
export function parseAnaheimTime(value: unknown, timeZone: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return toIsoUtc(value);
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s || /^(null|undefined|n\/a|unknown|pending|tbd)$/i.test(s)) return null;
  if (/\b(0001|1900)\b/.test(s)) return null;

  const asp = s.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/);
  if (asp) {
    const ms = Number(asp[1]);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return new Date(ms).toISOString();
  }
  if (/^\d{9,13}$/.test(s)) return toIsoUtc(Number(s));
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s) && /^\d{4}-\d{2}-\d{2}T/.test(s)) return toIsoUtc(s);

  let m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?(?:\s+[A-Z]{2,4})?$/
  );
  if (m) {
    const [, mo, d, y, h = '0', mi = '00', se = '00', ap] = m;
    const hh = to24h(Number(h), ap?.replace(/\./g, ''));
    return localDateTimeToIsoUtc(
      `${y}-${pad(Number(mo))}-${pad(Number(d))} ${pad(hh)}:${mi}:${se}`,
      timeZone
    );
  }

  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/);
  if (m) {
    const [, y, mo, d, h = '0', mi = '00', se = '00', ap] = m;
    const hh = to24h(Number(h), ap);
    return localDateTimeToIsoUtc(`${y}-${mo}-${d} ${pad(hh)}:${mi}:${se}`, timeZone);
  }

  return toIsoUtc(s);
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Returns [lng, lat] for a feature, accepting GeoJSON Point or Esri {x, y}. */
function featureLngLat(f: AnaheimFeature): [number, number] | null {
  const g = f.geometry;
  if (!g) return null;
  if (Array.isArray(g.coordinates) && g.coordinates.length >= 2 && !Array.isArray(g.coordinates[0])) {
    const lng = num(g.coordinates[0]);
    const lat = num(g.coordinates[1]);
    if (lng !== null && lat !== null) return [lng, lat];
  }
  const x = num(g.x);
  const y = num(g.y);
  if (x !== null && y !== null) return [x, y];
  return null;
}

function prop(p: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) {
    if (p[n] !== undefined && p[n] !== null) return p[n];
  }
  const lower = new Map(Object.keys(p).map((k) => [k.toLowerCase(), k]));
  for (const n of names) {
    const k = lower.get(n.toLowerCase());
    if (k !== undefined && p[k] !== undefined && p[k] !== null) return p[k];
  }
  return undefined;
}

export interface AnaheimParseStats {
  features: number;
  skipped_null: number;
  skipped_no_id: number;
  skipped_bad_coords: number;
  skipped_oob: number;
}

/**
 * Parses an Anaheim FeatureCollection body (string or parsed object) into normalized
 * outages, grouping per-customer features by incident ID exactly like the viewer.
 */
export function parseAnaheimIncidents(
  body: string | unknown,
  cfg: AnaheimOutageAdapterConfig,
  ingestedAt: string = new Date().toISOString()
): { outages: NormalizedOutage[]; stats: AnaheimParseStats } {
  const stats: AnaheimParseStats = {
    features: 0,
    skipped_null: 0,
    skipped_no_id: 0,
    skipped_bad_coords: 0,
    skipped_oob: 0,
  };
  let data: unknown = body;
  if (typeof body === 'string') {
    const t = body.trim().replace(/^\uFEFF/, '');
    if (!t) throw new Error(`Anaheim returned an empty body for ${cfg.utility_id}`);
    data = JSON.parse(t);
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`Anaheim returned an unexpected payload for ${cfg.utility_id}`);
  }
  const coll = data as AnaheimCollection;
  if (coll.features !== undefined && coll.features !== null && !Array.isArray(coll.features)) {
    throw new Error(`Anaheim features is not an array for ${cfg.utility_id}`);
  }
  const features = Array.isArray(coll.features) ? coll.features : [];
  stats.features = features.length;
  const tz = cfg.timezone ?? 'America/Los_Angeles';

  interface Group {
    id: string;
    pts: [number, number][];
    start: unknown;
    end: unknown;
    props: Record<string, unknown>;
  }
  const groups = new Map<string, Group>();

  for (const f of features) {
    if (!f || typeof f !== 'object') {
      stats.skipped_null++;
      continue;
    }
    const p = f.properties && typeof f.properties === 'object' ? f.properties : {};
    const rawId = prop(p, 'ID', 'IncidentID', 'IncidentId', 'OBJECTID');
    const ll = featureLngLat(f);
    if (!ll) {
      stats.skipped_bad_coords++;
      continue;
    }
    let [lng, lat] = ll;
    // Guard against swapped [lat, lng] ordering: Anaheim is ~33.8N, -117.8E.
    if (lat < 0 && lng > 0 && Math.abs(lng) <= 90) {
      [lng, lat] = [lat, lng];
    }
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001)) {
      stats.skipped_bad_coords++;
      continue;
    }
    if (cfg.bbox) {
      const [minLat, minLng, maxLat, maxLng] = cfg.bbox;
      if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) {
        stats.skipped_oob++;
        continue;
      }
    }
    const id =
      rawId !== undefined && String(rawId).trim() !== ''
        ? String(rawId).trim()
        : `anon-${stableHash(`${lng.toFixed(5)}:${lat.toFixed(5)}:${String(prop(p, 'startTime') ?? '')}`)}`;
    if (rawId === undefined || String(rawId).trim() === '') stats.skipped_no_id++;

    const g = groups.get(id);
    if (g) {
      g.pts.push([lng, lat]);
      if (g.start === undefined) g.start = prop(p, 'startTime', 'StartTime', 'Start');
      if (g.end === undefined) g.end = prop(p, 'endTime', 'EndTime', 'End');
    } else {
      groups.set(id, {
        id,
        pts: [[lng, lat]],
        start: prop(p, 'startTime', 'StartTime', 'Start'),
        end: prop(p, 'endTime', 'EndTime', 'End'),
        props: p,
      });
    }
  }

  const outages: NormalizedOutage[] = [];
  for (const g of groups.values()) {
    const lngs = g.pts.map((q) => q[0]);
    const lats = g.pts.map((q) => q[1]);
    const location: GeoPoint = {
      lat: Number(((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(6)),
      lng: Number(((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(6)),
    };
    const causeRaw = cleanText(prop(g.props, 'cause', 'Cause', 'Description', 'reason'));
    const plannedRaw = prop(g.props, 'planned', 'Planned', 'isPlanned');
    const planned =
      plannedRaw === true || plannedRaw === 1 || /^(y|yes|true|1|planned)$/i.test(String(plannedRaw ?? ''));

    outages.push({
      id: `${cfg.utility_id}:${g.id}`,
      source_outage_id: g.id,
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      source_platform: 'anaheim-apu-geojson',
      country: cfg.country,
      region: cfg.region,
      municipality: 'Anaheim',
      area: cleanText(prop(g.props, 'area', 'Area', 'location', 'Location')) || null,
      outage_type: planned ? 'planned' : 'unplanned',
      customers_affected: g.pts.length,
      customers_affected_masked: false,
      cause_category: planned ? 'planned_maintenance' : normalizeCause(causeRaw),
      cause_raw: causeRaw || null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: parseAnaheimTime(g.start, tz),
      etr: parseAnaheimTime(g.end, tz),
      source_updated_at: null,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: { customer_points: g.pts.length },
    });
  }
  return { outages, stats };
}

export class AnaheimOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: AnaheimOutageAdapterConfig;
  private readonly url: string;

  constructor(cfg: AnaheimOutageAdapterConfig) {
    this.cfg = cfg;
    this.url = cfg.url ?? DEFAULT_URL;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'anaheim-apu-geojson',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const body = await fetchText(this.url, {
      timeoutMs: this.cfg.timeoutMs ?? 15000,
      headers: { Accept: 'application/json, text/html;q=0.9, */*;q=0.8' },
    });
    if (body === null) throw new Error(`Anaheim returned no body for ${this.cfg.utility_id}`);
    const { outages } = parseAnaheimIncidents(body, this.cfg, ingestedAt);
    const total = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: total,
      outages_reported: outages.length,
      outages,
    };
  }
}
