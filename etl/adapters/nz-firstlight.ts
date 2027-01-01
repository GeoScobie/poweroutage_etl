/**
 * Firstlight Network (Gisborne, Wairoa and East Coast, New Zealand).
 *
 * Official outage table: https://firstlightnetwork.co.nz/tell-me-about/outages
 * The table is server-rendered HTML. The site refreshes #OutagePageTable by
 * reloading the same page; no separate JSON source was found.
 *
 * Date and Duration are Pacific/Auckland wall-clock times. Affected areas are
 * matched against GeoNames localities (CC BY 4.0); unmatched areas use the
 * Gisborne region centroid, and metadata records the precision.
 */

import { readFileSync } from 'node:fs';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { localDateTimeToIsoUtc, normalizeCause, stableHash } from '../utils/normalize.ts';
import { NZ_TIMEZONE, parseNzCustomerCount } from '../utils/nz.ts';

export const FIRSTLIGHT_URL = 'https://firstlightnetwork.co.nz/tell-me-about/outages';

/** Centroid of the Natural Earth Gisborne District polygon. */
const GISBORNE_REGION_CENTROID: GeoPoint = { lat: -38.2739, lng: 177.9398 };

/** [name, lat, lng, GeoNames admin1 mapping]; GeoNames CC BY 4.0. */
const lookup = JSON.parse(
  readFileSync(new URL('../data/nz-firstlight-geo.json', import.meta.url), 'utf8')
) as Record<string, Array<[string, number, number, string]>>;

const LOOKUP_KEYS = Object.keys(lookup).sort((a, b) => b.length - a.length);

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function safeCode(n: number): string {
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

function decode(html: string): string {
  const entities: Record<string, string> = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  };
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => safeCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => safeCode(parseInt(d, 10)))
    .replace(/&(nbsp|amp|lt|gt|quot|apos|ndash|mdash|lsquo|rsquo);/gi, (_m, n: string) => entities[n.toLowerCase()] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'ʻ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface LocalDate {
  y: number;
  m: number;
  d: number;
}

function parseDate(raw: string): LocalDate | null {
  let y = 0, m = 0, d = 0;
  const named = raw.match(/\b(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})\b/i);
  const dmy = raw.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  const iso = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (named) {
    d = Number(named[1]);
    m = MONTHS[named[2].slice(0, 3).toLowerCase()] ?? 0;
    y = Number(named[3]);
  } else if (dmy) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  }
  if (y < 2000 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return { y, m, d };
}

function addDays(date: LocalDate, days: number): LocalDate {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function localIso(date: LocalDate, minutes: number): string {
  return localDateTimeToIsoUtc(
    [date.y, pad(date.m), pad(date.d)].join('-') + ' ' + pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60) + ':00',
    NZ_TIMEZONE
  )!;
}

function parseClock(raw: string): number | null {
  const m = raw.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  }
  return h < 24 ? h * 60 + min : null;
}

interface Window {
  start: string;
  end: string | null;
  expires: string;
}

function parseWindow(date: LocalDate, duration: string): Window | null {
  const s = duration.trim();
  const parts = s.split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (parts.length === 2) {
    const a = parseClock(parts[0]);
    const b = parseClock(parts[1]);
    if (a !== null && b !== null) {
      const end = localIso(b <= a ? addDays(date, 1) : date, b);
      return { start: localIso(date, a), end, expires: end };
    }
  }
  const nextDay = localIso(addDays(date, 1), 0);
  if (!s || /^(ongoing|unknown|tbc|tba|-|–)$/i.test(s)) {
    return { start: localIso(date, 0), end: null, expires: nextDay };
  }
  const open = s.replace(/\s*(?:-|–|—)?\s*(?:ongoing|unknown|tbc|tba)\s*$/i, '').replace(/\s*(?:-|–|—)\s*$/, '');
  const a = parseClock(open);
  if (a !== null) return { start: localIso(date, a), end: null, expires: nextDay };
  return null;
}

export function geocodeFirstlight(
  area: string,
  district: string | null
): { location: GeoPoint; precision: 'locality' | 'locality_from_street' | 'region'; name: string | null } {
  const n = ' ' + norm(area) + ' ';
  let best: { key: string; index: number } | null = null;
  for (const key of LOOKUP_KEYS) {
    const index = n.indexOf(' ' + key + ' ');
    if (index < 0) continue;
    if (!best || index < best.index || (index === best.index && key.length > best.key.length)) {
      best = { key, index };
    }
  }
  if (best) {
    const options = lookup[best.key];
    const want = norm(district ?? '') === 'wairoa' ? 'Wairoa' : 'Gisborne';
    const hit = options.find((o) => o[3] === want) ?? options[0];
    const after = n.slice(best.index + best.key.length + 1).trim();
    const street = /^(rd|road|st|street|ave|avenue|drive|dr|lane|ln|hwy|highway|valley|settlement)\b/.test(after);
    return {
      location: { lat: hit[1], lng: hit[2] },
      precision: street ? 'locality_from_street' : 'locality',
      name: hit[0],
    };
  }
  return { location: { ...GISBORNE_REGION_CENTROID }, precision: 'region', name: null };
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(/(\w[\w-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g) ?? [];
  for (const part of m) {
    const kv = part.match(/^([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')$/);
    if (kv && kv[1].toLowerCase() === name) return decode(kv[2] ?? kv[3] ?? '');
  }
  return null;
}

export function parseFirstlight(html: string, ingestedAt: string): NormalizedOutage[] {
  const now = Date.parse(ingestedAt);
  const tables = html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? [];
  let found = false;
  const out = new Map<string, NormalizedOutage>();

  for (const table of tables) {
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
    const headerIndex = rows.findIndex((r) => /<th\b/i.test(r[1]));
    if (headerIndex < 0) continue;
    const headers = [...rows[headerIndex][1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => norm(decode(m[1])));
    const col = (name: string) => headers.indexOf(name);
    if (col('status') < 0 || col('date') < 0 || col('affected area') < 0) continue;
    found = true;

    for (const row of rows.slice(headerIndex + 1)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => decode(m[1]));
      if (!cells.length) continue;
      const get = (name: string): string => {
        const i = col(name);
        return i >= 0 ? (cells[i] ?? '') : '';
      };
      const tag = row[0].slice(0, row[0].indexOf('>') + 1);
      const status = get('status') || attr(tag, 'data-status') || '';
      const ref = get('ref');
      const area = get('affected area');
      const date = parseDate(get('date'));
      // The site renders an empty placeholder row dated 1970.
      if (!date || (!ref && !area)) continue;

      const kind = norm(status).replace(/\s/g, '');
      const planned = kind === 'planned';
      const unplanned = kind === 'unplanned';
      if (!planned && !unplanned) continue;

      const notice = get('notice');
      const noticeWithoutPartial = notice.replace(/\b(?:partially|partly|not(?: yet)?)\s+restored\b/gi, '');
      if (/\b(cancelled|canceled|completed|restored|resolved|closed)\b/i.test(noticeWithoutPartial)) continue;

      const duration = get('duration');
      const w = parseWindow(date, duration);
      if (!w) {
        console.warn('[nz-firstlight-network] skipping row ' + (ref || '(no ref)') + ': unrecognized duration "' + duration + '"');
        continue;
      }
      const startMs = Date.parse(w.start);
      const ongoing = unplanned && /\b(ongoing|in progress|active|delayed)\b/i.test(notice);
      if (Date.parse(w.expires) <= now) {
        if (!ongoing || now - startMs > 3 * 24 * 3600 * 1000) continue;
      }
      if (unplanned && startMs > now) continue;

      const district = attr(tag, 'data-region') || null;
      const geo = geocodeFirstlight(area, district);
      const customers = parseNzCustomerCount(get('customers'));
      const cause = get('reason') || null;
      const sourceId = ref || stableHash([status, get('date'), duration, area].join('|'));
      let key = sourceId;
      const prev = out.get(key);
      if (prev) {
        if (prev.start_time === w.start && prev.area === (area || null)) continue;
        key = sourceId + '-' + stableHash([w.start, duration, area].join('|'), 8);
        if (out.has(key)) continue;
      }
      const alt = get('alternative date');
      out.set(key, {
        id: 'nz-firstlight-network:' + key,
        source_outage_id: key,
        utility_id: 'nz-firstlight-network',
        utility_name: 'Firstlight Network',
        source_platform: 'firstlight-html',
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: geo.name ?? district,
        area: area || null,
        outage_type: planned ? 'planned' : 'unplanned',
        customers_affected: customers.count,
        customers_affected_masked: customers.masked,
        cause_category: normalizeCause(cause, planned ? 'planned' : 'unplanned'),
        cause_raw: cause,
        crew_status: 'unknown',
        crew_status_raw: ongoing ? 'ongoing' : null,
        start_time: w.start,
        etr: w.end,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: geo.location,
        polygon: null,
        geocode_source: geo.precision === 'region' ? 'naturalearth:gisborne-region' : 'geonames',
        metadata: {
          district,
          notice: notice || null,
          duration,
          alternative_date: alt && alt !== '-' ? alt : null,
          timezone: NZ_TIMEZONE,
          planned_start: planned ? w.start : null,
          planned_end: planned ? w.end : null,
          location_precision: geo.precision,
          approximate_location: true,
        },
      });
    }
  }
  if (!found) throw new Error('Firstlight Network page did not contain the outage table');
  return [...out.values()];
}

export class NzFirstlightAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-firstlight-network',
    utility_name: 'Firstlight Network',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'firstlight-html',
    bbox: [-39.4, 177.0, -37.5, 178.6],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const html = await fetchText(FIRSTLIGHT_URL, {
      timeoutMs: 15_000,
      retries: 1,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    if (!html) throw new Error('Firstlight Network returned an empty page');
    const outages = parseFirstlight(html, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
