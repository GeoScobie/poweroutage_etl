/**
 * Reusable RRAD Geospatial public outage adapter (OGC API Features / GeoJSON).
 * The summary collection is authoritative; the individual-points collection
 * describes the same outages and must not be added to it.
 */
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

type BBox = [number, number, number, number];
type Obj = Record<string, unknown>;
type Ring = number[][];

export interface RradOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  endpointUrl: string;
  bbox: BBox;
  timeoutMs?: number;
}

const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function identifier(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** RRAD publishes offset-aware updated_at values; naive status times are UTC. */
export function rradTimestamp(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  const m = s.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/i
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = '00', frac = '', zone = 'Z'] = m;
  const normalizedZone = /^[+-]\d{4}$/.test(zone)
    ? zone.slice(0, 3) + ':' + zone.slice(3)
    : zone.toUpperCase();
  const date = new Date(
    y + '-' + mo + '-' + d + 'T' + h + ':' + mi + ':' + sec +
    '.' + frac.padEnd(3, '0').slice(0, 3) + normalizedZone
  );
  if (Number.isNaN(date.getTime())) return null;
  const calendar = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (
    calendar.getUTCFullYear() !== Number(y) ||
    calendar.getUTCMonth() !== Number(mo) - 1 ||
    calendar.getUTCDate() !== Number(d) ||
    Number(h) > 23 || Number(mi) > 59 || Number(sec) > 59
  ) return null;
  return date.toISOString();
}

function list(v: unknown): string[] {
  let value = v;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s.startsWith('[')) {
      try { value = JSON.parse(s); } catch { value = [s]; }
    } else {
      value = s ? s.split(',') : [];
    }
  }
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value
      .map((x) => cleanText(x))
      .filter((x): x is string => x !== null && x.toLowerCase() !== '(unknown)')
  )];
}

function count(v: unknown): number | null {
  const n =
    typeof v === 'number' ? v :
    typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) :
    NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function ringIntegral(ring: Ring, origin: number[]): { area: number; x: number; y: number } {
  let area = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = ring[i][0] - origin[0], ay = ring[i][1] - origin[1];
    const bx = ring[i + 1][0] - origin[0], by = ring[i + 1][1] - origin[1];
    const cross = ax * by - bx * ay;
    area += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  return {
    area: area / 2,
    x: crossSafe(area) ? origin[0] + x / (3 * area) : origin[0],
    y: crossSafe(area) ? origin[1] + y / (3 * area) : origin[1],
  };
}

function crossSafe(area: number): boolean {
  return Math.abs(area) > 1e-15;
}

function inRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function inPolygon(lng: number, lat: number, rings: Ring[]): boolean {
  return inRing(lng, lat, rings[0]) && !rings.slice(1).some((r) => inRing(lng, lat, r));
}

function polygonInfo(rings: Ring[]): { area: number; location: GeoPoint } {
  const origin = rings[0][0];
  let area = 0, x = 0, y = 0;
  rings.forEach((ring, i) => {
    const p = ringIntegral(ring, origin);
    const signed = (i === 0 ? 1 : -1) * Math.abs(p.area);
    area += signed;
    x += signed * p.x;
    y += signed * p.y;
  });
  let lng = area > 0 ? x / area : origin[0];
  let lat = area > 0 ? y / area : origin[1];

  // Concave polygons or holes can put the centroid outside the affected area.
  if (!inPolygon(lng, lat, rings)) {
    const ys = [...new Set(rings.flat().map((p) => p[1]))].sort((a, b) => a - b);
    let best = -1;
    for (let k = 0; k < ys.length - 1; k++) {
      const scanY = (ys[k] + ys[k + 1]) / 2;
      const xs: number[] = [];
      for (const ring of rings) {
        for (let i = 0; i < ring.length - 1; i++) {
          const [x1, y1] = ring[i];
          const [x2, y2] = ring[i + 1];
          if ((y1 > scanY) !== (y2 > scanY)) {
            xs.push(x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1));
          }
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i++) {
        const mid = (xs[i] + xs[i + 1]) / 2;
        const width = xs[i + 1] - xs[i];
        if (width > best && inPolygon(mid, scanY, rings)) {
          best = width;
          lng = mid;
          lat = scanY;
        }
      }
      if (best > 0) break;
    }
  }
  return { area: Math.max(0, area), location: { lat, lng } };
}

interface ParsedGeometry {
  location: GeoPoint | null;
  polygon: GeoPolygon | null;
  multiPolygon?: { type: 'MultiPolygon'; coordinates: Ring[][] };
}

function parseGeometry(geometry: unknown, bbox: BBox): ParsedGeometry {
  const empty: ParsedGeometry = { location: null, polygon: null };
  if (!isObj(geometry)) return empty;

  const position = (p: unknown): number[] | null => {
    if (!Array.isArray(p) || p.length < 2) return null;
    const [lng, lat] = p;
    if (typeof lng !== 'number' || typeof lat !== 'number') return null;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    if (Math.abs(lng) > 180 || Math.abs(lat) > 90 || (lng === 0 && lat === 0)) return null;
    if (lat < bbox[0] || lng < bbox[1] || lat > bbox[2] || lng > bbox[3]) return null;
    return [lng, lat];
  };

  const polygon = (p: unknown): Ring[] | null => {
    if (!Array.isArray(p) || p.length === 0) return null;
    const rings: Ring[] = [];
    for (const raw of p) {
      if (!Array.isArray(raw) || raw.length < 3) return null;
      const ring: Ring = [];
      for (const item of raw) {
        const pos = position(item);
        if (!pos) return null;
        ring.push(pos);
      }
      const first = ring[0], last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
      if (ring.length < 4) return null;
      if (Math.abs(ringIntegral(ring, ring[0]).area) < 1e-15) return null;
      rings.push(ring);
    }
    return rings;
  };

  if (geometry.type === 'Point') {
    const p = position(geometry.coordinates);
    return p ? { location: { lat: p[1], lng: p[0] }, polygon: null } : empty;
  }
  if (geometry.type === 'Polygon') {
    const rings = polygon(geometry.coordinates);
    if (!rings) return empty;
    return { location: polygonInfo(rings).location, polygon: { type: 'Polygon', coordinates: rings } };
  }
  if (geometry.type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) return empty;
    const polygons: Ring[][] = [];
    for (const raw of geometry.coordinates) {
      const rings = polygon(raw);
      if (!rings) return empty;
      polygons.push(rings);
    }
    let bestIndex = 0;
    let best = polygonInfo(polygons[0]);
    for (let i = 1; i < polygons.length; i++) {
      const info = polygonInfo(polygons[i]);
      if (info.area > best.area) {
        best = info;
        bestIndex = i;
      }
    }
    return {
      location: best.location,
      polygon: { type: 'Polygon', coordinates: polygons[bestIndex] },
      multiPolygon: { type: 'MultiPolygon', coordinates: polygons },
    };
  }
  return empty;
}

export function parseRradOutages(
  payload: unknown,
  config: RradOutageAdapterConfig,
  ingestedAt = new Date().toISOString()
): AdapterExtractResult {
  if (!isObj(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) {
    throw new Error('Unexpected RRAD GeoJSON payload for ' + config.utility_id);
  }
  if (payload.crs != null) {
    const crs = payload.crs;
    const name = isObj(crs) && isObj(crs.properties) ? String(crs.properties.name ?? '') : '';
    if (!/(CRS84|EPSG:+4326)$/i.test(name)) {
      throw new Error('Unsupported RRAD coordinate reference system for ' + config.utility_id + ': ' + name);
    }
  }

  const records = new Map<string, NormalizedOutage>();
  let latest: string | null = null;
  for (const feature of payload.features) {
    if (!isObj(feature) || !isObj(feature.properties)) {
      throw new Error('Malformed RRAD outage feature for ' + config.utility_id);
    }
    const p = feature.properties;
    const affected = count(p.affected_meters);
    if (affected === null) {
      throw new Error('Invalid RRAD affected_meters for ' + config.utility_id);
    }
    const sourceId =
      identifier(p.blob_id) ??
      identifier(feature.id) ??
      identifier(p.public_point_id) ??
      identifier(p.bucket_key) ??
      stableHash(JSON.stringify(feature.geometry ?? null));
    const updated = rradTimestamp(p.updated_at);
    if (updated && (!latest || updated > latest)) latest = updated;

    const previous = records.get(sourceId);
    if (previous) {
      const prevTime = previous.source_updated_at;
      if (!updated || (prevTime && updated < prevTime)) continue;
    }

    const geometry = parseGeometry(feature.geometry, config.bbox);
    if (affected > 0 && !geometry.location) {
      console.warn('[' + config.utility_id + '] RRAD outage has invalid or out-of-bounds geometry: ' + sourceId);
    }
    const substations = list(p.substation_list);
    const feeders = list(p.feeder_list);
    const area = [
      substations.length ? 'Substation: ' + substations.join(', ') : null,
      feeders.length ? 'Feeder: ' + feeders.join(', ') : null,
    ].filter(Boolean).join(' · ') || null;

    records.set(sourceId, {
      id: config.utility_id + ':' + sourceId,
      source_outage_id: sourceId,
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      source_platform: 'rrad-ogc',
      country: config.country,
      region: config.region,
      municipality: null,
      area,
      outage_type: 'unknown',
      customers_affected: affected,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: rradTimestamp(p.oldest_status_change_time),
      etr: null,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location: geometry.location,
      polygon: geometry.polygon,
      metadata: {
        substation_list: substations,
        feeder_list: feeders,
        bucket_key: identifier(p.bucket_key),
        bucket_type: cleanText(p.bucket_type),
        newest_status_change_time: rradTimestamp(p.newest_status_change_time),
        ...(geometry.multiPolygon ? { multipolygon: geometry.multiPolygon } : {}),
        ...(payload.stale === true
          ? { source_stale: true, stale_reason: cleanText(payload.stale_reason) }
          : {}),
      },
    });
  }

  const outages = [...records.values()].filter((o) => (o.customers_affected ?? 0) > 0);
  return {
    source_updated_at: latest ?? rradTimestamp(payload.timeStamp),
    customers_served: null,
    customers_affected_reported: outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0),
    outages_reported: outages.length,
    outages,
  };
}

export class RradOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: RradOutageAdapterConfig;

  constructor(config: RradOutageAdapterConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'rrad-ogc',
      bbox: config.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const initial = new URL(this.cfg.endpointUrl);
    const visited = new Set<string>();
    const features: unknown[] = [];
    let first: Obj | null = null;
    let stale = false;
    let staleReason: unknown = null;
    let next: string | null = initial.toString();

    while (next) {
      const url = new URL(next);
      if (url.origin !== initial.origin || url.pathname !== initial.pathname) {
        throw new Error('Unexpected RRAD pagination URL for ' + this.cfg.utility_id);
      }
      if (visited.has(url.toString()) || visited.size >= 20) {
        throw new Error('RRAD pagination limit exceeded for ' + this.cfg.utility_id);
      }
      visited.add(url.toString());
      const page: unknown = await fetchJson(url.toString(), {
        timeoutMs: this.cfg.timeoutMs ?? 15_000,
        headers: { Accept: 'application/geo+json, application/json' },
      });
      if (!isObj(page) || page.type !== 'FeatureCollection' || !Array.isArray(page.features)) {
        throw new Error('Unexpected RRAD GeoJSON payload for ' + this.cfg.utility_id);
      }
      if (!first) first = page;
      else if (page.crs != null) {
        // Validate each page's declared coordinate system as well.
        parseRradOutages({ type: 'FeatureCollection', features: [], crs: page.crs }, this.cfg, ingestedAt);
      }
      features.push(...page.features);
      if (page.stale === true) {
        stale = true;
        staleReason = page.stale_reason;
      }
      next = null;
      if (Array.isArray(page.links)) {
        const link = page.links.find((l) => isObj(l) && l.rel === 'next');
        if (isObj(link)) {
          if (typeof link.href !== 'string' || !link.href) {
            throw new Error('Invalid RRAD pagination link for ' + this.cfg.utility_id);
          }
          next = new URL(link.href, url).toString();
        }
      }
    }
    return parseRradOutages(
      { ...first, features, ...(stale ? { stale: true, stale_reason: staleReason } : {}) },
      this.cfg,
      ingestedAt
    );
  }
}
