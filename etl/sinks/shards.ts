/**
 * v2 scope shards (PR B) — small per-scope JSON files for SEO pages and lists.
 *
 * Written every full (unfiltered) cycle under <outDir>/v2/ and uploaded to
 * Bunny under poweroutage/v2/ by shardsPublish.ts:
 *
 *   v2/global/feed-24h-7d.json          global scope
 *   v2/countries/{cc}.json              one per country (e.g. us.json)
 *   v2/regions/{region}.json            one per by_region row (e.g. us-va.json, au-vic.json)
 *   v2/utilities/{utility_id}.json      one per by_utility row (ODIN / CalOES sub-utility rows included,
 *                                       the us-odin parent is not a by_utility row)
 *   v2/changes-24h-stamped/{cc}.json    500 newest 24h change events for the country, with lat/lng
 *   v2/changes-24h-stamped/global.json  200 newest 24h change events worldwide, with lat/lng
 *
 * Sources (all already status-normalized by etl/utils/outage-status.ts upstream):
 *   - the consolidated feed (by_utility, by_region, by_county, outages)
 *   - history/hourly-latest.json (hourly country/region/global history, 30 days)
 *   - .state/change-log.json (14-day change event log; falls back to changes-24h.json)
 *   - .state/shards-utility-history.json (this module's own per-utility history, because the
 *     hourly history has no per-utility breakdown; utility series/deltas fill in over time)
 *
 * Every scope shard is kept under 30 KB by trimming lists. Existing outputs are not modified.
 * Best-effort: errors are logged and never thrown.
 */

import { mkdir, readFile, rename, writeFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, NormalizedOutage, UtilityBreakdownRow } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';

export const SHARD_MAX_BYTES = 30 * 1024;
export const V2_DIR = 'v2';
const RECENT_EVENTS_CAP = 25;
const RECENT_EVENTS_CAP_GLOBAL = 50;
const TOP_MOVERS_CAP = 10;
const STAMPED_COUNTRY_CAP = 500;
const STAMPED_GLOBAL_CAP = 200;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const UTILITY_HISTORY_RETAIN_MS = 8 * DAY_MS;
const UTILITY_EVENT_RETAIN_MS = 7 * DAY_MS;
const UTILITY_HISTORY_FILE = path.join('.state', 'shards-utility-history.json');

export type ShardScope = 'global' | 'country' | 'region' | 'utility';

export interface RecentEvent {
  ts: string;
  type: 'new' | 'surge' | 'drop' | 'restored';
  label: string;
  utility_id: string | null;
  utility_name: string | null;
  customers_out: number | null;
  delta: number;
  cause: string | null;
  etr?: string;
}

export interface ScopeShard {
  schema_version: 1;
  scope: ShardScope;
  id: string;
  generated_at: string;
  name?: string;
  country?: string;
  region?: string;
  current: {
    customers_out: number;
    customers_tracked: number | null;
    pct_out: number | null;
    outage_count: number;
    planned_outages: number;
    unplanned_outages: number;
    reporting_utilities: number;
    total_utilities: number;
    upcoming_planned_outages?: number;
    upcoming_planned_customers?: number;
  };
  summary_24h: {
    peak_customers_out: number;
    peak_at: string | null;
    min_customers_out: number;
    delta_vs_24h_ago: number | null;
    pct_change_24h: number | null;
    restorations_count: number;
    new_events_count: number;
  };
  summary_7d: {
    peak_customers_out: number;
    peak_at: string | null;
    avg_customers_out: number;
    delta_vs_7d_ago: number | null;
    pct_change_7d: number | null;
  };
  series_24h: Array<{ ts: string; customers_out: number; outage_count: number }>;
  series_7d: Array<{ date: string; peak_customers_out: number; avg_customers_out: number }>;
  recent_events: RecentEvent[];
  top_movers_24h: Array<{ id: string; name: string; customers_out: number; delta_24h: number | null }>;
}

interface Point {
  t: number;
  ts: string;
  customers_out: number;
  outage_count: number;
}

interface HourlyEntryLike {
  hour: string;
  totals?: { customers_affected_reported?: number; outages_extracted?: number };
  by_country?: Record<string, { customers_affected: number; outages_count: number }>;
  by_region?: Array<{ country: string; region: string; customers_affected: number; outages_count: number }>;
}

interface UtilityHistory {
  version: 1;
  /** Sorted ascending by time: [iso ts, { utility_id: [customers_out, outages_count] }] */
  samples: Array<[string, Record<string, [number, number]>]>;
  prev: Record<string, number>;
  prev_ts: string | null;
  events: Array<{ ts: string; utility_id: string; before: number; after: number }>;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function atomicWrite(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2);
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, file);
}

const lower = (s: string) => s.toLowerCase();
const safeSegment = (s: string) => /^[a-z0-9._-]+$/.test(s) && s !== '.' && s !== '..';
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const round1 = (n: number) => Math.round(n * 10) / 10;

function pctOut(out: number, tracked: number | null): number | null {
  if (!tracked || tracked <= 0) return null;
  return round4((out / tracked) * 100);
}

function pctChange(curr: number, base: number | null): number | null {
  if (base === null || base === 0) return null;
  return round1(((curr - base) / base) * 100);
}

/**
 * Value of the hourly sample in the UTC hour containing target. Anchoring to the hour
 * (instead of the nearest sample) keeps 24h/7d deltas stable between cycles within an hour.
 */
function valueAtHour(points: Point[], target: number): number | null {
  const key = new Date(target).toISOString().slice(0, 13);
  for (const p of points) if (p.ts.slice(0, 13) === key) return p.customers_out;
  return null;
}

function seriesStats(points: Point[], nowMs: number, current: number, currentOutages: number) {
  const all = [...points];
  // Include the current cycle as the latest point.
  // Current cycle as the latest point, stamped with its UTC hour so shard content only
  // changes when the data changes (lets the upload skip unchanged shards between hours).
  const hourIso = new Date(nowMs).toISOString().slice(0, 13) + ':00:00.000Z';
  const nowIso = hourIso;
  if (all.length && all[all.length - 1].ts.slice(0, 13) === hourIso.slice(0, 13)) {
    all[all.length - 1] = { t: all[all.length - 1].t, ts: all[all.length - 1].ts, customers_out: current, outage_count: currentOutages };
  } else {
    all.push({ t: nowMs, ts: hourIso, customers_out: current, outage_count: currentOutages });
  }
  const in24 = all.filter((p) => p.t >= nowMs - DAY_MS && p.t <= nowMs + 60_000);
  const in7 = all.filter((p) => p.t >= nowMs - 7 * DAY_MS && p.t <= nowMs + 60_000);

  let peak24 = in24[0] ?? null;
  let min24 = in24.length ? in24[0].customers_out : current;
  for (const p of in24) {
    if (!peak24 || p.customers_out > peak24.customers_out) peak24 = p;
    if (p.customers_out < min24) min24 = p.customers_out;
  }
  let peak7 = in7[0] ?? null;
  let sum7 = 0;
  for (const p of in7) {
    if (!peak7 || p.customers_out > peak7.customers_out) peak7 = p;
    sum7 += p.customers_out;
  }
  const avg7 = in7.length ? Math.round(sum7 / in7.length) : current;

  // Only compare when history actually reaches back that far.
  const earliest = all.length ? all[0].t : nowMs;
  const base24 = earliest <= nowMs - DAY_MS + 90 * 60_000 ? valueAtHour(all, nowMs - DAY_MS) : null;
  const base7 = earliest <= nowMs - 7 * DAY_MS + 3 * HOUR_MS ? valueAtHour(all, nowMs - 7 * DAY_MS) : null;

  const byDay = new Map<string, { peak: number; sum: number; n: number }>();
  // Last 7 UTC dates including today.
  const first7dDate = new Date(nowMs - 6 * DAY_MS).toISOString().slice(0, 10);
  for (const p of in7) {
    if (p.ts.slice(0, 10) < first7dDate) continue;
    const d = p.ts.slice(0, 10);
    const e = byDay.get(d) ?? { peak: 0, sum: 0, n: 0 };
    e.peak = Math.max(e.peak, p.customers_out);
    e.sum += p.customers_out;
    e.n++;
    byDay.set(d, e);
  }

  return {
    summary_24h_hist: {
      peak_customers_out: peak24 ? peak24.customers_out : current,
      peak_at: peak24 ? peak24.ts : nowIso,
      min_customers_out: min24,
      delta_vs_24h_ago: base24 === null ? null : current - base24,
      pct_change_24h: pctChange(current, base24),
    },
    summary_7d: {
      peak_customers_out: peak7 ? peak7.customers_out : current,
      peak_at: peak7 ? peak7.ts : nowIso,
      avg_customers_out: avg7,
      delta_vs_7d_ago: base7 === null ? null : current - base7,
      pct_change_7d: pctChange(current, base7),
    },
    series_24h: in24.map((p) => ({ ts: p.ts, customers_out: p.customers_out, outage_count: p.outage_count })),
    series_7d: [...byDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, e]) => ({ date, peak_customers_out: e.peak, avg_customers_out: Math.round(e.sum / e.n) })),
    base24,
  };
}

// ---------------------------------------------------------------------------
// Utility history (own state; hourly history has no per-utility breakdown)
// ---------------------------------------------------------------------------

async function updateUtilityHistory(
  outDir: string,
  rows: UtilityBreakdownRow[],
  nowIso: string
): Promise<UtilityHistory> {
  const file = path.join(outDir, UTILITY_HISTORY_FILE);
  const loaded = await readJson<UtilityHistory>(file);
  const h: UtilityHistory =
    loaded && loaded.version === 1 && Array.isArray(loaded.samples)
      ? { ...loaded, prev: loaded.prev ?? {}, events: Array.isArray(loaded.events) ? loaded.events : [] }
      : { version: 1, samples: [], prev: {}, prev_ts: null, events: [] };

  const nowMs = Date.parse(nowIso);
  const cur: Record<string, number> = {};
  for (const r of rows) cur[r.utility_id] = r.customers_out;

  // Cycle-to-cycle utility events (skip utilities seen for the first time).
  if (h.prev_ts) {
    for (const r of rows) {
      if (r.status === 'error') continue;
      const before = h.prev[r.utility_id];
      if (before === undefined || before === r.customers_out) continue;
      h.events.push({ ts: nowIso, utility_id: r.utility_id, before, after: r.customers_out });
    }
  }
  const prev: Record<string, number> = { ...h.prev };
  for (const r of rows) if (r.status !== 'error') prev[r.utility_id] = r.customers_out;
  h.prev = prev;
  h.prev_ts = nowIso;

  // One sample per UTC hour (first cycle of the hour), like history/hourly-latest.json.
  const hourKey = new Date(nowMs).toISOString().slice(0, 13);
  const last = h.samples[h.samples.length - 1];
  if (!last || last[0].slice(0, 13) !== hourKey) {
    const snap: Record<string, [number, number]> = {};
    for (const r of rows) snap[r.utility_id] = [r.customers_out, r.outages_count];
    h.samples.push([new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, '.000Z').slice(0, 14) + '00:00.000Z', snap]);
  }
  h.samples = h.samples.filter(([ts]) => Date.parse(ts) >= nowMs - UTILITY_HISTORY_RETAIN_MS);
  h.events = h.events.filter((e) => Date.parse(e.ts) >= nowMs - UTILITY_EVENT_RETAIN_MS);
  await atomicWrite(file, JSON.stringify(h));
  return h;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

interface AreaInfo {
  customers_out: number;
  utilities: string[];
  lat: number | null;
  lng: number | null;
  name: string;
  region: string;
  country: string;
}

export interface ShardFile {
  /** Path relative to <outDir>, e.g. v2/countries/us.json */
  rel: string;
  body: string;
}

export interface BuildShardsResult {
  files: ShardFile[];
  counts: Record<string, number>;
}

function outageUtilityKey(o: NormalizedOutage): string {
  // Pepco DC outages keep utility_id us-md-pepco but are split into the us-dc-pepco row.
  if (o.utility_id === 'us-md-pepco' && o.region === 'US-DC') return 'us-dc-pepco';
  return o.utility_id;
}

function labelFor(e: ChangeEventLike): string {
  return e.message || e.name;
}

export async function buildShards(feed: ConsolidatedFeed, outDir: string): Promise<BuildShardsResult> {
  const nowIso = feed.generated_at;
  const nowMs = Date.parse(nowIso);
  const rows = feed.by_utility || [];

  const hourly = (await readJson<HourlyEntryLike[]>(path.join(outDir, 'history', 'hourly-latest.json'))) ?? [];
  const hourlyAsc = hourly
    .filter((h) => h && typeof h.hour === 'string' && Number.isFinite(Date.parse(h.hour)))
    .sort((a, b) => Date.parse(a.hour) - Date.parse(b.hour));

  let log = await readJson<ChangeEventLike[]>(path.join(outDir, '.state', 'change-log.json'));
  if (!Array.isArray(log)) log = (await readJson<ChangeEventLike[]>(path.join(outDir, 'changes-24h.json'))) ?? [];
  log = log.filter((e) => e && typeof e.ts === 'string' && Number.isFinite(Date.parse(e.ts)) && typeof e.delta === 'number');
  const changes24 = log
    .filter((e) => Date.parse(e.ts) >= nowMs - DAY_MS)
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));

  const uhist = await updateUtilityHistory(outDir, rows, nowIso);

  // Outage records grouped by utility row and by region / country
  const outByUtil = new Map<string, NormalizedOutage[]>();
  for (const o of feed.outages || []) {
    const k = outageUtilityKey(o);
    const list = outByUtil.get(k);
    if (list) list.push(o);
    else outByUtil.set(k, [o]);
  }

  // Areas
  const counties = new Map<string, AreaInfo>();
  for (const c of feed.by_county || []) {
    counties.set(c.id, {
      customers_out: c.customers_affected,
      utilities: c.utilities || [],
      lat: c.location?.lat ?? null,
      lng: c.location?.lng ?? null,
      name: c.name,
      region: c.region,
      country: c.country,
    });
  }
  const regions = new Map<string, { lat: number | null; lng: number | null; customers_out: number; name: string }>();
  for (const r of feed.by_region || []) {
    regions.set(r.region, {
      lat: r.location?.lat ?? null,
      lng: r.location?.lng ?? null,
      customers_out: r.customers_affected,
      name: r.region_name,
    });
  }

  // Utility name -> id (unique names only) for attributing county events
  const nameCount = new Map<string, number>();
  for (const r of rows) nameCount.set(r.utility_name, (nameCount.get(r.utility_name) ?? 0) + 1);
  const idByName = new Map<string, string>();
  for (const r of rows) if (nameCount.get(r.utility_name) === 1) idByName.set(r.utility_name, r.utility_id);

  const countyNet24 = new Map<string, number>();
  for (const e of changes24) if (e.level === 'county') countyNet24.set(e.id, (countyNet24.get(e.id) ?? 0) + e.delta);

  function geoEvent(e: ChangeEventLike): RecentEvent {
    let area: AreaInfo | undefined;
    let current: number | null = null;
    let utility_id: string | null = null;
    let utility_name: string | null = null;
    if (e.level === 'county') {
      area = counties.get(e.id);
      current = area ? area.customers_out : null;
      if (area && area.utilities.length === 1) {
        utility_name = area.utilities[0];
        utility_id = idByName.get(utility_name) ?? null;
      }
    } else if (e.level === 'region') {
      const r = regions.get(e.id);
      current = r ? r.customers_out : null;
    }
    let type: RecentEvent['type'];
    if (e.delta >= 0) {
      // "new" when the area had nothing out before this change, otherwise a surge
      type = current !== null && current - e.delta > 0 ? 'surge' : 'new';
    } else {
      type = current !== null && current > 0 ? 'drop' : 'restored';
    }
    return {
      ts: e.ts,
      type,
      label: labelFor(e),
      utility_id,
      utility_name,
      customers_out: current,
      delta: e.delta,
      cause: null,
    };
  }

  const utilName = new Map(rows.map((r) => [r.utility_id, r.utility_name]));
  const utilEvents = new Map<string, RecentEvent[]>();
  for (const ev of uhist.events) {
    if (Date.parse(ev.ts) < nowMs - DAY_MS) continue;
    const delta = ev.after - ev.before;
    const type: RecentEvent['type'] =
      delta > 0 ? (ev.before === 0 ? 'new' : 'surge') : ev.after === 0 ? 'restored' : 'drop';
    const name = utilName.get(ev.utility_id) ?? ev.utility_id;
    const verb =
      type === 'new' ? 'new customers out' : type === 'surge' ? 'more customers out' : type === 'drop' ? 'customers restored' : 'customers restored';
    const list = utilEvents.get(ev.utility_id) ?? [];
    list.push({
      ts: ev.ts,
      type,
      label: Math.abs(delta).toLocaleString('en-US') + ' ' + verb + ' at ' + name,
      utility_id: ev.utility_id,
      utility_name: name,
      customers_out: ev.after,
      delta,
      cause: null,
    });
    utilEvents.set(ev.utility_id, list);
  }

  // History point builders
  const globalPts: Point[] = hourlyAsc.map((h) => ({
    t: Date.parse(h.hour),
    ts: h.hour,
    customers_out: h.totals?.customers_affected_reported ?? 0,
    outage_count: h.totals?.outages_extracted ?? 0,
  }));
  const countryPts = new Map<string, Point[]>();
  const regionPts = new Map<string, Point[]>();
  for (const h of hourlyAsc) {
    const t = Date.parse(h.hour);
    for (const [cc, v] of Object.entries(h.by_country ?? {})) {
      const list = countryPts.get(cc) ?? [];
      list.push({ t, ts: h.hour, customers_out: v.customers_affected ?? 0, outage_count: v.outages_count ?? 0 });
      countryPts.set(cc, list);
    }
    for (const r of h.by_region ?? []) {
      const list = regionPts.get(r.region) ?? [];
      list.push({ t, ts: h.hour, customers_out: r.customers_affected ?? 0, outage_count: r.outages_count ?? 0 });
      regionPts.set(r.region, list);
    }
  }
  const utilityPts = new Map<string, Point[]>();
  for (const [ts, snap] of uhist.samples) {
    const t = Date.parse(ts);
    for (const [uid, v] of Object.entries(snap)) {
      const list = utilityPts.get(uid) ?? [];
      list.push({ t, ts, customers_out: v[0], outage_count: v[1] });
      utilityPts.set(uid, list);
    }
  }
  const utilityAt24 = new Map<string, number | null>();
  for (const r of rows) {
    const pts = utilityPts.get(r.utility_id) ?? [];
    const earliest = pts.length ? pts[0].t : nowMs;
    utilityAt24.set(
      r.utility_id,
      earliest <= nowMs - DAY_MS + 90 * 60_000 ? valueAtHour(pts, nowMs - DAY_MS) : null
    );
  }

  const files: ShardFile[] = [];
  const counts: Record<string, number> = { global: 0, country: 0, region: 0, utility: 0, stamped: 0 };

  const plannedSplit = (outs: NormalizedOutage[]) => {
    let planned = 0;
    for (const o of outs) if (o.outage_type === 'planned') planned++;
    return { planned_outages: planned, unplanned_outages: outs.length - planned };
  };

  function finish(
    shard: ScopeShard,
    hist: ReturnType<typeof seriesStats>,
    restorations: number,
    news: number
  ): ScopeShard {
    shard.summary_24h = { ...hist.summary_24h_hist, restorations_count: restorations, new_events_count: news };
    shard.summary_7d = hist.summary_7d;
    shard.series_24h = hist.series_24h;
    shard.series_7d = hist.series_7d;
    return shard;
  }

  function eventCounts(events: ChangeEventLike[]): [number, number] {
    let restored = 0;
    let news = 0;
    for (const e of events) {
      if (e.delta < 0) restored++;
      else if (e.delta > 0) news++;
    }
    return [restored, news];
  }

  // Region-level change events only, so county events don't double count.
  const regionEvents24 = changes24.filter((e) => e.level === 'region');

  const serialize = (shard: ScopeShard) => trimToLimit(shard);

  // ---- global
  {
    const t = feed.totals;
    const outs = feed.outages || [];
    let tracked = 0;
    for (const r of rows) tracked += r.customers_tracked ?? 0;
    const upcoming = sumUpcoming(rows);
    const shard: ScopeShard = {
      schema_version: 1,
      scope: 'global',
      id: 'global',
      generated_at: nowIso,
      name: 'Global',
      current: {
        customers_out: t.customers_affected_reported,
        customers_tracked: t.customers_tracked,
        pct_out: pctOut(t.customers_affected_reported, t.customers_tracked),
        outage_count: t.outages_extracted,
        ...plannedSplit(outs),
        reporting_utilities: rows.filter((r) => r.status !== 'error').length,
        total_utilities: rows.length,
        ...upcoming,
      },
      summary_24h: null as never,
      summary_7d: null as never,
      series_24h: [],
      series_7d: [],
      recent_events: changes24.slice(0, RECENT_EVENTS_CAP_GLOBAL).map(geoEvent),
      top_movers_24h: [],
    };
    const countries = [...new Set(rows.map((r) => r.country))].sort();
    shard.top_movers_24h = countries
      .map((cc) => {
        const pts = countryPts.get(cc) ?? [];
        const curr = (feed.by_region || []).filter((r) => r.country === cc).reduce((n, r) => n + r.customers_affected, 0);
        const earliest = pts.length ? pts[0].t : nowMs;
        const base = earliest <= nowMs - DAY_MS + 90 * 60_000 ? valueAtHour(pts, nowMs - DAY_MS) : null;
        return { id: lower(cc), name: cc, customers_out: curr, delta_24h: base === null ? null : curr - base };
      })
      .sort(moverSort)
      .slice(0, TOP_MOVERS_CAP);
    const [res, nw] = eventCounts(regionEvents24);
    finish(shard, seriesStats(globalPts, nowMs, t.customers_affected_reported, t.outages_extracted), res, nw);
    files.push({ rel: V2_DIR + '/global/feed-24h-7d.json', body: serialize(shard) });
    counts.global++;
  }

  // ---- countries
  const countries = [...new Set([...(feed.by_region || []).map((r) => r.country), ...rows.map((r) => r.country)])].sort();
  for (const cc of countries) {
    const id = lower(cc);
    if (!safeSegment(id)) continue;
    const cRows = rows.filter((r) => r.country === cc);
    const cRegions = (feed.by_region || []).filter((r) => r.country === cc);
    const outs = (feed.outages || []).filter((o) => o.country === cc);
    const customers_out = cRegions.reduce((n, r) => n + r.customers_affected, 0);
    const trackedSum = cRows.reduce((n, r) => n + (r.customers_tracked ?? 0), 0);
    const tracked = trackedSum > 0 ? trackedSum : null;
    const evs = changes24.filter((e) => e.country === cc);
    const shard: ScopeShard = {
      schema_version: 1,
      scope: 'country',
      id,
      generated_at: nowIso,
      name: cc,
      country: id,
      current: {
        customers_out,
        customers_tracked: tracked,
        pct_out: pctOut(customers_out, tracked),
        outage_count: cRegions.reduce((n, r) => n + r.outages_count, 0),
        ...plannedSplit(outs),
        reporting_utilities: cRows.filter((r) => r.status !== 'error').length,
        total_utilities: cRows.length,
        ...sumUpcoming(cRows),
      },
      summary_24h: null as never,
      summary_7d: null as never,
      series_24h: [],
      series_7d: [],
      recent_events: evs.slice(0, RECENT_EVENTS_CAP).map(geoEvent),
      top_movers_24h: cRegions
        .map((r) => {
          const pts = regionPts.get(r.region) ?? [];
          const earliest = pts.length ? pts[0].t : nowMs;
          const base = earliest <= nowMs - DAY_MS + 90 * 60_000 ? valueAtHour(pts, nowMs - DAY_MS) : null;
          return {
            id: lower(r.region),
            name: r.region_name,
            customers_out: r.customers_affected,
            delta_24h: base === null ? null : r.customers_affected - base,
          };
        })
        .sort(moverSort)
        .slice(0, TOP_MOVERS_CAP),
    };
    const [res, nw] = eventCounts(evs.filter((e) => e.level === 'region'));
    finish(shard, seriesStats(countryPts.get(cc) ?? [], nowMs, customers_out, shard.current.outage_count), res, nw);
    files.push({ rel: V2_DIR + '/countries/' + id + '.json', body: serialize(shard) });
    counts.country++;
  }

  // ---- regions
  for (const r of feed.by_region || []) {
    const id = lower(r.region);
    if (!safeSegment(id)) continue;
    const rRows = rows.filter((u) => u.region === r.region);
    const outs = (feed.outages || []).filter((o) => o.region === r.region);
    const trackedSum = r.customers_served ?? rRows.reduce((n, u) => n + (u.customers_tracked ?? 0), 0);
    const tracked = trackedSum && trackedSum > 0 ? trackedSum : null;
    const evs = changes24.filter((e) => (e.level === 'region' ? e.id === r.region : e.region === r.region));
    const shard: ScopeShard = {
      schema_version: 1,
      scope: 'region',
      id,
      generated_at: nowIso,
      name: r.region_name,
      country: lower(r.country),
      region: id,
      current: {
        customers_out: r.customers_affected,
        customers_tracked: tracked,
        pct_out: r.percent_out ?? pctOut(r.customers_affected, tracked),
        outage_count: r.outages_count,
        ...plannedSplit(outs),
        reporting_utilities: r.utilities_succeeded,
        total_utilities: r.utilities_total,
        ...sumUpcoming(rRows),
      },
      summary_24h: null as never,
      summary_7d: null as never,
      series_24h: [],
      series_7d: [],
      recent_events: evs.slice(0, RECENT_EVENTS_CAP).map(geoEvent),
      top_movers_24h: [],
    };
    // Movers: utilities whose row belongs to this region, plus utilities with outages in it.
    const moverIds = new Set(rRows.map((u) => u.utility_id));
    for (const o of outs) moverIds.add(outageUtilityKey(o));
    const byId = new Map(rows.map((u) => [u.utility_id, u]));
    shard.top_movers_24h = [...moverIds]
      .map((uid) => byId.get(uid))
      .filter((u): u is UtilityBreakdownRow => Boolean(u))
      .map((u) => {
        const base = utilityAt24.get(u.utility_id) ?? null;
        return {
          id: lower(u.utility_id),
          name: u.utility_name,
          customers_out: u.customers_out,
          delta_24h: base === null ? null : u.customers_out - base,
        };
      })
      .sort(moverSort)
      .slice(0, TOP_MOVERS_CAP);
    const [res, nw] = eventCounts(evs.filter((e) => e.level === 'region'));
    finish(shard, seriesStats(regionPts.get(r.region) ?? [], nowMs, r.customers_affected, r.outages_count), res, nw);
    files.push({ rel: V2_DIR + '/regions/' + id + '.json', body: serialize(shard) });
    counts.region++;
  }

  // ---- utilities
  for (const u of rows) {
    const id = lower(u.utility_id);
    if (!safeSegment(id)) continue;
    const outs = outByUtil.get(u.utility_id) ?? [];
    const evs = (utilEvents.get(u.utility_id) ?? []).sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
    let recent: RecentEvent[] = evs.slice(0, RECENT_EVENTS_CAP);
    if (recent.length === 0) {
      // No recorded changes yet: list the utility's largest active outages.
      recent = [...outs]
        .sort((a, b) => (b.customers_affected ?? 0) - (a.customers_affected ?? 0))
        .slice(0, RECENT_EVENTS_CAP)
        .map((o) => {
          const place = o.municipality || o.area || o.region;
          const ev: RecentEvent = {
            ts: o.start_time || o.source_updated_at || o.ingested_at,
            type: 'new',
            label: (o.customers_affected ?? 0).toLocaleString('en-US') + ' customers out in ' + place,
            utility_id: id,
            utility_name: u.utility_name,
            customers_out: o.customers_affected,
            delta: o.customers_affected ?? 0,
            cause: o.cause_raw || (o.cause_category && o.cause_category !== 'unknown' ? o.cause_category : null),
          };
          if (o.etr) ev.etr = o.etr;
          return ev;
        });
    }
    const myCounties = (feed.by_county || []).filter(
      (c) => c.utilities?.includes(u.utility_name) && (c.country === u.country)
    );
    const shard: ScopeShard = {
      schema_version: 1,
      scope: 'utility',
      id,
      generated_at: nowIso,
      name: u.utility_name,
      country: lower(u.country),
      region: lower(u.region),
      current: {
        customers_out: u.customers_out,
        customers_tracked: u.customers_tracked,
        pct_out: u.percent_out,
        outage_count: u.outages_count,
        ...plannedSplit(outs),
        reporting_utilities: u.status === 'error' ? 0 : 1,
        total_utilities: 1,
        ...(u.upcoming_planned_outages
          ? {
              upcoming_planned_outages: u.upcoming_planned_outages,
              upcoming_planned_customers: u.upcoming_planned_customers ?? 0,
            }
          : {}),
      },
      summary_24h: null as never,
      summary_7d: null as never,
      series_24h: [],
      series_7d: [],
      recent_events: recent,
      top_movers_24h: myCounties
        .map((c) => ({
          id: c.id,
          name: c.name,
          customers_out: c.customers_affected,
          delta_24h: countyNet24.has(c.id) ? (countyNet24.get(c.id) as number) : 0,
        }))
        .sort(moverSort)
        .slice(0, TOP_MOVERS_CAP),
    };
    let res = 0;
    let nw = 0;
    for (const e of evs) {
      if (e.delta < 0) res++;
      else if (e.delta > 0) nw++;
    }
    finish(shard, seriesStats(utilityPts.get(u.utility_id) ?? [], nowMs, u.customers_out, u.outages_count), res, nw);
    files.push({ rel: V2_DIR + '/utilities/' + id + '.json', body: serialize(shard) });
    counts.utility++;
  }

  // ---- stamped change events
  const stamp = (e: ChangeEventLike) => {
    let lat: number | null = null;
    let lng: number | null = null;
    let location_level: 'county' | 'region' | null = null;
    if (e.level === 'county') {
      const c = counties.get(e.id);
      if (c && c.lat !== null && c.lng !== null) {
        lat = c.lat;
        lng = c.lng;
        location_level = 'county';
      } else {
        // Area no longer in the current snapshot (e.g. fully restored): use its region's centroid.
        const r = e.region ? regions.get(e.region) : undefined;
        if (r && r.lat !== null && r.lng !== null) {
          lat = r.lat;
          lng = r.lng;
          location_level = 'region';
        }
      }
    } else if (e.level === 'region') {
      const r = regions.get(e.id);
      lat = r?.lat ?? null;
      lng = r?.lng ?? null;
      if (lat !== null && lng !== null) location_level = 'region';
    }
    return { ...e, lat, lng, location_level };
  };
  const stampedFile = (scope: string, id: string, evs: ChangeEventLike[], cap: number) =>
    JSON.stringify({
      schema_version: 1,
      scope,
      id,
      generated_at: nowIso,
      window_hours: 24,
      cap,
      count: Math.min(evs.length, cap),
      total_in_window: evs.length,
      events: evs.slice(0, cap).map(stamp),
    });
  files.push({
    rel: V2_DIR + '/changes-24h-stamped/global.json',
    body: stampedFile('global', 'global', changes24, STAMPED_GLOBAL_CAP),
  });
  counts.stamped++;
  for (const cc of countries) {
    const id = lower(cc);
    if (!safeSegment(id)) continue;
    files.push({
      rel: V2_DIR + '/changes-24h-stamped/' + id + '.json',
      body: stampedFile('country', id, changes24.filter((e) => e.country === cc), STAMPED_COUNTRY_CAP),
    });
    counts.stamped++;
  }

  return { files, counts };
}

function moverSort(
  a: { customers_out: number; delta_24h: number | null },
  b: { customers_out: number; delta_24h: number | null }
): number {
  const da = a.delta_24h === null ? -1 : Math.abs(a.delta_24h);
  const db = b.delta_24h === null ? -1 : Math.abs(b.delta_24h);
  return db - da || b.customers_out - a.customers_out;
}

function sumUpcoming(rows: UtilityBreakdownRow[]): { upcoming_planned_outages?: number; upcoming_planned_customers?: number } {
  let o = 0;
  let c = 0;
  for (const r of rows) {
    o += r.upcoming_planned_outages ?? 0;
    c += r.upcoming_planned_customers ?? 0;
  }
  return o > 0 ? { upcoming_planned_outages: o, upcoming_planned_customers: c } : {};
}

/** Serialize and, if needed, trim lists until the shard is under 30 KB. */
export function trimToLimit(shard: ScopeShard, limit = SHARD_MAX_BYTES): string {
  let body = JSON.stringify(shard);
  const size = (s: string) => Buffer.byteLength(s, 'utf8');
  while (size(body) >= limit && shard.recent_events.length > 0) {
    shard.recent_events = shard.recent_events.slice(0, Math.max(0, shard.recent_events.length - 5));
    body = JSON.stringify(shard);
  }
  while (size(body) >= limit && shard.series_24h.length > 2) {
    shard.series_24h = shard.series_24h.filter((_, i) => i % 2 === 0 || i === shard.series_24h.length - 1);
    body = JSON.stringify(shard);
  }
  while (size(body) >= limit && shard.top_movers_24h.length > 0) {
    shard.top_movers_24h = shard.top_movers_24h.slice(0, shard.top_movers_24h.length - 1);
    body = JSON.stringify(shard);
  }
  return body;
}

async function pruneStale(dir: string, keep: Set<string>): Promise<void> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (n.endsWith('.json') && !keep.has(n)) await unlink(path.join(dir, n)).catch(() => undefined);
  }
}

export interface WriteShardsResult {
  files: number;
  bytes: number;
  counts: Record<string, number>;
  maxScopeBytes: number;
  durationMs: number;
}

/** Build and write all v2 shards locally. Returns null when skipped or failed. */
export async function writeShards(feed: ConsolidatedFeed, outDir: string): Promise<WriteShardsResult | null> {
  const started = Date.now();
  try {
    const f = feed.filters ?? {};
    if (f.countries?.length || f.regions?.length || f.utilities?.length) {
      console.log('[shards] filtered run, skipping v2 shards');
      return null;
    }
    const { files, counts } = await buildShards(feed, outDir);
    let bytes = 0;
    let maxScopeBytes = 0;
    const keepByDir = new Map<string, Set<string>>();
    for (const file of files) {
      const abs = path.join(outDir, file.rel);
      await atomicWrite(abs, file.body);
      const b = Buffer.byteLength(file.body, 'utf8');
      bytes += b;
      if (!file.rel.includes('/changes-24h-stamped/')) maxScopeBytes = Math.max(maxScopeBytes, b);
      const dir = path.dirname(abs);
      const set = keepByDir.get(dir) ?? new Set<string>();
      set.add(path.basename(abs));
      keepByDir.set(dir, set);
    }
    for (const [dir, keep] of keepByDir) await pruneStale(dir, keep);
    return { files: files.length, bytes, counts, maxScopeBytes, durationMs: Date.now() - started };
  } catch (err) {
    console.error('[shards] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
