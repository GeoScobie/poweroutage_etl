/**
 * Ellevio (Sweden — Stockholm, Västra Götaland, Värmland, Dalarna, Gävleborg,
 * Halland, Örebro; ~1 million customers).
 *
 * Official Ellevio "Avbrottskartan" JSON (no authentication), loaded by
 * https://avbrottskarta.ellevio.se/ :
 *   Today (active + restored today), one row per ticket and postal code:
 *     GET .../avbrottskartan/load.php?v=1.4.5&t=today
 *       interrupts.list[] -> { id, u (unplanned customers), p (planned customers),
 *                              pc (postal code), mid (municipality), cid (county), ie }
 *   Planned (forecast):
 *     GET .../avbrottskartan/load.php?v=1.4.5&t=forecast
 *       forecast_interrupts.list[] -> { id, c (customers), pc, mid, cid }
 *   County / municipality reference with bounding boxes ([lat, lng] order):
 *     GET .../avbrottskartan/load.php?v=1.4.5&t=base
 *   Ticket details:
 *     GET .../avbrottskartan/load.php?v=1.4.5&t=ticket&ticketIDList=<ids>
 *
 * The map treats ie as "isEnded" (isEnded: e.ie) and only counts rows with
 * ie === false as ongoing, so today's restored tickets are dropped here.
 * Rows are grouped into one outage per ticket id; customers are summed over
 * the ticket's postal-code rows. Location is the bounding-box centre of the
 * municipality with the most affected customers on that ticket.
 * Ticket times are Sweden wall time (Europe/Stockholm, "YYYY-MM-DD HH.mm").
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, normalizeCause } from '../utils/normalize.ts';

const BASE = 'https://avbrottskarta.ellevio.se/avbrottskartan/load.php?v=1.4.5';
export const ELLEVIO_TODAY_URL = BASE + '&t=today';
export const ELLEVIO_FORECAST_URL = BASE + '&t=forecast';
export const ELLEVIO_BASE_URL = BASE + '&t=base';
const TIMEZONE = 'Europe/Stockholm';
const TICKET_BATCH = 60;

interface EllevioRow {
  id?: number | string | null;
  u?: number | null;
  p?: number | null;
  c?: number | null;
  pc?: number | null;
  mid?: number | null;
  cid?: number | null;
  ie?: boolean | null;
}

interface EllevioToday {
  interrupts?: { list?: EllevioRow[] | null } | null;
}
interface EllevioForecast {
  forecast_interrupts?: { list?: EllevioRow[] | null } | null;
}

interface EllevioArea {
  id?: number;
  name?: string;
  county_id?: number;
  code_county?: string;
  code_municipality?: string;
  boundingbox?: { coordinates?: number[][][] } | null;
}
interface EllevioBase {
  county_list?: EllevioArea[] | null;
  municipality_list?: EllevioArea[] | null;
}

interface EllevioTicket {
  id?: number | string | null;
  is_ended?: number | null;
  is_hidden?: number | null;
  type?: string | null;
  status?: string | null;
  planned_start_time?: string | null;
  planned_end_time?: string | null;
  outage_start_time?: string | null;
  outage_end_time?: string | null;
  customer_information_short?: string | null;
  counties_and_municipalities_string?: string | null;
}
interface EllevioTickets {
  ticketList?: EllevioTicket[] | null;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseStockholm(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2})[.:](\d{2})(?:[.:](\d{2}))?$/);
  if (!m) return null;
  return localDateTimeToIsoUtc(m[1] + 'T' + m[2] + ':' + m[3] + ':' + (m[4] ?? '00'), TIMEZONE);
}

/** Ellevio bounding boxes are GeoJSON-shaped but in [lat, lng] order. */
function bboxCenter(area: EllevioArea | undefined): GeoPoint | null {
  const ring = area?.boundingbox?.coordinates?.[0];
  if (!Array.isArray(ring) || ring.length === 0) return null;
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const [a, b] = pt;
    // Guard against an axis swap: Sweden lat ~55-69, lng ~11-24.
    const lat = a > 40 ? a : b;
    const lng = a > 40 ? b : a;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
  }
  if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) return null;
  return {
    lat: Number(((minLat + maxLat) / 2).toFixed(5)),
    lng: Number(((minLng + maxLng) / 2).toFixed(5)),
  };
}

interface TicketGroup {
  id: string;
  planned: boolean;
  customers: number;
  plannedCustomers: number;
  byMid: Map<number, number>;
  cids: Set<number>;
  postalCodes: Set<number>;
}

function groupRows(rows: EllevioRow[], planned: boolean): Map<string, TicketGroup> {
  const groups = new Map<string, TicketGroup>();
  for (const r of rows) {
    if (r.id === null || r.id === undefined) continue;
    if (!planned && r.ie === true) continue; // restored (map: isEnded)
    const id = String(r.id);
    let g = groups.get(id);
    if (!g) {
      g = { id, planned, customers: 0, plannedCustomers: 0, byMid: new Map(), cids: new Set(), postalCodes: new Set() };
      groups.set(id, g);
    }
    const cust = planned ? num(r.c) : num(r.u) + num(r.p);
    g.customers += cust;
    if (!planned) g.plannedCustomers += num(r.p);
    if (typeof r.mid === 'number') g.byMid.set(r.mid, (g.byMid.get(r.mid) ?? 0) + cust);
    if (typeof r.cid === 'number') g.cids.add(r.cid);
    if (typeof r.pc === 'number') g.postalCodes.add(r.pc);
  }
  return groups;
}

export interface EllevioInputs {
  today: EllevioToday | null;
  forecast: EllevioForecast | null;
  base: EllevioBase | null;
  tickets: EllevioTicket[];
}

export function normalizeEllevio(input: EllevioInputs, ingestedAt: string): NormalizedOutage[] {
  const todayRows = input.today?.interrupts?.list;
  if (!Array.isArray(todayRows)) throw new Error('Ellevio t=today returned no interrupts.list');
  const forecastRows = Array.isArray(input.forecast?.forecast_interrupts?.list)
    ? input.forecast!.forecast_interrupts!.list!
    : [];

  const munis = new Map<number, EllevioArea>();
  for (const m of input.base?.municipality_list ?? []) if (typeof m.id === 'number') munis.set(m.id, m);
  const counties = new Map<number, EllevioArea>();
  for (const c of input.base?.county_list ?? []) if (typeof c.id === 'number') counties.set(c.id, c);
  const tickets = new Map<string, EllevioTicket>();
  for (const t of input.tickets) if (t.id !== null && t.id !== undefined) tickets.set(String(t.id), t);

  const out: NormalizedOutage[] = [];
  const active = groupRows(todayRows, false);
  const plannedGroups = groupRows(forecastRows, true);

  const emit = (g: TicketGroup) => {
    const t = tickets.get(g.id);
    if (t && (t.is_hidden === 1 || (!g.planned && t.is_ended === 1))) return;
    const isPlanned = g.planned || (t?.type === 'planned_work');

    let bestMid: number | null = null;
    let bestCount = -1;
    for (const [mid, c] of g.byMid) {
      if (c > bestCount) { bestMid = mid; bestCount = c; }
    }
    const muni = bestMid !== null ? munis.get(bestMid) : undefined;
    let location = bboxCenter(muni);
    let precision = location ? 'municipality_bbox_center' : null;
    const cid = muni?.county_id ?? [...g.cids][0];
    const county = typeof cid === 'number' ? counties.get(cid) : undefined;
    if (!location) {
      location = bboxCenter(county);
      precision = location ? 'county_bbox_center' : null;
    }

    const muniNames = [...g.byMid.keys()].map((m) => cleanText(munis.get(m)?.name)).filter((x): x is string => !!x);
    const countyCode = cleanText(county?.code_county);
    const region = countyCode ? 'SE-' + countyCode.padStart(2, '0') : 'SE-ALL';
    const cause = cleanText(t?.customer_information_short);
    const start = isPlanned
      ? parseStockholm(t?.planned_start_time) ?? parseStockholm(t?.outage_start_time)
      : parseStockholm(t?.outage_start_time);
    const end = isPlanned ? parseStockholm(t?.planned_end_time) : null;
    const sourceId = (isPlanned ? 'planned-' : '') + g.id;

    out.push({
      id: 'se-ellevio:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'se-ellevio',
      utility_name: 'Ellevio',
      source_platform: 'ellevio-avbrottskartan',
      country: 'SE',
      region,
      municipality: cleanText(muni?.name) ?? muniNames[0] ?? null,
      area: cleanText(t?.counties_and_municipalities_string) ?? (muniNames.join(', ') || null),
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: g.customers,
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(cause),
      cause_raw: cause,
      crew_status: 'unknown',
      crew_status_raw: cleanText(t?.status),
      start_time: start,
      etr: isPlanned ? end : parseStockholm(t?.planned_end_time),
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: {
        ticket_type: cleanText(t?.type),
        municipalities: muniNames,
        county: cleanText(county?.name),
        postal_codes: [...g.postalCodes].sort((a, b) => a - b),
        planned_customers: g.plannedCustomers,
        planned_start: isPlanned ? start : null,
        planned_end: isPlanned ? end : null,
        location_precision: precision,
      },
    });
  };

  for (const g of active.values()) emit(g);
  for (const g of plannedGroups.values()) {
    if (active.has(g.id)) continue;
    emit(g);
  }
  return out;
}

export class SeEllevioAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'se-ellevio',
    utility_name: 'Ellevio',
    country: 'SE',
    region: 'SE-ALL',
    source_platform: 'ellevio-avbrottskartan',
    bbox: [56.8, 10.9, 62.3, 18.9],
  };

  private baseCache: { data: EllevioBase; at: number } | null = null;

  private async loadBase(): Promise<EllevioBase | null> {
    // t=base is reference geography (cache max_age 3600); refresh hourly.
    if (this.baseCache && Date.now() - this.baseCache.at < 3_600_000) return this.baseCache.data;
    try {
      const data = await fetchJson<EllevioBase>(ELLEVIO_BASE_URL, { timeoutMs: 12_000, retries: 1 });
      if (data && Array.isArray(data.municipality_list)) {
        this.baseCache = { data, at: Date.now() };
        return data;
      }
    } catch {
      // fall through to stale cache
    }
    return this.baseCache?.data ?? null;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const opts = { timeoutMs: 12_000, retries: 1, headers: { Accept: 'application/json' } };
    const [today, forecast, base] = await Promise.all([
      fetchJson<EllevioToday>(ELLEVIO_TODAY_URL, opts),
      fetchJson<EllevioForecast>(ELLEVIO_FORECAST_URL, opts).catch(() => null),
      this.loadBase(),
    ]);

    const ids = new Set<string>();
    for (const r of today?.interrupts?.list ?? []) {
      if (r.id !== null && r.id !== undefined && r.ie !== true) ids.add(String(r.id));
    }
    for (const r of forecast?.forecast_interrupts?.list ?? []) {
      if (r.id !== null && r.id !== undefined) ids.add(String(r.id));
    }
    const idList = [...ids];
    const tickets: EllevioTicket[] = [];
    const batches: string[][] = [];
    for (let i = 0; i < idList.length; i += TICKET_BATCH) batches.push(idList.slice(i, i + TICKET_BATCH));
    const results = await Promise.all(
      batches.map((b) =>
        fetchJson<EllevioTickets>(BASE + '&t=ticket&ticketIDList=' + b.join(','), opts).catch(() => null)
      )
    );
    for (const r of results) if (Array.isArray(r?.ticketList)) tickets.push(...r!.ticketList!);

    const outages = normalizeEllevio({ today, forecast, base, tickets }, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      // Sum over all extracted records (incl. upcoming planned) so status
      // normalization can subtract the planned records it moves to upcoming.
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
