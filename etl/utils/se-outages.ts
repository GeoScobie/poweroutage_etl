/** Shared parsing helpers for Swedish utility outage feeds. */
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageType,
} from '../types.ts';
import { polygonCentroid } from './geo.ts';
import { localDateTimeToIsoUtc, normalizeCause, toIsoUtc } from './normalize.ts';

export type Rec = Record<string, unknown>;

export function obj(v: unknown): Rec | null {
  if (typeof v === 'string' && /^\s*[{[]/.test(v)) {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null;
}

export function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const s = v
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return s || null;
}

export function count(v: unknown): number | null {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (typeof v === 'string' && !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function swedishTime(v: unknown): string | null {
  if (typeof v === 'number') return toIsoUtc(v);
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return toIsoUtc(s);
  const [, day, hm, sec = '00', frac = '', zone] = m;
  const ms = frac.slice(0, 3).padEnd(3, '0');
  if (zone) return toIsoUtc(day + 'T' + hm + ':' + sec + '.' + ms + zone.toUpperCase());
  return localDateTimeToIsoUtc(day + ' ' + hm + ':' + sec + '.' + ms, 'Europe/Stockholm');
}

export function past(t: string | null, now: string): boolean {
  return t !== null && Date.parse(t) <= Date.parse(now);
}

export interface Geometry {
  location: GeoPoint | null;
  polygon: GeoPolygon | null;
}

function point(c: unknown): GeoPoint | null {
  if (!Array.isArray(c) || c.length < 2) return null;
  if (c[0] === null || c[1] === null || c[0] === '' || c[1] === '') return null;
  const lng = Number(c[0]);
  const lat = Number(c[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 55 || lat > 69.5 || lng < 10 || lng > 24.5) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function polygon(c: unknown): GeoPolygon | null {
  if (!Array.isArray(c) || !c.length) return null;
  const rings: number[][][] = [];
  for (let i = 0; i < c.length; i++) {
    const ring = c[i];
    if (!Array.isArray(ring)) {
      if (i === 0) return null;
      continue;
    }
    const out: number[][] = [];
    let valid = true;
    for (const p of ring) {
      const pt = point(p);
      if (!pt) { valid = false; break; }
      out.push([pt.lng, pt.lat]);
    }
    if (!valid || out.length < 3) {
      if (i === 0) return null;
      continue;
    }
    const a = out[0], b = out[out.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) out.push([a[0], a[1]]);
    rings.push(out);
  }
  return rings.length ? { type: 'Polygon', coordinates: rings } : null;
}

export function swedishGeometry(raw: unknown, depth = 0): Geometry {
  const none: Geometry = { location: null, polygon: null };
  if (depth > 5 || raw == null) return none;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return none; }
  }
  if (Array.isArray(raw)) {
    const direct = raw.length >= 2 && typeof raw[0] === 'number' ? point(raw) : null;
    if (direct) return { location: direct, polygon: null };
    let best: Geometry = none;
    for (const item of raw) {
      const g = swedishGeometry(item, depth + 1);
      if (g.polygon && (!best.polygon || g.polygon.coordinates[0].length > best.polygon.coordinates[0].length)) best = g;
      else if (!best.location && g.location) best = g;
    }
    return best;
  }
  const g = obj(raw);
  if (!g) return none;
  if (g.type === 'Feature') return swedishGeometry(g.geometry, depth + 1);
  if (g.type === 'FeatureCollection') return swedishGeometry(g.features, depth + 1);
  if (g.type === 'GeometryCollection') return swedishGeometry(g.geometries, depth + 1);
  if (g.type === 'Point') return { location: point(g.coordinates), polygon: null };
  if (g.type === 'MultiPoint' && Array.isArray(g.coordinates)) {
    for (const c of g.coordinates) {
      const p = point(c);
      if (p) return { location: p, polygon: null };
    }
    return none;
  }
  if (g.type === 'Polygon') {
    const p = polygon(g.coordinates);
    return { location: polygonCentroid(p), polygon: p };
  }
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    let best: GeoPolygon | null = null;
    for (const c of g.coordinates) {
      const p = polygon(c);
      if (p && (!best || p.coordinates[0].length > best.coordinates[0].length)) best = p;
    }
    return { location: polygonCentroid(best), polygon: best };
  }
  if ((g.type === 'LineString' || g.type === 'MultiLineString') && Array.isArray(g.coordinates)) {
    let c: unknown = g.coordinates;
    if (g.type === 'MultiLineString') c = (c as unknown[])[0];
    if (Array.isArray(c)) {
      for (let i = 0; i < c.length; i++) {
        const p = point(c[i]);
        if (p) {
          const mid = point(c[Math.floor(c.length / 2)]);
          return { location: mid ?? p, polygon: null };
        }
      }
    }
  }
  if (g.geometry) return swedishGeometry(g.geometry, depth + 1);
  const lat = g.lat ?? g.latitude;
  const lng = g.lng ?? g.lon ?? g.longitude;
  if (lat != null && lng != null) return { location: point([lng, lat]), polygon: null };
  return none;
}

export function makeSwedishOutage(
  meta: AdapterMetadata,
  now: string,
  d: {
    id: string;
    type: OutageType;
    municipality: string | null;
    area: string | null;
    customers: number | null;
    cause: string | null;
    status: string | null;
    start: string | null;
    end: string | null;
    updated?: string | null;
    geometry: Geometry;
    fallback?: GeoPoint | null;
    metadata?: Rec;
  }
): NormalizedOutage {
  const location = d.geometry.location ?? (d.fallback ? { ...d.fallback } : null);
  return {
    id: meta.utility_id + ':' + d.id,
    source_outage_id: d.id,
    utility_id: meta.utility_id,
    utility_name: meta.utility_name,
    source_platform: meta.source_platform,
    country: meta.country,
    region: meta.region,
    municipality: d.municipality,
    area: d.area,
    outage_type: d.type,
    customers_affected: d.customers,
    customers_affected_masked: false,
    cause_category: normalizeCause(d.cause, d.type),
    cause_raw: d.cause,
    crew_status: 'unknown',
    crew_status_raw: d.status,
    start_time: d.start,
    etr: d.end,
    source_updated_at: d.updated ?? now,
    ingested_at: now,
    location,
    polygon: d.geometry.polygon,
    metadata: {
      ...d.metadata,
      planned_start: d.type === 'planned' ? d.start : null,
      planned_end: d.type === 'planned' ? d.end : null,
      location_precision: d.geometry.polygon
        ? 'source_polygon'
        : d.geometry.location
          ? 'source_point'
          : location
            ? 'municipality_fallback'
            : null,
    },
  };
}

export function swedishResult(outages: NormalizedOutage[], updated: string): AdapterExtractResult {
  return {
    outages,
    source_updated_at: updated,
    customers_served: null,
    customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
    outages_reported: outages.length,
  };
}

export const SWEDISH_FETCH = {
  timeoutMs: 15_000,
  retries: 1,
  headers: { Accept: 'application/json, */*' },
};
