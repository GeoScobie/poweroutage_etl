/**
 * Areas layer: county and sub-county OSM polygons joined to live by_county stats.
 *
 * Static geometry comes from output/.areas/areas-boundaries.json.gz (built offline by
 * etl/areas/buildBoundaries.ts). Every cycle this module joins the current summary's
 * by_county rows to those polygons and writes:
 *   - outages-areas.json      live stats keyed by area_key, joined by the app with feature-state
 *                             onto the static geometry archive areas-boundaries.pmtiles
 *   - outages-areas-match.json  match report (share of by_county areas and customers_out on a polygon)
 * See docs/areas-layer.md.
 */

import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { ConsolidatedFeed, CountyAreaSummary } from '../types.ts';
import { pointInMulti, type Pos } from './geom.ts';
import { areaKey, looseKey, nameVariants, spacingKey, NAME_ALIASES } from './names.ts';
import type { BoundaryArtifact, BoundaryFeature } from './buildBoundaries.ts';

export const AREAS_PMTILES_FILENAME = 'outages-areas.pmtiles';
export const AREAS_STATS_FILENAME = 'outages-areas.json';
export const AREAS_MATCH_FILENAME = 'outages-areas-match.json';
export const BOUNDARY_FILE = 'areas-boundaries.json.gz';
export const JOIN_FILE = 'areas-join.json.gz';

export const TIER_ZOOMS = {
  counties: { min: 4, max: 10 },
  subcounties: { min: 8, max: 12 },
} as const;

export function boundariesPath(outDir: string): string {
  return process.env.AREAS_BOUNDARIES_FILE || path.join(outDir, '.areas', BOUNDARY_FILE);
}

/** Per-cycle join index (slim geometry). Falls back to the full artifact for older builds. */
export function joinIndexPath(outDir: string): string {
  return process.env.AREAS_JOIN_FILE || path.join(path.dirname(boundariesPath(outDir)), JOIN_FILE);
}

interface LoadedBoundaries {
  artifact: BoundaryArtifact;
  mtimeMs: number;
  file: string;
}

let cache: LoadedBoundaries | null = null;

export async function loadBoundaries(outDir: string): Promise<LoadedBoundaries | null> {
  let file = joinIndexPath(outDir);
  let st;
  try {
    st = await stat(file);
  } catch {
    file = boundariesPath(outDir);
    try {
      st = await stat(file);
    } catch {
      return null;
    }
  }
  if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs) return cache;
  const artifact = JSON.parse(gunzipSync(await readFile(file)).toString('utf8')) as BoundaryArtifact;
  cache = { artifact, mtimeMs: st.mtimeMs, file };
  return cache;
}

// ---------------------------------------------------------------------------
// Spatial index on county polygons (for rollups and region assignment)
// ---------------------------------------------------------------------------

const GRID = 0.5;
function cellKey(x: number, y: number): string {
  return Math.floor(x / GRID) + ',' + Math.floor(y / GRID);
}

class CountyGrid {
  cells = new Map<string, number[]>();
  feats: BoundaryFeature[];
  constructor(feats: BoundaryFeature[]) {
    this.feats = feats;
    feats.forEach((f, i) => {
      if (f.tier !== 'county') return;
      const [a, b, c, d] = f.bbox;
      for (let x = Math.floor(a / GRID); x <= Math.floor(c / GRID); x++) {
        for (let y = Math.floor(b / GRID); y <= Math.floor(d / GRID); y++) {
          const k = x + ',' + y;
          const arr = this.cells.get(k);
          if (arr) arr.push(i);
          else this.cells.set(k, [i]);
        }
      }
    });
  }
  /** County polygons containing the point (usually one). */
  containing(p: Pos, country?: string): number[] {
    const out: number[] = [];
    for (const i of this.cells.get(cellKey(p[0], p[1])) ?? []) {
      const f = this.feats[i];
      if (country && f.country !== country) continue;
      const [a, b, c, d] = f.bbox;
      if (p[0] < a || p[0] > c || p[1] < b || p[1] > d) continue;
      if (pointInMulti(p, f.geometry)) out.push(i);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

export interface AreaStats {
  area_key: string;
  id: string | null;
  ids: string[];
  customers_out: number;
  customers_tracked: number | null;
  pct_out: number | null;
  outage_count: number;
  utilities: string[];
  matched: boolean;
  rollup_customers_out?: number;
}

interface Candidate {
  fi: number;
  how: 'name' | 'loose';
}

export interface MatchRow {
  id: string;
  country: string;
  region: string;
  name: string;
  area_type: string;
  customers_affected: number;
  matched: boolean;
  area_key?: string;
  tier?: string;
  how?: string;
}

export interface JoinResult {
  stats: Map<string, AreaStats>;
  rows: MatchRow[];
}

/** Drop a leading Romance article: "l'Hospitalet de Llobregat" -> "Hospitalet de Llobregat". */
export function stripArticle(name: string): string {
  return name.replace(/^(?:l'|l’|el |la |les |els |los |las |ses |es |sa |a |o |os |as )/i, '').trim();
}

export function polygonKey(f: BoundaryFeature): string {
  return (f.tier === 'county' ? 'c' : 's') + ':' + f.country + ':' + f.osm_id;
}

/** Utility region codes that differ from ISO 3166-2 as used by OSM. */
const REGION_ALIASES: Record<string, string> = { 'AR-BA': 'AR-B', 'AR-CF': 'AR-C' };

function regionCompatible(rowRegion: string, polyRegion: string): boolean {
  if (!rowRegion || rowRegion.endsWith('-ALL')) return true;
  if (!polyRegion || polyRegion.endsWith('-ALL')) return true;
  return (REGION_ALIASES[rowRegion] ?? rowRegion) === polyRegion;
}

function dist2(a: Pos, b: Pos): number {
  const kx = Math.cos((a[1] * Math.PI) / 180);
  return ((a[0] - b[0]) * kx) ** 2 + (a[1] - b[1]) ** 2;
}

function bboxDistanceKm(p: Pos, bb: [number, number, number, number]): number {
  const dx = p[0] < bb[0] ? bb[0] - p[0] : p[0] > bb[2] ? p[0] - bb[2] : 0;
  const dy = p[1] < bb[1] ? bb[1] - p[1] : p[1] > bb[3] ? p[1] - bb[3] : 0;
  const kx = Math.cos((p[1] * Math.PI) / 180);
  return Math.sqrt((dx * kx) ** 2 + dy ** 2) * 111.32;
}

export function joinAreas(features: BoundaryFeature[], rows: CountyAreaSummary[]): JoinResult {
  const strict = new Map<string, number[]>();
  const loose = new Map<string, number[]>();
  const compact = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  const push = (m: Map<string, number[]>, k: string, i: number) => {
    if (!k) return;
    const a = m.get(k);
    if (a) {
      if (!a.includes(i)) a.push(i);
    } else m.set(k, [i]);
  };
  features.forEach((f, i) => {
    for (const n of f.names) {
      push(strict, f.country + '|' + areaKey(n), i);
      push(loose, f.country + '|' + looseKey(n), i);
      push(compact, f.country + '|' + spacingKey(n), i);
      const stripped = stripArticle(n);
      if (stripped !== n) push(loose, f.country + '|' + looseKey(stripped), i);
    }
  });
  const grid = new CountyGrid(features);

  const stats = new Map<string, AreaStats>();
  const ensure = (fi: number): AreaStats => {
    const f = features[fi];
    const k = polygonKey(f);
    let s = stats.get(k);
    if (!s) {
      s = {
        area_key: k,
        id: null,
        ids: [],
        customers_out: 0,
        customers_tracked: null,
        pct_out: null,
        outage_count: 0,
        utilities: [],
        matched: false,
      };
      stats.set(k, s);
    }
    return s;
  };

  const matchRows: MatchRow[] = [];
  const rollups: { countyFi: number; row: CountyAreaSummary }[] = [];
  const directCountyUtilities = new Map<number, Set<string>>();

  for (const row of rows) {
    const loc: Pos | null = row.location ? [row.location.lng, row.location.lat] : null;
    const variants = nameVariants(row.name);
    for (const v of [...variants]) {
      const st = stripArticle(v);
      if (st !== v) variants.push(st);
    }
    const idTail = row.id.split(':').slice(2).join(':');
    if (idTail) variants.push(idTail);
    // Known aliases (e.g. "St. Thomas" -> "Saint Thomas - Saint John District")
    for (const v of [...variants]) {
      const alias = NAME_ALIASES[row.country + '|' + spacingKey(v)];
      if (alias && !variants.includes(alias)) variants.push(alias);
    }
    let cands: Candidate[] = [];
    for (const v of variants) {
      for (const fi of strict.get(row.country + '|' + areaKey(v)) ?? []) cands.push({ fi, how: 'name' });
    }
    const seen = new Set<number>();
    cands = cands.filter((c) => (seen.has(c.fi) ? false : (seen.add(c.fi), true)));
    const regionKnown = Boolean(row.region) && !row.region.endsWith('-ALL');
    let inRegion = cands.filter((c) => regionCompatible(row.region, features[c.fi].region));
    if (!inRegion.length) {
      // Strict name only hit other regions (or nothing): try the looser key within the region.
      const lc: Candidate[] = [];
      for (const v of variants) {
        for (const fi of loose.get(row.country + '|' + looseKey(v)) ?? []) lc.push({ fi, how: 'loose' });
      }
      const seen2 = new Set<number>();
      const looseIn = lc
        .filter((c) => (seen2.has(c.fi) ? false : (seen2.add(c.fi), true)))
        .filter((c) => regionCompatible(row.region, features[c.fi].region));
      if (looseIn.length) inRegion = looseIn;
    }
    if (!inRegion.length) {
      // Spacing variants: "DU Page" vs "DuPage", "LA Salle" vs "LaSalle", "De Witt" vs "DeWitt".
      const cc: Candidate[] = [];
      for (const v of variants) {
        for (const fi of compact.get(row.country + '|' + spacingKey(v)) ?? []) cc.push({ fi, how: 'loose' });
      }
      const seen3 = new Set<number>();
      inRegion = cc
        .filter((c) => (seen3.has(c.fi) ? false : (seen3.add(c.fi), true)))
        .filter((c) => regionCompatible(row.region, features[c.fi].region));
    }
    if (inRegion.length) cands = inRegion;
    else if (regionKnown) {
      // Region says otherwise (e.g. an Idaho county reported under US-WA): trust the location if it
      // falls inside exactly one same-named polygon.
      const inside = loc ? cands.filter((c) => pointInMulti(loc, features[c.fi].geometry)) : [];
      cands = inside.length === 1 ? inside : [];
    }

    let chosen: Candidate | null = null;
    let how = '';
    if (cands.length === 1) {
      const f = features[cands[0].fi];
      // A reported location far from the only same-named polygon means a different place with the
      // same name (Crosby town vs Crosby County, Boulder City NV vs a Michigan geocode), so reject.
      if (!loc || bboxDistanceKm(loc, f.bbox) <= 150) {
        chosen = cands[0];
        how = cands[0].how;
      }
    } else if (cands.length > 1 && loc) {
      const containing = cands.filter((c) => pointInMulti(loc, features[c.fi].geometry));
      const pool = containing.length ? containing : cands;
      const tierPref = row.area_type === 'county' ? 'county' : 'subcounty';
      const pref = pool.filter((c) => features[c.fi].tier === tierPref);
      const pool2 = pref.length ? pref : pool;
      let best = pool2[0];
      let bestD = Infinity;
      for (const c of pool2) {
        const d = dist2(loc, features[c.fi].pt);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (containing.length || Math.sqrt(bestD) < 1.0) {
        chosen = best;
        how = containing.length ? best.how + '+pip' : best.how + '+nearest';
      }
    }

    const mr: MatchRow = {
      id: row.id,
      country: row.country,
      region: row.region,
      name: row.name,
      area_type: row.area_type,
      customers_affected: row.customers_affected ?? 0,
      matched: Boolean(chosen),
    };

    if (chosen) {
      const fi = chosen.fi;
      const f = features[fi];
      const s = ensure(fi);
      s.matched = true;
      s.customers_out += row.customers_affected ?? 0;
      s.outage_count += row.outages_count ?? 0;
      if (row.customers_served !== null && row.customers_served !== undefined) {
        s.customers_tracked = (s.customers_tracked ?? 0) + row.customers_served;
      }
      for (const u of row.utilities ?? []) if (!s.utilities.includes(u)) s.utilities.push(u);
      if (!s.ids.includes(row.id)) s.ids.push(row.id);
      if (s.id === null) s.id = row.id;
      mr.area_key = polygonKey(f);
      mr.tier = f.tier;
      mr.how = how;

      if (f.tier === 'county') {
        const set = directCountyUtilities.get(fi) ?? new Set<string>();
        for (const u of row.utilities ?? []) set.add(u);
        directCountyUtilities.set(fi, set);
      } else {
        const parents = grid.containing(f.pt, f.country);
        if (parents.length) rollups.push({ countyFi: parents[0], row });
      }
    } else if (loc && row.area_type !== 'county') {
      const parents = grid.containing(loc, row.country);
      if (parents.length) rollups.push({ countyFi: parents[0], row });
    }
    matchRows.push(mr);
  }

  for (const s of stats.values()) {
    s.pct_out =
      s.customers_tracked && s.customers_tracked > 0
        ? Number(((s.customers_out / s.customers_tracked) * 100).toFixed(4))
        : null;
  }

  const rollupByCounty = new Map<number, { customers: number; utils: Set<string> }>();
  for (const r of rollups) {
    const direct = directCountyUtilities.get(r.countyFi);
    const utils = r.row.utilities ?? [];
    if (direct && utils.some((u) => direct.has(u))) continue;
    const e = rollupByCounty.get(r.countyFi) ?? { customers: 0, utils: new Set<string>() };
    e.customers += r.row.customers_affected ?? 0;
    for (const u of utils) e.utils.add(u);
    rollupByCounty.set(r.countyFi, e);
  }
  for (const [fi, e] of rollupByCounty) {
    const s = ensure(fi);
    const base = s.matched ? s.customers_out : 0;
    s.rollup_customers_out = base + e.customers;
    if (!s.matched) {
      for (const u of e.utils) if (!s.utilities.includes(u)) s.utilities.push(u);
    }
  }

  return { stats, rows: matchRows };
}


// ---------------------------------------------------------------------------
// Match report + per-cycle stats
// ---------------------------------------------------------------------------

export interface MatchSummary {
  generated_at: string;
  total_areas: number;
  matched_areas: number;
  total_customers_out: number;
  matched_customers_out: number;
  by_country: Record<
    string,
    {
      areas: number;
      matched_areas: number;
      customers_out: number;
      matched_customers_out: number;
      area_pct: number;
      customers_pct: number;
    }
  >;
  unmatched_examples: Record<string, { id: string; name: string; customers_out: number }[]>;
}

export interface AreasResult {
  statsFile: string;
  matchFile: string;
  bytes: number;
  areasWithOutages: number;
  durationMs: number;
  match: MatchSummary;
}

export function summarizeMatch(rows: MatchRow[], generatedAt: string): MatchSummary {
  const by: MatchSummary['by_country'] = {};
  const unmatched: Record<string, MatchRow[]> = {};
  let ta = 0,
    ma = 0,
    tc = 0,
    mc = 0;
  for (const r of rows) {
    const b = (by[r.country] ??= {
      areas: 0,
      matched_areas: 0,
      customers_out: 0,
      matched_customers_out: 0,
      area_pct: 0,
      customers_pct: 0,
    });
    b.areas++;
    b.customers_out += r.customers_affected;
    ta++;
    tc += r.customers_affected;
    if (r.matched) {
      b.matched_areas++;
      b.matched_customers_out += r.customers_affected;
      ma++;
      mc += r.customers_affected;
    } else {
      (unmatched[r.country] ??= []).push(r);
    }
  }
  const pct = (a: number, b: number) => (b > 0 ? Number(((a / b) * 100).toFixed(1)) : 100);
  for (const b of Object.values(by)) {
    b.area_pct = pct(b.matched_areas, b.areas);
    b.customers_pct = pct(b.matched_customers_out, b.customers_out);
  }
  const examples: MatchSummary['unmatched_examples'] = {};
  for (const [c, list] of Object.entries(unmatched)) {
    examples[c] = list
      .sort((a, b) => b.customers_affected - a.customers_affected)
      .slice(0, 8)
      .map((r) => ({ id: r.id, name: r.name, customers_out: r.customers_affected }));
  }
  return {
    generated_at: generatedAt,
    total_areas: ta,
    matched_areas: ma,
    total_customers_out: tc,
    matched_customers_out: mc,
    by_country: by,
    unmatched_examples: examples,
  };
}

async function atomicWrite(file: string, data: Buffer | string): Promise<void> {
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** Compact per-area stats row: [id, customers_out, customers_tracked, pct_out, outage_count, utilities, rollup_customers_out?] */
export type StatsTuple = [string | null, number, number | null, number | null, number, string, number?];

export async function writeAreasLayer(feed: ConsolidatedFeed, outDir: string): Promise<AreasResult | null> {
  if (process.env.AREAS_LAYER === '0') return null;
  const t0 = Date.now();
  const loaded = await loadBoundaries(outDir);
  if (!loaded) {
    console.log(
      '[areas] boundary artifact not found at ' +
        joinIndexPath(outDir) +
        ' or ' +
        boundariesPath(outDir) +
        '; skipping areas layer (run: npm run areas:build)'
    );
    return null;
  }
  const feats = loaded.artifact.features;
  const rows = feed.by_county ?? [];
  const join = joinAreas(feats, rows);
  const updated = feed.generated_at;
  const match = summarizeMatch(join.rows, updated);

  // Only polygons with something to show are listed; any polygon missing from "stats" has 0 out.
  const stats: Record<string, StatsTuple> = {};
  let withOutages = 0;
  for (const f of feats) {
    const key = polygonKey(f);
    const s = join.stats.get(key);
    if (!s) continue;
    const rollup = f.tier === 'county' ? s.rollup_customers_out : undefined;
    if (!s.matched && !(rollup && rollup > 0)) continue;
    const tuple: StatsTuple = [
      s.id,
      s.customers_out,
      s.customers_tracked,
      s.pct_out,
      s.outage_count,
      s.utilities.join(', '),
    ];
    if (f.tier === 'county') tuple.push(rollup ?? s.customers_out);
    stats[key] = tuple;
    if (s.customers_out > 0 || (rollup ?? 0) > 0) withOutages++;
  }

  await mkdir(outDir, { recursive: true });
  const statsFile = path.join(outDir, AREAS_STATS_FILENAME);
  const body = JSON.stringify({
    generated_at: updated,
    boundaries_built_at: loaded.artifact.built_at,
    attribution: '© OpenStreetMap contributors; utility outage maps aggregated by DisasterDB (poweroutagemap.live)',
    key: 'area_key',
    geometry: 'poweroutage/areas-boundaries.pmtiles',
    fields: ['id', 'customers_out', 'customers_tracked', 'pct_out', 'outage_count', 'utilities', 'rollup_customers_out'],
    default: [null, 0, null, null, 0, '', 0],
    stats,
    match: {
      total_areas: match.total_areas,
      matched_areas: match.matched_areas,
      total_customers_out: match.total_customers_out,
      matched_customers_out: match.matched_customers_out,
    },
  });
  await atomicWrite(statsFile, body);
  const matchFile = path.join(outDir, AREAS_MATCH_FILENAME);
  await atomicWrite(matchFile, JSON.stringify({ ...match, unmatched: join.rows.filter((r) => !r.matched) }, null, 1));

  return {
    statsFile,
    matchFile,
    bytes: Buffer.byteLength(body),
    areasWithOutages: withOutages,
    durationMs: Date.now() - t0,
    match,
  };
}
