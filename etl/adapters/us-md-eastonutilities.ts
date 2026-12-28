/**
 * Easton Utilities Commission — Easton, Maryland (EIA-861 5625)
 *
 * Official map: https://eastonutilities.com/outage-map/
 * embeds https://apps.eastonutilities.com/omspublicmap
 *
 * GET /omspublicmap/api/outages returns active customer-level records:
 *   { id, latitude, longitude, dateReceived, serviceName }
 * The unparameterized endpoint is the active view; startDate/endDate select
 * historical outages and must not be used for live polling.
 *
 * The public viewer groups customers by neighborhood. There is no incident ID,
 * cause, or restoration estimate in the fields used by that viewer.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, toIsoUtc } from '../utils/normalize.ts';

const BASE_URL = 'https://apps.eastonutilities.com/omspublicmap';
export const EASTON_OUTAGES_URL = `${BASE_URL}/api/outages`;
export const EASTON_NEIGHBORHOODS_URL = `${BASE_URL}/api/neighborhoods`;
const TIMEZONE = 'America/New_York';
const NEIGHBORHOOD_TTL_MS = 24 * 60 * 60 * 1000;

// HIFLD Electric Retail Service Territories, EIA 5625 (returnExtentOnly, WGS84):
// [38.710493, -76.108155, 38.82012, -76.0312].
// Expanded to the union with Easton's own public neighborhood layer, which
// extends into surrounding Talbot, Caroline, and Queen Anne's County areas.
export const EASTON_BBOX: [number, number, number, number] = [38.684328, -76.197688, 38.944985, -75.922553];

interface EastonRecord {
  id?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  dateReceived?: unknown;
  serviceName?: unknown;
}

interface Customer {
  id: string;
  lat: number;
  lng: number;
  start: string | null;
}

interface Neighborhood {
  name: string;
  polygons: number[][][][];
  bounds: [number, number, number, number];
  area: number;
}

const ELECTRIC_RE = /electric|electricity|\bpower\b/i;
const NON_ELECTRIC_RE =
  /water|sewer|sanitary|\bgas\b|naturalgas|internet|fib(?:er|re)|broadband|cable|\btv\b|television|phone|voip|telecom|communication|\bvideo\b|stormwater/i;
const NON_ELECTRIC_CODES = new Set(['w', 'wa', 'wat', 'ww', 's', 'sw', 'g', 'ng', 'tv']);

function isElectric(service: unknown): boolean {
  const s = cleanText(service);
  if (!s) return true;
  if (ELECTRIC_RE.test(s)) return true;
  if (NON_ELECTRIC_RE.test(s) || NON_ELECTRIC_CODES.has(s.toLowerCase())) return false;
  return true;
}

function coordinate(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function inside(lat: number, lng: number): boolean {
  const [s, w, n, e] = EASTON_BBOX;
  return lat >= s && lat <= n && lng >= w && lng <= e;
}

function parseTime(value: unknown): string | null {
  if (typeof value === 'string') return localDateTimeToIsoUtc(value, TIMEZONE);
  if (typeof value === 'number') return toIsoUtc(value);
  return null;
}

function electricRecords(raw: unknown): EastonRecord[] {
  if (!Array.isArray(raw)) {
    throw new Error('Easton Utilities outage response was not an array');
  }
  const unknownServices = new Set<string>();
  const records: EastonRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Easton Utilities outage response contained an invalid record');
    }
    const record = item as EastonRecord;
    if (!isElectric(record.serviceName)) continue;
    const service = cleanText(record.serviceName);
    if (service && !ELECTRIC_RE.test(service) && !/^e(?:l|lec)?$/i.test(service)) {
      unknownServices.add(service);
    }
    records.push(record);
  }
  if (unknownServices.size > 0) {
    console.warn(
      `[us-md-eastonutilities] Unrecognized serviceName value(s), retained: ${Array.from(unknownServices).join(', ')}`,
    );
  }
  return records;
}

function validPolygon(p: unknown): p is number[][][] {
  return (
    Array.isArray(p) &&
    p.length > 0 &&
    p.every(
      (ring) =>
        Array.isArray(ring) &&
        ring.length >= 3 &&
        ring.every(
          (pt) =>
            Array.isArray(pt) &&
            typeof pt[0] === 'number' &&
            typeof pt[1] === 'number' &&
            Number.isFinite(pt[0]) &&
            Number.isFinite(pt[1]),
        ),
    )
  );
}

function parseNeighborhoods(raw: unknown): Neighborhood[] {
  if (!raw || typeof raw !== 'object') return [];
  const collection = raw as { type?: unknown; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) return [];

  const result: Neighborhood[] = [];
  for (const feature of collection.features) {
    if (!feature || typeof feature !== 'object') continue;
    const name = cleanText(feature.properties?.Neighborhood);
    const geometry = feature.geometry;
    if (!name || !geometry) continue;
    const candidates: unknown[] =
      geometry.type === 'Polygon'
        ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)
          ? geometry.coordinates
          : [];
    for (const polygon of candidates) {
      if (!validPolygon(polygon)) continue;
      let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
      for (const [x, y] of polygon[0]) {
        s = Math.min(s, y);
        n = Math.max(n, y);
        w = Math.min(w, x);
        e = Math.max(e, x);
      }
      result.push({
        name,
        polygons: [polygon],
        bounds: [s, w, n, e],
        area: (n - s) * (e - w),
      });
    }
  }
  // Prefer the most specific neighborhood when polygons overlap.
  return result.sort((a, b) => a.area - b.area);
}

function inRing(lng: number, lat: number, ring: number[][]): boolean {
  let insideRing = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      insideRing = !insideRing;
    }
  }
  return insideRing;
}

function findNeighborhood(c: Customer, neighborhoods: Neighborhood[]): string | null {
  for (const n of neighborhoods) {
    const [s, w, north, e] = n.bounds;
    if (c.lat < s || c.lat > north || c.lng < w || c.lng > e) continue;
    const [outer, ...holes] = n.polygons[0];
    if (inRing(c.lng, c.lat, outer) && !holes.some((h) => inRing(c.lng, c.lat, h))) {
      return n.name;
    }
  }
  // Match the public viewer, which assigns unmatched points to the nearest area.
  let nearest: string | null = null;
  let best = Infinity;
  for (const n of neighborhoods) {
    const [s, w, north, e] = n.bounds;
    const dy = c.lat - (s + north) / 2;
    const dx = c.lng - (w + e) / 2;
    const d = dx * dx + dy * dy;
    if (d < best) {
      best = d;
      nearest = n.name;
    }
  }
  return nearest;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function parseCustomers(records: EastonRecord[]): Customer[] {
  const customers = new Map<string, Customer>();
  for (const r of records) {
    if (
      (typeof r.id !== 'string' && typeof r.id !== 'number') ||
      String(r.id).trim() === ''
    ) {
      throw new Error('Easton Utilities outage record is missing its id');
    }
    const id = String(r.id);
    if (customers.has(id)) continue;
    const lat = coordinate(r.latitude);
    const lng = coordinate(r.longitude);
    if (lat === null || lng === null || !inside(lat, lng)) {
      console.warn('[us-md-eastonutilities] Skipping an electric outage record with missing or out-of-bounds coordinates');
      continue;
    }
    customers.set(id, { id, lat, lng, start: parseTime(r.dateReceived) });
  }
  return Array.from(customers.values());
}

export function parseEastonOutages(
  raw: unknown,
  neighborhoodData: unknown = null,
  ingestedAt = new Date().toISOString(),
): AdapterExtractResult {
  const records = electricRecords(raw);
  const customers = parseCustomers(records);
  if (records.length > 0 && customers.length === 0) {
    throw new Error('Easton Utilities returned electric outages but none had valid coordinates');
  }
  const neighborhoods = parseNeighborhoods(neighborhoodData);
  const groups = new Map<string, { area: string | null; customers: Customer[] }>();

  for (const c of customers) {
    const area = findNeighborhood(c, neighborhoods);
    // If the optional neighborhood layer is unavailable, aggregate into small
    // grid cells rather than publishing individual customer identifiers.
    const key = area
      ? `neighborhood-${slug(area)}`
      : `grid-${Math.floor(c.lat / 0.01)}-${Math.floor(c.lng / 0.01)}`;
    const group = groups.get(key);
    if (group) group.customers.push(c);
    else groups.set(key, { area, customers: [c] });
  }

  const outages: NormalizedOutage[] = [];
  for (const [key, group] of groups) {
    const cs = group.customers;
    const avgLat = cs.reduce((sum, c) => sum + c.lat, 0) / cs.length;
    const avgLng = cs.reduce((sum, c) => sum + c.lng, 0) / cs.length;
    // Use the reported point nearest the mean so the location stays within the group.
    let representative = cs[0];
    let best = Infinity;
    for (const c of cs) {
      const d = (c.lat - avgLat) ** 2 + (c.lng - avgLng) ** 2;
      if (d < best) {
        best = d;
        representative = c;
      }
    }
    const location: GeoPoint = {
      lat: Number(representative.lat.toFixed(6)),
      lng: Number(representative.lng.toFixed(6)),
    };
    const starts = cs
      .map((c) => c.start)
      .filter((t): t is string => t !== null)
      .sort();

    outages.push({
      id: `us-md-eastonutilities:${key}`,
      source_outage_id: key,
      utility_id: 'us-md-eastonutilities',
      utility_name: 'Easton Utilities',
      country: 'US',
      region: 'US-MD',
      source_platform: 'easton-oms-public',
      municipality: 'Easton',
      area: group.area,
      outage_type: 'unknown',
      customers_affected: cs.length,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: starts[0] ?? null,
      etr: null,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon: null,
    });
  }

  return {
    outages,
    customers_served: null,
    customers_affected_reported: customers.length,
    outages_reported: outages.length,
    source_updated_at: ingestedAt,
  };
}

export class EastonUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-md-eastonutilities',
    utility_name: 'Easton Utilities',
    country: 'US',
    region: 'US-MD',
    source_platform: 'easton-oms-public',
    bbox: EASTON_BBOX,
  };

  private neighborhoodCache: { data: unknown; fetchedAt: number } | null = null;

  private async getNeighborhoods(): Promise<unknown> {
    const cached = this.neighborhoodCache;
    if (cached && Date.now() - cached.fetchedAt < NEIGHBORHOOD_TTL_MS) return cached.data;
    try {
      const data = await fetchJson<unknown>(EASTON_NEIGHBORHOODS_URL, {
        timeoutMs: 15_000,
        retries: 1,
      });
      if (parseNeighborhoods(data).length === 0) {
        throw new Error('Easton Utilities neighborhood response contained no usable polygons');
      }
      this.neighborhoodCache = { data, fetchedAt: Date.now() };
      return data;
    } catch (err) {
      console.warn(
        `[us-md-eastonutilities] Neighborhood lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return cached?.data ?? null;
    }
  }

  async fetch(): Promise<AdapterExtractResult> {
    const raw = await fetchJson<unknown>(EASTON_OUTAGES_URL, { timeoutMs: 15_000 });
    if (!Array.isArray(raw)) {
      throw new Error('Easton Utilities outage response was not an array');
    }
    const needsNeighborhoods = raw.some(
      (r) => r && typeof r === 'object' && isElectric((r as EastonRecord).serviceName),
    );
    const neighborhoods = needsNeighborhoods ? await this.getNeighborhoods() : null;
    return parseEastonOutages(raw, neighborhoods);
  }
}
