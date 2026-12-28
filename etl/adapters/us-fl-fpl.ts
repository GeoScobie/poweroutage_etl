/**
 * Florida Power & Light (FPL, incl. former Gulf Power northwest Florida) — fplmaps.com adapter
 *
 * Official public JSON powering https://www.fplmaps.com/ (no cookies/auth), gated by
 * Imperva: a bare "Mozilla/5.0" User-Agent gets a JS challenge stub, while a full
 * Chrome User-Agent + JSON Accept header returns HTTP 200 JSON.
 *
 *   1. Peninsula live pin tickets
 *      GET https://www.fplmaps.com/customer/outage/StormFeedRestoration.json
 *      { "outages": [ { ticketNum, lat, lng, customersAffected, Cause, dateReported,
 *                       etr, status, lastUpdated } ] }   (all values are strings)
 *   2. Peninsula county totals (35 counties)
 *      GET https://www.fplmaps.com/customer/outage/CountyOutages.json
 *      { "outages": [ { "County Name", "Customers Out", "Customers Served" } ] }
 *   3. Northwest / former Gulf Power county totals (8 counties)
 *      GET https://www.fplmaps.com/northwest/customer/outage/CountyOutages.json
 *
 * Deliberately NOT used (verified traps):
 *   - GreenTickets.json                                   -> recently restored tickets
 *   - /northwest/customer/outage/StormFeedRestoration.json -> stale since 12/10/2021
 *   - /northwest/customer/outage/GreenTickets.json         -> stale since 08/10/2019
 *   - /bin/stormoutageUtil.allstormoutages.js              -> returns define(null)
 *
 * Combining without double counting:
 *   - customers_served = sum of "Customers Served" over the 35 peninsula + 8 NW counties.
 *   - customers_affected_reported = sum of "Customers Out" over all 43 counties
 *     (authoritative; peninsula pin tickets can under-represent the county totals).
 *   - Outage records = peninsula pin tickets (deduped by ticketNum, WGS84 validated)
 *     + one county-level record per NW county with Customers Out > 0 (the NW ticket
 *     feed is stale, so county totals are the only live NW signal).
 *   - county_areas = official per-county totals for all 43 counties. The pipeline
 *     skips rolling up individual outages of utilities that publish county_areas,
 *     so NW county records are not counted twice in by_county.
 *
 * Timestamps are America/New_York wall clock, e.g. "12/26/2026 01:00 AM EST",
 * "12/25/26 11:00 PM" (etr may be "Not available").
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterCountyArea,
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
  normalizeCrewStatus,
} from '../utils/normalize.ts';

export interface FplOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

const FPL_BASE = 'https://www.fplmaps.com';
const PENINSULA_TICKETS_URL = `${FPL_BASE}/customer/outage/StormFeedRestoration.json`;
const PENINSULA_COUNTIES_URL = `${FPL_BASE}/customer/outage/CountyOutages.json`;
const NORTHWEST_COUNTIES_URL = `${FPL_BASE}/northwest/customer/outage/CountyOutages.json`;

const FPL_TZ = 'America/New_York';

/** Imperva gate: full Chrome UA + JSON Accept required. */
const FPL_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*',
};

/** Florida validation bounds [minLat, minLng, maxLat, maxLng] (incl. Keys & panhandle). */
const FLORIDA_BOUNDS: [number, number, number, number] = [24.3, -87.75, 31.1, -79.8];

/**
 * US Census 2024 Gazetteer county internal points, keyed by the feed's "County Name"
 * (lower-cased, hyphens -> spaces).
 */
const FL_COUNTY_CENTROIDS: Record<string, GeoPoint> = {
  nassau: { lat: 30.605963, lng: -81.765087 },
  charlotte: { lat: 26.906396, lng: -82.003657 },
  hardee: { lat: 27.492846, lng: -81.82158 },
  'st lucie': { lat: 27.379814, lng: -80.443536 },
  volusia: { lat: 29.057769, lng: -81.161792 },
  bradford: { lat: 29.952386, lng: -82.166698 },
  hendry: { lat: 26.539967, lng: -81.152114 },
  flagler: { lat: 29.474891, lng: -81.286253 },
  broward: { lat: 26.193535, lng: -80.476683 },
  manatee: { lat: 27.475556, lng: -82.393144 },
  orange: { lat: 28.514391, lng: -81.323284 },
  union: { lat: 30.05428, lng: -82.366918 },
  glades: { lat: 26.95481, lng: -81.19082 },
  osceola: { lat: 28.059027, lng: -81.139312 },
  baker: { lat: 30.324442, lng: -82.302284 },
  collier: { lat: 26.118786, lng: -81.400955 },
  seminole: { lat: 28.690065, lng: -81.131975 },
  clay: { lat: 29.986584, lng: -81.865036 },
  'palm beach': { lat: 26.649126, lng: -80.448354 },
  putnam: { lat: 29.593896, lng: -81.732039 },
  alachua: { lat: 29.67574, lng: -82.357221 },
  'miami dade': { lat: 25.616009, lng: -80.50375 },
  duval: { lat: 30.335245, lng: -81.648113 },
  monroe: { lat: 25.58612, lng: -81.022603 },
  martin: { lat: 27.083604, lng: -80.398201 },
  lee: { lat: 26.563273, lng: -81.984182 },
  highlands: { lat: 27.34108, lng: -81.342353 },
  columbia: { lat: 30.221651, lng: -82.623371 },
  sarasota: { lat: 27.225329, lng: -82.423714 },
  brevard: { lat: 28.298311, lng: -80.700333 },
  okeechobee: { lat: 27.385592, lng: -80.887388 },
  suwannee: { lat: 30.189244, lng: -82.992754 },
  'de soto': { lat: 27.190581, lng: -81.806253 },
  'indian river': { lat: 27.700528, lng: -80.574789 },
  'st johns': { lat: 29.890487, lng: -81.40004 },
  // Northwest (former Gulf Power)
  bay: { lat: 30.15914, lng: -85.534395 },
  escambia: { lat: 30.529998, lng: -87.320322 },
  holmes: { lat: 30.862007, lng: -85.815939 },
  jackson: { lat: 30.789249, lng: -85.208814 },
  okaloosa: { lat: 30.614325, lng: -86.59108 },
  'santa rosa': { lat: 30.675348, lng: -87.018919 },
  walton: { lat: 30.571247, lng: -86.162798 },
  washington: { lat: 30.602102, lng: -85.655805 },
};

interface FplTicket {
  ticketNum?: unknown;
  lat?: unknown;
  lng?: unknown;
  customersAffected?: unknown;
  Cause?: unknown;
  dateReported?: unknown;
  etr?: unknown;
  status?: unknown;
  lastUpdated?: unknown;
}

interface FplCountyRow {
  'County Name'?: unknown;
  'Customers Out'?: unknown;
  'Customers Served'?: unknown;
}

interface CountyTotal {
  rawName: string;
  displayName: string;
  key: string;
  out: number;
  served: number;
}

function parseCount(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  if (typeof v !== 'string') return 0;
  const n = Number(v.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

function countyKey(name: string): string {
  return name.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function countyDisplay(name: string): string {
  return countyKey(name)
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function countySlug(name: string): string {
  return countyKey(name).replace(/[^a-z0-9]+/g, '-');
}

function parseJsonBody(body: string | null, label: string): Record<string, unknown> {
  if (body === null) throw new Error(`FPL ${label} returned no body`);
  const trimmed = body.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    throw new Error(`FPL ${label} returned non-JSON (possible Imperva challenge)`);
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== 'object') throw new Error(`FPL ${label} returned unexpected JSON`);
  return parsed as Record<string, unknown>;
}

function rowsOf<T>(obj: Record<string, unknown>): T[] {
  const arr = obj.outages;
  return Array.isArray(arr) ? (arr.filter((x) => x && typeof x === 'object') as T[]) : [];
}

function parseCountyRows(obj: Record<string, unknown>): CountyTotal[] {
  const out: CountyTotal[] = [];
  const seen = new Set<string>();
  for (const row of rowsOf<FplCountyRow>(obj)) {
    const rawName = cleanText(row['County Name']);
    if (!rawName) continue;
    const key = countyKey(rawName);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      rawName,
      displayName: countyDisplay(rawName),
      key,
      out: parseCount(row['Customers Out']),
      served: parseCount(row['Customers Served']),
    });
  }
  return out;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Parses FPL local timestamps: "M/D/YYYY h:mm AM EST", "M/D/YY h:mm PM". */
export function parseFplTime(value: unknown): string | null {
  const s = cleanText(value);
  if (!s || /^(not available|n\/a|pending|tbd|unknown)$/i.test(s)) return null;
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]\.?)?(?:\s+[A-Z]{2,4})?$/
  );
  if (!m) return null;
  const [, mo, d, yRaw, hRaw, mi = '00', se = '00', ap] = m;
  const y = yRaw.length === 2 ? 2000 + Number(yRaw) : Number(yRaw);
  let h = hRaw ? Number(hRaw) : 0;
  if (ap) {
    const pm = /p/i.test(ap);
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  return localDateTimeToIsoUtc(
    `${y}-${pad(Number(mo))}-${pad(Number(d))} ${pad(h)}:${mi}:${se}`,
    FPL_TZ
  );
}

function inFlorida(lat: number, lng: number): boolean {
  const [minLat, minLng, maxLat, maxLng] = FLORIDA_BOUNDS;
  return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

export class FplOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: FplOutageAdapterConfig;

  constructor(cfg: FplOutageAdapterConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'fpl-fplmaps-json',
      bbox: cfg.bbox,
    };
  }

  private get(url: string): Promise<string | null> {
    // Bound retries so the adapter reports its own error within the 30s pipeline cap.
    return fetchText(url, {
      timeoutMs: this.cfg.timeoutMs ?? 12_000,
      retries: 1,
      headers: FPL_HEADERS,
    });
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [ticketsBody, peninsulaBody, northwestBody] = await Promise.all([
      this.get(PENINSULA_TICKETS_URL),
      this.get(PENINSULA_COUNTIES_URL),
      this.get(NORTHWEST_COUNTIES_URL),
    ]);

    const ticketsJson = parseJsonBody(ticketsBody, 'StormFeedRestoration.json');
    const peninsula = parseCountyRows(parseJsonBody(peninsulaBody, 'CountyOutages.json'));
    const northwest = parseCountyRows(
      parseJsonBody(northwestBody, 'northwest CountyOutages.json')
    );
    if (peninsula.length === 0 || northwest.length === 0) {
      throw new Error('FPL county totals missing (peninsula or northwest)');
    }

    const tickets = rowsOf<FplTicket>(ticketsJson);
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();
    let latestUpdated: string | null = null;

    for (const t of tickets) {
      const ticketNum = cleanText(
        t.ticketNum !== undefined && t.ticketNum !== null ? String(t.ticketNum) : null
      );
      if (!ticketNum || seen.has(ticketNum)) continue;
      const lat = toNum(t.lat);
      const lng = toNum(t.lng);
      if (lat === null || lng === null || !inFlorida(lat, lng)) continue;
      seen.add(ticketNum);

      const customers = t.customersAffected === undefined || t.customersAffected === null
        ? null
        : parseCount(t.customersAffected);
      if (customers !== null && customers <= 0) continue;

      const causeRaw = cleanText(t.Cause);
      const statusRaw = cleanText(t.status);
      const updated = parseFplTime(t.lastUpdated);
      if (updated && (!latestUpdated || updated > latestUpdated)) latestUpdated = updated;

      outages.push({
        id: `${this.meta.utility_id}:${ticketNum}`,
        source_outage_id: ticketNum,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: null,
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, 'unplanned'),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: parseFplTime(t.dateReported),
        etr: parseFplTime(t.etr),
        source_updated_at: updated,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
        metadata: { fpl_feed: 'peninsula_tickets' },
      });
    }

    for (const c of northwest) {
      if (c.out <= 0) continue;
      const slug = `fpl-nw-${countySlug(c.rawName)}`;
      const location = FL_COUNTY_CENTROIDS[c.key] ?? null;
      outages.push({
        id: `${this.meta.utility_id}:${slug}`,
        source_outage_id: slug,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: `${c.displayName} County`,
        area: `${c.displayName} County`,
        outage_type: 'unplanned',
        customers_affected: c.out,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: latestUpdated,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          fpl_feed: 'northwest_county_totals',
          county_customers_served: c.served,
          location_precision: 'county_centroid',
        },
      });
    }

    const countyAreas: AdapterCountyArea[] = [];
    const countySeen = new Set<string>();
    for (const c of [...peninsula, ...northwest]) {
      if (countySeen.has(c.key)) continue;
      countySeen.add(c.key);
      countyAreas.push({
        country: this.meta.country,
        region: this.meta.region,
        name: `${c.displayName} County`,
        area_type: 'county',
        // County feed has no event count; 1 when the county has customers out.
        outages_count: c.out > 0 ? 1 : 0,
        customers_affected: c.out,
        customers_served: c.served,
        location: FL_COUNTY_CENTROIDS[c.key] ?? null,
        bbox: null,
        polygon: null,
      });
    }

    const served = [...peninsula, ...northwest].reduce((s, c) => s + c.served, 0);
    const outTotal = [...peninsula, ...northwest].reduce((s, c) => s + c.out, 0);

    return {
      source_updated_at: latestUpdated,
      customers_served: served > 0 ? served : null,
      customers_affected_reported: outTotal,
      outages_reported: outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
