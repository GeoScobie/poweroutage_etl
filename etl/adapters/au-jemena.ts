/**
 * Jemena (north-west Melbourne, Victoria) planned electricity outages.
 *
 * Official Jemena planned-outages table, the JSON behind
 * https://www.jemena.com.au/outages/electricity-outages/planned-outages/ :
 *   GET https://www.jemena.com.au/api/ElectricityOutage/electricity-outage
 *   { "Outages": [{ Suburb, Street, Date: "13-Jan", Day, Time: "0830-1530", Status }],
 *     "LastUpdatedTime": "2026-12-30T08:50:23.5030000+11:00" }
 * This host is reachable from outside Australia.
 *
 * Jemena's live outage map feed (https://poweroutages.jemena.com.au/data/all-outages.json)
 * is NOT used: its CloudFront distribution answers HTTP 403 "configured to block access
 * from your country" outside Australia. It needs an Australian egress, and its schema
 * has not been verified from the direct feed, so live faults are not covered here.
 *
 * One row per suburb + street. Rows are grouped into one planned outage per
 * (suburb, date, time window, status). The table has no coordinates, ids or customer
 * counts: the point is the suburb centroid from a precomputed GeoNames VIC lookup
 * (etl/data/au-jemena-geo.json); rows whose suburb is not in the lookup are dropped.
 * Dates carry no year; the year is inferred from LastUpdatedTime (nearest occurrence).
 * Times are Melbourne wall clock (Australia/Melbourne); a window ending before it
 * starts (e.g. 2300-0400) ends the next day.
 */

import { readFileSync } from 'node:fs';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, stableHash } from '../utils/normalize.ts';

export const JEMENA_PLANNED_URL = 'https://www.jemena.com.au/api/ElectricityOutage/electricity-outage';
const TIMEZONE = 'Australia/Melbourne';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

interface GeoLookup {
  suburbs: Record<string, [number, number, string]>;
}

export interface JemenaPlannedRow {
  Suburb?: string | null;
  Street?: string | null;
  Date?: string | null;
  Day?: string | null;
  Time?: string | null;
  Status?: string | null;
}

export interface JemenaPlannedPayload {
  Outages?: JemenaPlannedRow[] | null;
  outages?: JemenaPlannedRow[] | null;
  LastUpdatedTime?: string | null;
}

const lookup = JSON.parse(
  readFileSync(new URL('../data/au-jemena-geo.json', import.meta.url), 'utf8')
) as GeoLookup;

export function suburbKey(value: string | null | undefined): string {
  return (value ?? '').toUpperCase().split(/\s+/).filter(Boolean).join(' ');
}

export function placeSuburb(suburb: string | null | undefined): { point: GeoPoint; name: string } | null {
  const hit = lookup.suburbs[suburbKey(suburb)];
  return hit ? { point: { lat: hit[0], lng: hit[1] }, name: hit[2] } : null;
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

/** Reference calendar date (Melbourne) from LastUpdatedTime, falling back to now. */
export function referenceDate(lastUpdated: string | null | undefined, now = new Date()): { y: number; m: number; d: number } {
  const parsed = lastUpdated ? new Date(lastUpdated) : null;
  const ref = parsed && !Number.isNaN(parsed.getTime()) ? parsed : now;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(ref)
      .map((p) => [p.type, p.value])
  );
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day) };
}

/** "13-Jan" -> "2027-01-13", choosing the year closest to the reference date. */
export function resolveDate(date: string | null | undefined, ref: { y: number; m: number; d: number }): string | null {
  const m = (date ?? '').trim().match(/^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*\.?$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = MONTHS[m[2].toLowerCase()];
  if (!month || day < 1 || day > 31) return null;
  const refUtc = Date.UTC(ref.y, ref.m - 1, ref.d);
  let best: { year: number; diff: number } | null = null;
  for (const year of [ref.y - 1, ref.y, ref.y + 1]) {
    const cand = new Date(Date.UTC(year, month - 1, day));
    if (cand.getUTCMonth() !== month - 1) continue; // e.g. 29-Feb in a non-leap year
    const diff = Math.abs(cand.getTime() - refUtc);
    if (!best || diff < best.diff) best = { year, diff };
  }
  if (!best) return null;
  return `${best.year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** "0830-1530" -> { start: "08:30", end: "15:30", overnight: false } */
export function parseWindow(time: string | null | undefined): { start: string; end: string; overnight: boolean } | null {
  const m = (time ?? '').replace(/\s+/g, '').match(/^(\d{2})(\d{2})-(\d{2})(\d{2})$/);
  if (!m) return null;
  const [sh, sm, eh, em] = m.slice(1).map(Number);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) return null;
  return {
    start: `${m[1]}:${m[2]}`,
    end: `${m[3]}:${m[4]}`,
    overnight: eh * 60 + em <= sh * 60 + sm,
  };
}

function nextDay(isoDate: string): string {
  const d = new Date(isoDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function sourceUpdatedIso(value: string | null | undefined): string | null {
  if (!value) return null;
  // Trim .NET 7-digit fractions to milliseconds.
  const ms = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function normalizeJemenaPlanned(
  payload: JemenaPlannedPayload,
  utility: Pick<AdapterMetadata, 'utility_id' | 'utility_name' | 'country' | 'region' | 'source_platform'>,
  ingestedAt: string
): { outages: NormalizedOutage[]; droppedUnplaced: number; droppedInvalid: number } {
  const rows = payload.Outages ?? payload.outages;
  if (!Array.isArray(rows)) throw new Error('Jemena planned table has no Outages list');
  const ref = referenceDate(payload.LastUpdatedTime, new Date(ingestedAt));
  const updated = sourceUpdatedIso(payload.LastUpdatedTime);

  const groups = new Map<string, { suburb: string; date: string; time: string; status: string; streets: string[] }>();
  let droppedUnplaced = 0;
  let droppedInvalid = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const suburb = cleanText(row.Suburb);
    const date = resolveDate(row.Date, ref);
    const window = parseWindow(row.Time);
    if (!suburb || !date || !window) {
      droppedInvalid += 1;
      continue;
    }
    if (!placeSuburb(suburb)) {
      droppedUnplaced += 1;
      continue;
    }
    const status = cleanText(row.Status) ?? 'Scheduled';
    const key = [suburbKey(suburb), date, (row.Time ?? '').replace(/\s+/g, ''), status.toLowerCase()].join('|');
    const g = groups.get(key) ?? { suburb, date, time: (row.Time ?? '').replace(/\s+/g, ''), status, streets: [] };
    const street = cleanText(row.Street);
    if (street && !g.streets.includes(street)) g.streets.push(street);
    groups.set(key, g);
  }

  const outages: NormalizedOutage[] = [];
  for (const [key, g] of groups) {
    const placed = placeSuburb(g.suburb)!;
    const window = parseWindow(g.time)!;
    const startIso = localDateTimeToIsoUtc(`${g.date} ${window.start}`, TIMEZONE);
    const endIso = localDateTimeToIsoUtc(`${window.overnight ? nextDay(g.date) : g.date} ${window.end}`, TIMEZONE);
    const cancelled = /cancel/i.test(g.status);
    const streets = g.streets.map(titleCase).sort();
    const sourceId = stableHash(key);
    outages.push({
      id: `${utility.utility_id}:${sourceId}`,
      source_outage_id: sourceId,
      utility_id: utility.utility_id,
      utility_name: utility.utility_name,
      source_platform: utility.source_platform,
      country: utility.country,
      region: utility.region,
      municipality: titleCase(g.suburb),
      area: streets.length ? streets.join(', ') : null,
      outage_type: 'planned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: 'planned_maintenance',
      cause_raw: 'Planned outage (Jemena planned-outages table)',
      crew_status: 'unknown',
      crew_status_raw: cancelled ? 'Cancelled' : g.status,
      start_time: startIso,
      etr: endIso,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location: placed.point,
      polygon: null,
      metadata: {
        planned_start: startIso,
        planned_end: endIso,
        planned_status: g.status,
        location_precision: 'suburb_centroid',
        streets,
        source_date: g.date,
        source_time: g.time,
        coverage_note: 'planned only; live faults are on the geo-restricted Jemena map feed',
      },
    });
  }
  outages.sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.id.localeCompare(b.id));
  return { outages, droppedUnplaced, droppedInvalid };
}

export class AuJemenaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'au-jemena',
    utility_name: 'Jemena (north-west Melbourne, planned outages)',
    country: 'AU',
    region: 'AU-VIC',
    source_platform: 'jemena-planned-table-json',
    bbox: [-37.95, 144.4, -37.3, 145.1],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const payload = await fetchJson<JemenaPlannedPayload>(JEMENA_PLANNED_URL, {
      timeoutMs: 20_000,
      retries: 2,
      headers: {
        Accept: 'application/json',
        Referer: 'https://www.jemena.com.au/outages/electricity-outages/planned-outages/',
      },
    });
    if (!payload || typeof payload !== 'object') throw new Error('Jemena planned table returned no data');
    const { outages, droppedUnplaced, droppedInvalid } = normalizeJemenaPlanned(payload, this.meta, ingestedAt);
    if (droppedUnplaced || droppedInvalid) {
      console.warn(`[au-jemena] dropped ${droppedUnplaced} rows with unknown suburb, ${droppedInvalid} invalid rows`);
    }
    return {
      outages,
      source_updated_at: sourceUpdatedIso(payload.LastUpdatedTime),
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
