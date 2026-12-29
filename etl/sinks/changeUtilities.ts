/**
 * Utility attribution for change events and true per-utility change rollups.
 * State is local: <outDir>/.state/change-utilities.json.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, UtilityBreakdownRow } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';
import { getCountyUtilityIds, outageCountyKey, utilityRowId } from '../utils/feedUtilityIds.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const AREA_RETAIN_MS = 30 * DAY_MS;
const STATE_FILE = path.join('.state', 'change-utilities.json');

export interface UtilityChangeRollup {
  utility_id: string;
  utility_name: string;
  newly_out: number;
  restored: number;
  net: number;
}

interface AreaAttribution {
  ids: string[];
  seen: string;
  /** Present in the most recent cycle. */
  current: boolean;
}

interface UtilityBaseline {
  name: string;
  customers_out: number;
  parent: string | null;
  seen: string;
}

interface State {
  version: 1;
  started_at: string;
  areas: Record<string, AreaAttribution>;
  utilities: Record<string, UtilityBaseline>;
  /** [cycle time in ms, utility_id, change in that utility's customers_out] */
  deltas: Array<[number, string, number]>;
  parents: Record<string, boolean>;
}

interface ShardHistory {
  version?: number;
  prev?: Record<string, number>;
  prev_ts?: string | null;
  samples?: Array<[string, unknown]>;
  events?: Array<{ ts: string; utility_id: string; before: number; after: number }>;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function union(...lists: Array<Iterable<string> | undefined>): string[] {
  const out = new Set<string>();
  for (const list of lists) if (list) for (const id of list) if (typeof id === 'string' && id) out.add(id);
  return [...out];
}

function add(map: Map<string, Set<string>>, key: string, id: string): void {
  if (!id) return;
  let s = map.get(key);
  if (!s) {
    s = new Set();
    map.set(key, s);
  }
  s.add(id);
}

function regionKey(country: string | undefined, region: string): string {
  return 'region:' + (country ?? '') + ':' + region;
}

function countyKey(id: string): string {
  return 'county:' + id;
}

function eventAreaKey(e: ChangeEventLike): string {
  return e.level === 'region' ? regionKey(e.country, e.id) : countyKey(e.id);
}

function inferredParent(id: string, rows: Map<string, UtilityBreakdownRow>): string | null {
  const row = rows.get(id);
  if (row?.parent_utility_id) return row.parent_utility_id;
  if (id.startsWith('us-odin-')) return 'us-odin';
  return null;
}

/** Map the display names in by_county[].utilities to ids (fallback for serialized feeds). */
export function nameResolver(feed: ConsolidatedFeed) {
  const byName = new Map<string, Array<{ id: string; country: string; region: string }>>();
  const put = (name: string, id: string, country: string, region: string) => {
    const list = byName.get(name) ?? [];
    if (!list.some((x) => x.id === id)) list.push({ id, country, region });
    byName.set(name, list);
  };
  for (const u of feed.by_utility ?? []) put(u.utility_name, u.utility_id, u.country, u.region);
  const breakdownNames = new Set(byName.keys());
  for (const u of feed.utilities ?? []) {
    if (!breakdownNames.has(u.utility_name) && u.utility_id !== 'us-odin' && u.utility_id !== 'us-ca-caloes') {
      put(u.utility_name, u.utility_id, u.country, u.region);
    }
  }
  return (name: string, country: string, region: string): string[] => {
    if (name === 'Pepco' && country === 'US') {
      if (region === 'US-DC') return ['us-dc-pepco'];
      if (region === 'US-MD') return ['us-md-pepco'];
    }
    let list = byName.get(name) ?? [];
    if (country) {
      const sameCountry = list.filter((x) => x.country === country);
      if (sameCountry.length) list = sameCountry;
      else return [];
    }
    if (list.length > 1) {
      const sameRegion = list.filter((x) => x.region === region);
      if (sameRegion.length) list = sameRegion;
    }
    return list.map((x) => x.id);
  };
}

export function buildAreaUtilityIndex(feed: ConsolidatedFeed): {
  counties: Map<string, Set<string>>;
  regions: Map<string, Set<string>>;
  regionReporting: Map<string, Set<string>>;
} {
  const counties = new Map<string, Set<string>>();
  const regions = new Map<string, Set<string>>();
  const regionReporting = new Map<string, Set<string>>();
  const resolve = nameResolver(feed);
  const outageCounties = new Map<string, Map<string, Set<string>>>();

  for (const o of feed.outages ?? []) {
    const id = utilityRowId(o.utility_id, o.region);
    add(regions, regionKey(o.country, o.region), id);
    add(regionReporting, regionKey(o.country, o.region), id);
    const ck = outageCountyKey(o);
    if (ck) {
      let names = outageCounties.get(ck);
      if (!names) {
        names = new Map();
        outageCounties.set(ck, names);
      }
      add(names, o.utility_name, id);
    }
  }

  for (const c of feed.by_county ?? []) {
    const exact = getCountyUtilityIds(c);
    const set = new Set<string>();
    counties.set(countyKey(c.id), set);
    if (exact) {
      for (const id of exact) set.add(id);
    } else {
      const fromOutages = outageCounties.get(c.id);
      for (const name of c.utilities ?? []) {
        let ids = [...(fromOutages?.get(name) ?? [])];
        if (!ids.length) ids = resolve(name, c.country, c.region);
        for (const id of ids) set.add(id);
      }
    }
    for (const id of set) {
      add(regionReporting, regionKey(c.country, c.region), id);
      if (c.customers_affected > 0) add(regions, regionKey(c.country, c.region), id);
    }
  }

  for (const u of feed.by_utility ?? []) {
    if (u.status === 'error') continue;
    const key = regionKey(u.country, u.region);
    add(regionReporting, key, u.utility_id);
    if (u.customers_out > 0 || u.outages_count > 0) add(regions, key, u.utility_id);
  }

  return { counties, regions, regionReporting };
}

export class ChangeUtilityTracker {
  private state: State;
  private now: Date;
  private feed: ConsolidatedFeed;
  private outDir: string;
  private latest: Map<string, string[]> = new Map();
  private resolved = new Map<string, string[]>();
  private reporting = new Map<string, Set<string>>();

  private constructor(state: State, now: Date, feed: ConsolidatedFeed, outDir: string) {
    this.state = state;
    this.now = now;
    this.feed = feed;
    this.outDir = outDir;
  }

  static async update(outDir: string, feed: ConsolidatedFeed, now: Date): Promise<ChangeUtilityTracker> {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const rows = feed.by_utility ?? [];
    const rowById = new Map(rows.map((u) => [u.utility_id, u]));
    const loaded = await readJson<State>(path.join(outDir, STATE_FILE));
    let state: State;
    if (loaded && loaded.version === 1 && loaded.areas && loaded.utilities && Array.isArray(loaded.deltas)) {
      state = { ...loaded, parents: loaded.parents ?? {} };
    } else {
      state = { version: 1, started_at: nowIso, areas: {}, utilities: {}, deltas: [], parents: {} };
      // First deployment: reuse the per-utility history already recorded by the shard publisher.
      const shard = await readJson<ShardHistory>(path.join(outDir, '.state', 'shards-utility-history.json'));
      if (shard && shard.version === 1 && shard.prev && shard.prev_ts) {
        const starts = [shard.prev_ts, ...(shard.samples ?? []).slice(0, 1).map((s) => s[0])]
          .map((t) => Date.parse(t))
          .filter(Number.isFinite);
        if (starts.length) state.started_at = new Date(Math.min(...starts)).toISOString();
        for (const [id, customers] of Object.entries(shard.prev)) {
          if (typeof customers !== 'number' || !Number.isFinite(customers)) continue;
          state.utilities[id] = {
            name: rowById.get(id)?.utility_name ?? id,
            customers_out: customers,
            parent: inferredParent(id, rowById),
            seen: shard.prev_ts,
          };
        }
        for (const e of shard.events ?? []) {
          const t = Date.parse(e.ts);
          if (!Number.isFinite(t) || !e.utility_id || typeof e.before !== 'number' || typeof e.after !== 'number') continue;
          if (e.after !== e.before) state.deltas.push([t, e.utility_id, e.after - e.before]);
          if (!state.utilities[e.utility_id]) {
            state.utilities[e.utility_id] = {
              name: rowById.get(e.utility_id)?.utility_name ?? e.utility_id,
              customers_out: 0,
              parent: inferredParent(e.utility_id, rowById),
              seen: e.ts,
            };
          }
        }
      }
    }

    const tracker = new ChangeUtilityTracker(state, now, feed, outDir);
    const index = buildAreaUtilityIndex(feed);
    tracker.reporting = index.regionReporting;

    // Store active region utilities; fall back to all reporting utilities only if neither
    // side of the diff has active outages in that region.
    const current = new Map<string, string[]>();
    for (const [k, ids] of index.counties) current.set(k, [...ids]);
    for (const [k, ids] of index.regions) current.set(k, [...ids]);

    for (const k of new Set([...Object.keys(state.areas), ...current.keys(), ...index.regionReporting.keys()])) {
      const old = state.areas[k];
      const cur = current.get(k) ?? [];
      const previous = old?.current ? old.ids : [];
      let ids = union(cur, previous);
      if (!ids.length && k.startsWith('region:')) {
        ids = [...(index.regionReporting.get(k) ?? [])];
      }
      if (!ids.length && old) ids = [...old.ids];
      tracker.latest.set(k, ids);
    }

    for (const old of Object.values(state.areas)) old.current = false;
    for (const [k, ids] of current) {
      if (ids.length) state.areas[k] = { ids, seen: nowIso, current: true };
    }
    for (const [k, v] of Object.entries(state.areas)) {
      const seen = Date.parse(v.seen);
      if (!Number.isFinite(seen) || nowMs - seen > AREA_RETAIN_MS) delete state.areas[k];
    }

    tracker.updateUtilityDeltas();
    return tracker;
  }

  private updateUtilityDeltas(): void {
    const state = this.state;
    const nowMs = this.now.getTime();
    const nowIso = this.now.toISOString();
    const rows = this.feed.by_utility ?? [];
    const parentsNow = new Map((this.feed.utilities ?? []).map((u) => [u.utility_id, u]));
    const parentOk = (parent: string | null): boolean => {
      if (parent !== 'us-odin' && parent !== 'us-ca-caloes') return false;
      const p = parentsNow.get(parent);
      return !!p && p.status !== 'error';
    };
    const seen = new Set<string>();

    for (const u of rows) {
      if (!u.utility_id) continue;
      seen.add(u.utility_id);
      const old = state.utilities[u.utility_id];
      if (u.status === 'error' || typeof u.customers_out !== 'number' || !Number.isFinite(u.customers_out)) {
        if (old) old.name = u.utility_name || old.name;
        continue;
      }
      const parent = u.parent_utility_id ?? null;
      if (old) {
        const delta = u.customers_out - old.customers_out;
        if (delta !== 0) state.deltas.push([nowMs, u.utility_id, delta]);
      } else if (parentOk(parent) && state.parents[parent!] && u.customers_out > 0) {
        // ODIN / CalOES child utilities appear only while they have outages.
        state.deltas.push([nowMs, u.utility_id, u.customers_out]);
      }
      state.utilities[u.utility_id] = {
        name: u.utility_name,
        customers_out: u.customers_out,
        parent,
        seen: nowIso,
      };
    }

    for (const [id, old] of Object.entries(state.utilities)) {
      if (seen.has(id)) continue;
      if (old.customers_out > 0 && parentOk(old.parent)) {
        // The parent feed succeeded and no longer lists this child: its outages ended.
        state.deltas.push([nowMs, id, -old.customers_out]);
        old.customers_out = 0;
      }
    }

    for (const parent of ['us-odin', 'us-ca-caloes']) {
      if (parentOk(parent)) state.parents[parent] = true;
    }

    state.deltas = state.deltas.filter((d) => Array.isArray(d) && d[0] >= nowMs - 7 * DAY_MS);
    const referenced = new Set(state.deltas.map((d) => d[1]));
    for (const [id, u] of Object.entries(state.utilities)) {
      if (!seen.has(id) && !referenced.has(id) && nowMs - Date.parse(u.seen) > 7 * DAY_MS) {
        delete state.utilities[id];
      }
    }
  }

  /** Attach ids to a new event, or backfill a legacy event. Existing non-empty ids never change. */
  enrich(e: ChangeEventLike, isNew: boolean): ChangeEventLike {
    if (Array.isArray(e.utility_ids) && e.utility_ids.length > 0) return e;
    const k = eventAreaKey(e);
    let ids = this.resolved.get(k + '|' + (isNew ? 'new' : 'old'));
    if (!ids) {
      if (isNew) {
        ids = this.latest.get(k) ?? [];
      } else {
        ids = this.state.areas[k]?.ids ?? [];
      }
      if (!ids.length) ids = this.state.areas[k]?.ids ?? [];
      if (!ids.length && e.level === 'region') {
        ids = [...(this.reporting.get(k) ?? [])];
      }
      if (!ids.length && e.level === 'county') {
        // Only when the region has exactly one reporting utility is this unambiguous.
        const parts = String(e.id ?? '').split(':');
        const region = e.region ?? parts[1];
        const country = e.country ?? parts[0];
        if (region) {
          const reporting = this.reporting.get(regionKey(country, region));
          if (reporting && reporting.size === 1) ids = [...reporting];
        }
      }
      this.resolved.set(k + '|' + (isNew ? 'new' : 'old'), ids);
    }
    return { ...e, utility_ids: [...ids] };
  }

  rollup(windowMs: number): UtilityChangeRollup[] {
    const from = this.now.getTime() - windowMs;
    const map = new Map<string, UtilityChangeRollup>();
    for (const [t, id, delta] of this.state.deltas) {
      if (t < from || t > this.now.getTime() + 60_000 || delta === 0) continue;
      let row = map.get(id);
      if (!row) {
        row = {
          utility_id: id,
          utility_name: this.state.utilities[id]?.name ?? id,
          newly_out: 0,
          restored: 0,
          net: 0,
        };
        map.set(id, row);
      }
      if (delta > 0) row.newly_out += delta;
      else row.restored += -delta;
      row.net = row.newly_out - row.restored;
    }
    return [...map.values()].sort(
      (a, b) => Math.abs(b.net) - Math.abs(a.net) || a.utility_id.localeCompare(b.utility_id)
    );
  }

  metadata(): { by_utility_method: string; by_utility_since: string } {
    return {
      by_utility_method: 'utility_snapshot_deltas',
      by_utility_since: this.state.started_at,
    };
  }

  async save(): Promise<void> {
    const file = path.join(this.outDir, STATE_FILE);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
    await writeFile(tmp, JSON.stringify(this.state), 'utf8');
    await rename(tmp, file);
  }
}
