/**
 * Kootenai Electric Cooperative — official public GeoJSON outage map.
 * https://www.kec.com/outages-safety/outage-map/
 * Northern Idaho uses America/Los_Angeles.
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
import { cleanText, localDateTimeToIsoUtc, normalizeCrewStatus } from '../utils/normalize.ts';

export const KOOTENAI_POINTS_URL = 'https://www.kootenaielectriccoop.com/kml/KECoutagesPoint.json';
export const KOOTENAI_AREAS_URL = 'https://www.kootenaielectriccoop.com/kml/KECoutages.json';

// HIFLD Electric Retail Service Territories, EIA 10454 (returnExtentOnly, WGS84)
const BBOX: [number, number, number, number] = [47.287237, -117.042365, 47.982285, -116.310675];
const TZ = 'America/Los_Angeles';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Parse yearless timestamps such as "8:00AM Tue Dec 29", using the weekday to infer the year. */
export function parseKootenaiTime(value: unknown, referenceMs: number): string | null {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)\s+([A-Za-z]{3})\s+([A-Za-z]{3})\s+(\d{1,2})$/i);
  if (!m) return null;
  const hour12 = Number(m[1]);
  const minute = Number(m[2]);
  const day = DAYS.indexOf(m[4].toLowerCase());
  const month = MONTHS.indexOf(m[5].toLowerCase());
  const date = Number(m[6]);
  if (hour12 < 1 || hour12 > 12 || minute > 59 || day < 0 || month < 0) return null;
  const hour = (hour12 % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  const year = new Date(referenceMs).getUTCFullYear();
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const y of [year - 1, year, year + 1]) {
    const d = new Date(Date.UTC(y, month, date));
    if (d.getUTCMonth() !== month || d.getUTCDate() !== date || d.getUTCDay() !== day) continue;
    const pad = (n: number) => String(n).padStart(2, '0');
    const iso = localDateTimeToIsoUtc(
      [y, pad(month + 1), pad(date)].join('-') + ' ' + pad(hour) + ':' + pad(minute) + ':00',
      TZ
    );
    if (!iso) continue;
    const distance = Math.abs(Date.parse(iso) - referenceMs);
    if (distance < bestDistance) {
      best = iso;
      bestDistance = distance;
    }
  }
  return best;
}

interface Feature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

function features(data: unknown, name: string): Feature[] {
  const d = data as { type?: string; features?: unknown } | null;
  if (!d || d.type !== 'FeatureCollection' || !Array.isArray(d.features)) {
    throw new Error('Kootenai Electric ' + name + ' response is not a GeoJSON FeatureCollection');
  }
  return d.features.filter((f): f is Feature => !!f && typeof f === 'object');
}

function inside(p: unknown): p is number[] {
  return (
    Array.isArray(p) &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    p[1] >= BBOX[0] &&
    p[1] <= BBOX[2] &&
    p[0] >= BBOX[1] &&
    p[0] <= BBOX[3]
  );
}

function toPolygon(f: Feature): GeoPolygon | null {
  const g = f.geometry;
  if (!g) return null;
  const candidates =
    g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' && Array.isArray(g.coordinates) ? g.coordinates : [];
  for (const c of candidates) {
    if (!Array.isArray(c) || c.length === 0) continue;
    const rings: number[][][] = [];
    let valid = true;
    for (const ring of c) {
      if (!Array.isArray(ring) || ring.length < 3 || !ring.every(inside)) {
        valid = false;
        break;
      }
      const copy = ring.map((p: number[]) => [p[0], p[1]]);
      const first = copy[0];
      const last = copy[copy.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) copy.push([...first]);
      rings.push(copy);
    }
    if (valid) return { type: 'Polygon', coordinates: rings };
  }
  return null;
}

function idOf(f: Feature): string | null {
  const p = f.properties ?? {};
  const v = p.BI_OUTG ?? p.gs_outg;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  return String(v).trim() || null;
}

function countOf(p: Record<string, unknown>): number | null {
  const v = p.MEMBERSOUT ?? p.MembersOUT ?? p.MembersOut;
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export class KootenaiElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-id-kootenai',
    utility_name: 'Kootenai Electric Cooperative',
    country: 'US',
    region: 'US-ID',
    source_platform: 'custom',
    bbox: BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const now = Date.now();
    const [points, areas] = await Promise.all([
      fetchJson<unknown>(KOOTENAI_POINTS_URL + '?unique=' + now, { timeoutMs: 15000 }),
      // The point feed is authoritative; polygons are optional enrichment.
      fetchJson<unknown>(KOOTENAI_AREAS_URL + '?unique=' + now, { timeoutMs: 15000, retries: 1 }).catch(() => null),
    ]);
    return this.parse(points, areas, now);
  }

  parse(pointsData: unknown, areasData: unknown, now = Date.now()): AdapterExtractResult {
    const ingestedAt = new Date(now).toISOString();
    const points = features(pointsData, 'points');
    let areas: Feature[] = [];
    if (areasData != null) {
      try {
        areas = features(areasData, 'areas');
      } catch {
        areas = [];
      }
    }

    const polygons = new Map<string, GeoPolygon>();
    for (const f of areas) {
      const id = idOf(f);
      const polygon = toPolygon(f);
      if (id && polygon && !polygons.has(id)) polygons.set(id, polygon);
    }

    const dedup = new Map<string, NormalizedOutage>();
    const seen = new Set<string>();
    let updated: string | null = null;

    for (const f of [...points, ...areas]) {
      const p = f.properties ?? {};
      const ts = parseKootenaiTime(p._timestamp, now);
      if (ts && (!updated || ts > updated)) updated = ts;

      // The point feed contains a null-geometry RECORD_COUNT placeholder.
      if (!f.geometry) continue;
      const id = idOf(f);
      if (!id) throw new Error('Kootenai Electric returned an outage without an identifier');
      if (seen.has(id)) continue;

      const polygon = polygons.get(id) ?? null;
      let location: GeoPoint | null = null;
      if (f.geometry.type === 'Point' && inside(f.geometry.coordinates)) {
        location = { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
      } else if (polygon) {
        location = polygonCentroid(polygon);
      }
      if (!location || !inside([location.lng, location.lat])) continue;
      seen.add(id);

      const start = parseKootenaiTime(p.BI_OFF_DT_TM, ts ? Date.parse(ts) : now);
      const etr = parseKootenaiTime(p.BI_ETR_DT_TM, start ? Date.parse(start) : now);
      const planned = p.OI_STATUS_CD === 'N';
      const customers = countOf(p);

      // Future planned work is displayed on the map but has not interrupted service.
      if (start && Date.parse(start) > now) continue;
      if (customers === 0) continue;

      const crew = cleanText(p.BI_CREW_ASSIGNED);
      dedup.set(id, {
        id: this.meta.utility_id + ':' + id,
        source_outage_id: id,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: null,
        outage_type: planned ? 'planned' : 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: planned ? 'planned_maintenance' : 'unknown',
        cause_raw: planned ? 'Planned outage' : null,
        crew_status: normalizeCrewStatus(crew),
        crew_status_raw: crew,
        start_time: start,
        etr,
        source_updated_at: ts,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    const known = outages.every((o) => o.customers_affected !== null);
    return {
      source_updated_at: updated ?? ingestedAt,
      customers_served: null,
      customers_affected_reported: known
        ? outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0)
        : null,
      outages_reported: outages.length,
      outages,
    };
  }
}
