/**
 * vypadokelektriny.sk — joint outage portal of the Slovak DSOs
 * Západoslovenská distribučná (ZSD, western Slovakia) and
 * Východoslovenská distribučná (VSD, eastern Slovakia).
 *
 * Operator check (EU-4): the page metadata lists ZSD and VSD as publishers, ZSD's
 * own website links it under "Online služby" (report a fault / check a planned
 * outage), and the privacy notice points to vsds.sk / zsdis.sk. GLOBESY s.r.o. is
 * the developer (meta author), not the data owner. No reuse prohibition found.
 * Stredoslovenská distribučná (SSD) is not part of this portal.
 *
 * Public JSON used by the map itself (no authentication):
 *   Current faults, one row per record and municipality:
 *     POST https://www.vypadokelektriny.sk/api/data/current-outages  body {}
 *       [{ recordNumber, city, start, end, type: 'failure', streets: [{ street,
 *          coordinates: [{ gps_x (longitude), gps_y (latitude), number }] }] }]
 *   Planned outages for one day:
 *     POST https://www.vypadokelektriny.sk/api/data/outages30days/date  body { data: 'YYYY-MM-DD' }
 *       [{ recordNumber, city, start, end, status ('PLANNED' | 'CANCELED' | null), streets }]
 *   /api/data/failures and /api/data/outages are the heatmap point layers
 *   (one point per address), so the record-level endpoints above are used instead.
 *
 * Rows are grouped into one outage per recordNumber. Location is the centroid of
 * the record's address points. Times carry +01:00/+02:00 (ZSD) or no offset (VSD,
 * Slovakia wall time Europe/Bratislava). No customer counts are published.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const BASE = 'https://www.vypadokelektriny.sk/api/data';
export const SK_CURRENT_URL = BASE + '/current-outages';
export const SK_PLANNED_DATE_URL = BASE + '/outages30days/date';
const TIMEZONE = 'Europe/Bratislava';
const PLANNED_DAYS = 14;
const BOUNDS = { minLat: 47.6, maxLat: 49.7, minLng: 16.7, maxLng: 22.7 };

interface SkCoord {
  gps_x?: string | number | null;
  gps_y?: string | number | null;
}
interface SkStreet {
  street?: string | null;
  coordinates?: SkCoord[] | null;
}
export interface SkRecordRow {
  recordNumber?: string | null;
  city?: string | null;
  start?: string | null;
  end?: string | null;
  type?: string | null;
  status?: string | null;
  streets?: SkStreet[] | null;
}

function parseTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return localDateTimeToIsoUtc(s, TIMEZONE);
}

function bratislavaDate(offsetDays: number, now = new Date()): string {
  const d = new Date(now.getTime() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function titleCase(s: string): string {
  // ZSD publishes municipality names in capitals ("SVODÍN"); VSD uses title case.
  if (s !== s.toUpperCase()) return s;
  return s
    .toLowerCase()
    .replace(/(^|[\s\-–])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

interface Group {
  record: string;
  cities: string[];
  streets: string[];
  pts: GeoPoint[];
  start: string | null;
  end: string | null;
  status: string | null;
  type: string | null;
}

function groupRows(rows: SkRecordRow[]): Group[] {
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const record = cleanText(r.recordNumber);
    if (!record) continue;
    let g = groups.get(record);
    if (!g) {
      g = { record, cities: [], streets: [], pts: [], start: null, end: null, status: null, type: null };
      groups.set(record, g);
    }
    const city = cleanText(r.city);
    if (city && !g.cities.includes(city)) g.cities.push(city);
    g.start = g.start ?? cleanText(r.start);
    g.end = g.end ?? cleanText(r.end);
    g.status = g.status ?? cleanText(r.status);
    g.type = g.type ?? cleanText(r.type);
    for (const st of r.streets ?? []) {
      const name = cleanText(st.street);
      if (name && !g.streets.includes(name)) g.streets.push(name);
      for (const c of st.coordinates ?? []) {
        const lng = Number(c.gps_x);
        const lat = Number(c.gps_y);
        if (
          Number.isFinite(lat) &&
          Number.isFinite(lng) &&
          lat >= BOUNDS.minLat &&
          lat <= BOUNDS.maxLat &&
          lng >= BOUNDS.minLng &&
          lng <= BOUNDS.maxLng
        ) {
          g.pts.push({ lat, lng });
        }
      }
    }
  }
  return [...groups.values()];
}

function centroid(pts: GeoPoint[]): GeoPoint | null {
  if (pts.length === 0) return null;
  const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const lng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

export function normalizeSlovakRecords(
  current: SkRecordRow[] | null,
  planned: SkRecordRow[],
  ingestedAt: string
): NormalizedOutage[] {
  if (!Array.isArray(current)) {
    throw new Error('vypadokelektriny.sk current-outages returned a non-array payload');
  }
  const out: NormalizedOutage[] = [];
  const seen = new Set<string>();

  const emit = (g: Group, isPlanned: boolean) => {
    if (isPlanned && /cancel/i.test(g.status ?? '')) return;
    const sourceId = (isPlanned ? 'planned-' : 'fault-') + g.record;
    if (seen.has(sourceId)) return;
    seen.add(sourceId);
    const cities = g.cities.map(titleCase);
    const start = parseTime(g.start);
    const end = parseTime(g.end);
    out.push({
      id: 'sk-vypadokelektriny:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'sk-vypadokelektriny',
      utility_name: 'ZSD + VSD (vypadokelektriny.sk)',
      source_platform: 'vypadokelektriny-sk-json',
      country: 'SK',
      region: 'SK-ALL',
      municipality: cities[0] ?? null,
      area: g.streets.length > 0 ? g.streets.slice(0, 8).join(', ') : cities.join(', ') || null,
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : 'unknown',
      cause_raw: isPlanned ? 'Plánovaná odstávka' : 'Porucha',
      crew_status: 'unknown',
      crew_status_raw: g.status,
      start_time: start,
      etr: end,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location: centroid(g.pts),
      polygon: null,
      metadata: {
        record_number: g.record,
        municipalities: cities,
        address_points: g.pts.length,
        record_type: g.type,
        planned_start: isPlanned ? start : null,
        planned_end: isPlanned ? end : null,
        location_precision: 'address_points_centroid',
      },
    });
  };

  for (const g of groupRows(current)) emit(g, false);
  for (const g of groupRows(planned)) emit(g, true);
  return out;
}

export class SkVypadokElektrinyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'sk-vypadokelektriny',
    utility_name: 'ZSD + VSD (vypadokelektriny.sk)',
    country: 'SK',
    region: 'SK-ALL',
    source_platform: 'vypadokelektriny-sk-json',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const post = (body: unknown) => ({
      method: 'POST' as const,
      body: JSON.stringify(body),
      timeoutMs: 10_000,
      retries: 1,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    });

    const days = Array.from({ length: PLANNED_DAYS + 1 }, (_, i) => bratislavaDate(i));
    const [current, ...plannedDays] = await Promise.all([
      fetchJson<SkRecordRow[]>(SK_CURRENT_URL, post({})),
      ...days.map((d) =>
        fetchJson<SkRecordRow[]>(SK_PLANNED_DATE_URL, post({ data: d })).catch(() => null)
      ),
    ]);
    const planned: SkRecordRow[] = [];
    for (const rows of plannedDays) if (Array.isArray(rows)) planned.push(...rows);

    const outages = normalizeSlovakRecords(current, planned, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
