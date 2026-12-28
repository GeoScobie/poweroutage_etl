/**
 * Alliant Energy — shared ArcGIS adapter for Iowa (Interstate Power and Light Co,
 * EIA 9417) and Wisconsin (Wisconsin Power and Light Co, EIA 20856).
 *
 * Official Alliant Energy ArcGIS Online organization (owner AEGISIT), zero-auth,
 * no Cloudflare. The previously known SmartCMobile API
 * (alliant-svc.smartcmobile.com) is Cloudflare-blocked from datacenter IPs.
 *
 * Live outage event pins (point layer, view of AEOutageData):
 *   https://services3.arcgis.com/sqVn1QnQEPnGQy9r/arcgis/rest/services/Alliant_Outage_Events/FeatureServer/0
 *   fields: OBJECTID, DMS_EVENT_IDX, DMS_BEGIN_TIME, NUM_CUST_OUT (+ point geometry)
 *   There is NO state / county / company / cause / ETR field on the event layer.
 *
 * Live county served & out totals (119 counties: 84 IA + 35 WI):
 *   https://services3.arcgis.com/sqVn1QnQEPnGQy9r/arcgis/rest/services/AEOutagesByCounty/FeatureServer/0
 *   fields: STATE ('IA' | 'WI'), COUNTY, REGION (IPL-* / WPL-*), CUSTOMERS, CUST_OUT
 *
 * Two registered adapters share ONE cached, in-flight-deduplicated fetch of the
 * events layer and ONE of the county layer per ETL cycle (same pattern as the
 * VTOutages municipal adapters):
 *   us-ia-alliant  US-IA  Interstate Power and Light Co (Alliant Energy)
 *   us-wi-alliant  US-WI  Wisconsin Power and Light Co (Alliant Energy)
 *
 * State split: event pins carry no STATE, so each pin is assigned by
 * point-in-polygon against Alliant's own IA / WI county polygons
 * (etl/data/us-alliant-territories.json, dissolved from AEOutagesByCounty,
 * full precision, WGS84). Pins outside both territories go to the nearest
 * territory. The split is cross-checked against the per-state county CUST_OUT.
 *
 * Timestamp finding (verified 2026-12-28):
 *   The layer declares dateFieldsTimeReference = UTC. Nevertheless every live
 *   DMS_BEGIN_TIME decoded as UTC was in the future: at 20:21Z the four pins read
 *   00:02Z–00:41Z on 2026-12-29, i.e. 221–260 minutes ahead of the observation
 *   time, and the newest pin (00:41:50Z) was still 260 minutes ahead, so the
 *   shift exceeds 4 h 20 min. The stored epoch therefore sits ahead of the true
 *   instant, consistent with a true UTC time that was shifted forward by the
 *   America/Chicago UTC offset (6 h in CST, 5 h in CDT) before publication.
 *   Normalization: true UTC = stored epoch minus the America/Chicago offset
 *   (DST-aware). If a corrected start is still later
 *   than the observation time it is dropped (start_time = null) rather than
 *   publishing a future start. The raw epoch is kept in metadata.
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

const ARCGIS_BASE = 'https://services3.arcgis.com/sqVn1QnQEPnGQy9r/arcgis/rest/services';

export const ALLIANT_EVENTS_URL =
  ARCGIS_BASE +
  '/Alliant_Outage_Events/FeatureServer/0/query?where=1%3D1&outFields=OBJECTID,DMS_EVENT_IDX,DMS_BEGIN_TIME,NUM_CUST_OUT&outSR=4326&f=json';

export const ALLIANT_COUNTY_URL =
  ARCGIS_BASE +
  '/AEOutagesByCounty/FeatureServer/0/query?where=1%3D1&outFields=STATE,COUNTY,REGION,CUSTOMERS,CUST_OUT&returnGeometry=false&f=json';

/** Shared-cache lifetime; shorter than the minimum watch interval (300 s) and longer than one cycle. */
export const ALLIANT_CACHE_TTL_MS = 120_000;

export type AlliantState = 'IA' | 'WI';

export interface AlliantStateConfig {
  utility_id: string;
  utility_name: string;
  region: 'US-IA' | 'US-WI';
  state: AlliantState;
  eia: string;
  /** HIFLD Electric Retail Service Territories extent [south, west, north, east]. */
  bbox: [number, number, number, number];
  /** Fallback customers served when the county layer is unavailable. */
  baseline_served: number;
}

export const ALLIANT_STATES: readonly AlliantStateConfig[] = [
  {
    utility_id: 'us-ia-alliant',
    utility_name: 'Alliant Energy - Interstate Power and Light (Iowa)',
    region: 'US-IA',
    state: 'IA',
    eia: '9417',
    // HIFLD Electric Retail Service Territories, EIA 9417 (returnExtentOnly, WGS84):
    // [40.375470, -96.453300, 43.511868, -90.025799]. West edge extended to -96.602610
    // to include Alliant's own IA county polygons (AEOutagesByCounty).
    bbox: [40.3754, -96.60261, 43.511868, -90.025799],
    // AEOutagesByCounty IA CUSTOMERS sum, 2026-12-28
    baseline_served: 541_085,
  },
  {
    utility_id: 'us-wi-alliant',
    utility_name: 'Alliant Energy - Wisconsin Power and Light (Wisconsin)',
    region: 'US-WI',
    state: 'WI',
    eia: '20856',
    // HIFLD Electric Retail Service Territories, EIA 20856 (returnExtentOnly, WGS84):
    // [42.491920, -90.714731, 45.234930, -88.160030]. Extended to Alliant's own WI
    // county polygons (AEOutagesByCounty): west -91.273380 (Mississippi River counties),
    // east -87.506936 (Lake Michigan), north 45.470080.
    bbox: [42.49192, -91.27338, 45.47008, -87.506936],
    // AEOutagesByCounty WI CUSTOMERS sum, 2026-12-28
    baseline_served: 508_065,
  },
];

// ---- Territory boundaries ---------------------------------------------------

type Ring = number[][];
interface TerritoryData {
  IA: Ring[];
  WI: Ring[];
  county_points: Record<string, [number, number]>;
}

let territory: TerritoryData | null = null;

function loadTerritory(): TerritoryData {
  territory ??= JSON.parse(
    readFileSync(new URL('../data/us-alliant-territories.json', import.meta.url), 'utf8')
  ) as TerritoryData;
  return territory;
}

/** Even-odd ray cast across all rings (outer ring plus holes). */
function inRings(rings: Ring[], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function ringDistance(rings: Ring[], x: number, y: number): number {
  const scale = Math.cos((y * Math.PI) / 180);
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - x) * scale;
      const ay = ring[i - 1][1] - y;
      const bx = (ring[i][0] - x) * scale;
      const by = ring[i][1] - y;
      const dx = bx - ax;
      const dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
      const px = ax + t * dx;
      const py = ay + t * dy;
      const d = (px - x * scale) ** 2 + (py - y) ** 2;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

export interface AlliantStateAssignment {
  state: AlliantState;
  method: 'territory_polygon' | 'nearest_territory';
}

/** Assign an event pin to IA or WI using Alliant's county-derived territory polygons. */
export function assignAlliantState(lng: number, lat: number): AlliantStateAssignment | null {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const t = loadTerritory();
  const inIa = inRings(t.IA, lng, lat);
  const inWi = inRings(t.WI, lng, lat);
  if (inIa && !inWi) return { state: 'IA', method: 'territory_polygon' };
  if (inWi && !inIa) return { state: 'WI', method: 'territory_polygon' };
  // Outside both (or inside a simplification sliver of both): nearest territory.
  const dIa = ringDistance(t.IA, lng, lat);
  const dWi = ringDistance(t.WI, lng, lat);
  return { state: dIa <= dWi ? 'IA' : 'WI', method: inIa || inWi ? 'territory_polygon' : 'nearest_territory' };
}

export function alliantCountyPoint(state: AlliantState, county: string): GeoPoint | null {
  const pts = loadTerritory().county_points;
  const key = state + ':' + county.trim();
  const hit = pts[key] ?? Object.entries(pts).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
  return hit ? { lat: hit[0], lng: hit[1] } : null;
}

// ---- Timestamps -------------------------------------------------------------

/** Milliseconds America/Chicago is behind UTC at the given instant (6 h CST, 5 h CDT). */
function chicagoBehindUtcMs(utcMs: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(utcMs))) parts[p.type] = p.value;
  const wallAsUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)
  );
  return utcMs - wallAsUtc - (utcMs % 1000);
}

/**
 * DMS_BEGIN_TIME is shifted AHEAD of the true instant by the America/Chicago UTC
 * offset (see header). True UTC = stored epoch - Chicago offset (DST-aware).
 * Note this is the opposite of re-reading the stored clock as Central local time,
 * which would push the value even further into the future.
 */
export function normalizeAlliantBeginTime(epochMs: unknown, observedMs = Date.now()): string | null {
  const ms = typeof epochMs === 'number' ? epochMs : typeof epochMs === 'string' && epochMs.trim() ? Number(epochMs) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  let corrected = ms - chicagoBehindUtcMs(ms);
  corrected = ms - chicagoBehindUtcMs(corrected);
  if (!Number.isFinite(corrected)) return null;
  // Never publish a start time in the future.
  if (corrected > observedMs + 5 * 60_000) return null;
  return new Date(corrected).toISOString();
}

// ---- Shared fetch cache -----------------------------------------------------

export interface AlliantEventFeature {
  attributes?: {
    OBJECTID?: number | string | null;
    DMS_EVENT_IDX?: string | number | null;
    DMS_BEGIN_TIME?: number | string | null;
    NUM_CUST_OUT?: number | string | null;
  } | null;
  geometry?: { x?: number | null; y?: number | null } | null;
}

export interface AlliantCountyRow {
  STATE?: string | null;
  COUNTY?: string | null;
  REGION?: string | null;
  CUSTOMERS?: number | string | null;
  CUST_OUT?: number | string | null;
}

export interface AlliantSnapshot {
  events: AlliantEventFeature[] | null;
  counties: AlliantCountyRow[] | null;
  eventsError: string | null;
  countiesError: string | null;
}

let cached: { snap: AlliantSnapshot; fetchedAt: number } | null = null;
let inflight: Promise<AlliantSnapshot> | null = null;

/** Test helper: clears the shared Alliant cache. */
export function resetAlliantCache(): void {
  cached = null;
  inflight = null;
}

async function queryLayer(url: string): Promise<any[]> {
  const all: any[] = [];
  for (let offset = 0, page = 0; page < 20; page++) {
    const data = await fetchJson<any>(url + '&resultOffset=' + offset + '&resultRecordCount=1000', {
      timeoutMs: 20_000,
      retries: 1,
    });
    if (!data || data.error) throw new Error('ArcGIS error: ' + JSON.stringify(data?.error ?? 'empty response'));
    if (!Array.isArray(data.features)) throw new Error('ArcGIS response has no features array');
    all.push(...data.features);
    if (!data.exceededTransferLimit || data.features.length === 0) break;
    offset += data.features.length;
  }
  return all;
}

export async function getAlliantSnapshot(now = Date.now()): Promise<AlliantSnapshot> {
  if (cached && now - cached.fetchedAt < ALLIANT_CACHE_TTL_MS) return cached.snap;
  if (inflight) return inflight;
  inflight = (async () => {
    const [ev, ct] = await Promise.allSettled([queryLayer(ALLIANT_EVENTS_URL), queryLayer(ALLIANT_COUNTY_URL)]);
    const snap: AlliantSnapshot = {
      events: ev.status === 'fulfilled' ? (ev.value as AlliantEventFeature[]) : null,
      counties:
        ct.status === 'fulfilled'
          ? (ct.value as Array<{ attributes?: AlliantCountyRow }>).map((f) => f?.attributes ?? {})
          : null,
      eventsError: ev.status === 'rejected' ? String(ev.reason?.message ?? ev.reason) : null,
      countiesError: ct.status === 'rejected' ? String(ct.reason?.message ?? ct.reason) : null,
    };
    if (snap.events === null && snap.counties === null) {
      throw new Error('Alliant Energy ArcGIS feeds unavailable: ' + snap.eventsError + '; ' + snap.countiesError);
    }
    if (snap.events !== null || snap.counties !== null) cached = { snap, fetchedAt: Date.now() };
    return snap;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

// ---- Parsing ----------------------------------------------------------------

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function count(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 ? null : Math.round(n);
}

interface CountyTotals {
  served: number | null;
  out: number | null;
  counties: Array<{ county: string; out: number }>;
}

export function alliantCountyTotals(rows: AlliantCountyRow[] | null, state: AlliantState): CountyTotals {
  if (!rows) return { served: null, out: null, counties: [] };
  let served = 0;
  let servedRows = 0;
  let out = 0;
  const counties: Array<{ county: string; out: number }> = [];
  for (const r of rows) {
    if (String(r?.STATE ?? '').trim().toUpperCase() !== state) continue;
    const c = count(r.CUSTOMERS);
    if (c !== null) {
      served += c;
      servedRows++;
    }
    const o = count(r.CUST_OUT) ?? 0;
    out += o;
    if (o > 0) counties.push({ county: String(r.COUNTY ?? '').trim(), out: o });
  }
  return { served: servedRows > 0 ? served : null, out: servedRows > 0 ? out : null, counties };
}

function baseRecord(cfg: AlliantStateConfig, ingestedAt: string) {
  return {
    utility_id: cfg.utility_id,
    utility_name: cfg.utility_name,
    source_platform: 'alliant-arcgis',
    country: 'US',
    region: cfg.region,
    outage_type: 'unplanned' as const,
    customers_affected_masked: false,
    cause_category: 'unknown' as const,
    cause_raw: null,
    crew_status: 'unknown' as const,
    crew_status_raw: null,
    etr: null,
    polygon: null,
    source_updated_at: ingestedAt,
    ingested_at: ingestedAt,
  };
}

export function parseAlliantSnapshot(
  snap: AlliantSnapshot,
  cfg: AlliantStateConfig,
  ingestedAt: string,
  observedMs = Date.parse(ingestedAt)
): AdapterExtractResult {
  const totals = alliantCountyTotals(snap.counties, cfg.state);
  const served = totals.served ?? cfg.baseline_served;
  const base = baseRecord(cfg, ingestedAt);
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  if (snap.events) {
    for (const f of snap.events) {
      const a = f?.attributes ?? {};
      const customers = count(a.NUM_CUST_OUT);
      if (customers === 0) continue;
      const lng = num(f?.geometry?.x);
      const lat = num(f?.geometry?.y);
      const assignment = lng !== null && lat !== null && !(lng === 0 && lat === 0) ? assignAlliantState(lng, lat) : null;
      if (!assignment || assignment.state !== cfg.state) continue;
      const sourceId = String(a.DMS_EVENT_IDX ?? a.OBJECTID ?? '').trim();
      if (!sourceId || seen.has(sourceId)) continue;
      seen.add(sourceId);
      const start = normalizeAlliantBeginTime(a.DMS_BEGIN_TIME, observedMs);
      outages.push({
        ...base,
        id: cfg.utility_id + ':' + sourceId,
        source_outage_id: sourceId,
        municipality: null,
        area: null,
        customers_affected: customers,
        start_time: start,
        location: { lat: lat!, lng: lng! },
        metadata: {
          eia_id: cfg.eia,
          objectid: a.OBJECTID ?? null,
          state_assignment: assignment.method,
          dms_begin_time_raw: a.DMS_BEGIN_TIME ?? null,
          placement: 'event_pin',
        },
      });
    }
  }

  // Fallback: no usable event pins for this state, but the county layer reports
  // customers out -> one record per affected county at the county interior point.
  // Never mixed with event pins, so nothing is double counted.
  let usedCountyFallback = false;
  if (outages.length === 0 && (totals.out ?? 0) > 0) {
    usedCountyFallback = true;
    for (const c of totals.counties) {
      const sourceId = 'county-' + c.county.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);
      outages.push({
        ...base,
        id: cfg.utility_id + ':' + sourceId,
        source_outage_id: sourceId,
        municipality: c.county ? c.county + ' County' : null,
        area: c.county ? c.county + ' County' : cfg.utility_name,
        customers_affected: c.out,
        start_time: null,
        location: alliantCountyPoint(cfg.state, c.county),
        metadata: {
          eia_id: cfg.eia,
          placement: 'county_fallback',
          reason: snap.events ? 'no_event_pins_for_state' : 'events_layer_unavailable',
        },
      });
    }
  }

  if (!snap.events && !usedCountyFallback && (totals.out ?? 0) === 0 && snap.counties === null) {
    throw new Error('Alliant Energy ArcGIS feeds unavailable');
  }

  const affected = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
  return {
    source_updated_at: ingestedAt,
    customers_served: served,
    customers_affected_reported: totals.out ?? affected,
    outages_reported: outages.length,
    outages,
  };
}

export class AlliantEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: AlliantStateConfig;

  constructor(state: AlliantState) {
    const cfg = ALLIANT_STATES.find((c) => c.state === state);
    if (!cfg) throw new Error('Unknown Alliant state ' + state);
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      source_platform: 'alliant-arcgis',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const snap = await getAlliantSnapshot();
    return parseAlliantSnapshot(snap, this.cfg, ingestedAt);
  }
}

export function createAlliantAdapters(): AlliantEnergyAdapter[] {
  return ALLIANT_STATES.map((c) => new AlliantEnergyAdapter(c.state));
}
