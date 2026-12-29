/**
 * Offline build of the static OSM admin boundary artifact used by the areas layer.
 *
 *   npx tsx etl/areas/buildBoundaries.ts [--cache=/tmp/poweroutage-areas-build] [--out=output/.areas] [--only=US,CA]
 *
 * Downloads admin boundary relations (with geometry) from the OpenStreetMap Overpass API,
 * assembles multipolygons, tags each with country + ETL region code, simplifies to two
 * resolutions and writes output/.areas/areas-boundaries.json.gz. Raw Overpass responses are
 * cached so a rebuild does not re-download. See docs/areas-layer.md.
 */
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  assembleMultiPolygon, stitchRings, representativePoint, bboxOfMulti, pointInMulti, simplifyMulti, roundMulti,
  countVertices, type Pos, type MultiPoly,
} from './geom.ts';
import { LEVELS, REGION_LEVELS } from './levels.ts';
import { writeBoundaryPmtiles } from './boundaryTiles.ts';

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const UA = 'DisasterDB-poweroutage-etl/1.0 (areas boundary build; https://poweroutagemap.live)';
export const BOUNDARY_FILE = 'areas-boundaries.json.gz';
/** Slim copy of the artifact (geometry simplified for point-in-polygon only) loaded every cycle. */
export const JOIN_FILE = 'areas-join.json.gz';
const JOIN_TOLERANCE = 0.002;

/** Join index: same features, geometry simplified to ~200 m so the cycle loads little. */
export function makeJoinIndex(artifact: BoundaryArtifact): BoundaryArtifact {
  return {
    ...artifact,
    features: artifact.features.map((f) => {
      let g = roundMulti(simplifyMulti(f.geometry, JOIN_TOLERANCE), 4);
      if (!g.length) g = f.geometry; // tiny polygons: keep full shape
      return { ...f, geometry: g };
    }),
  };
}

/** Simplification tolerance in degrees for the stored geometry of each tier. */
const TOLERANCE = { counties: 0.0008, subcounties: 0.0004 } as const;

interface OsmRel {
  type: string;
  id: number;
  tags?: Record<string, string>;
  members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[];
}

/**
 * Overpass area lookups spill across borders (BC regional districts returned for the US, Alaska
 * boroughs for Canada, French departements for Spain/Italy...). Such a copy has no parent region
 * ("XX-ALL") while the same OSM relation appears under its real country with a region code.
 */
export function dropCrossBorderCopies<T extends { osm_id: number; country: string; region: string }>(features: T[]): T[] {
  const home = new Map<number, Set<string>>();
  for (const f of features) {
    if (f.region.endsWith('-ALL')) continue;
    const set = home.get(f.osm_id) ?? new Set<string>();
    set.add(f.country);
    home.set(f.osm_id, set);
  }
  return features.filter((f) => {
    if (!f.region.endsWith('-ALL')) return true;
    const owners = home.get(f.osm_id);
    if (!owners) return true;
    const foreign = Array.from(owners).some((c) => c !== f.country);
    if (foreign) console.log('[areas-build] cross-border copy: ' + f.country + ' ' + (f as { name?: string }).name);
    return !foreign;
  });
}

export interface BoundaryFeature {
  tier: 'county' | 'subcounty';
  osm_id: number;
  name: string;
  names: string[];
  country: string;
  region: string;
  admin_level: number;
  bbox: [number, number, number, number];
  pt: Pos;
  geometry: MultiPoly;
}

export interface BoundaryArtifact {
  version: 1;
  built_at: string;
  source: string;
  osm_base: string | null;
  attribution: string;
  tolerances: typeof TOLERANCE;
  levels: { country: string; sel: string; counties: number[]; subcounties: number[]; note: string }[];
  features: BoundaryFeature[];
}

function arg(name: string, def: string): string {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : def;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function overpass(q: string): Promise<any> {
  let last: unknown;
  for (let i = 0; i < 8; i++) {
    const ep = ENDPOINTS[i % ENDPOINTS.length];
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: q }).toString(),
        signal: AbortSignal.timeout(900_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      if (typeof d.remark === 'string' && /runtime error/i.test(d.remark)) throw new Error(d.remark);
      return d;
    } catch (err) {
      last = err;
      const wait = 15_000 * (i + 1);
      console.error(`  overpass error (${err instanceof Error ? err.message : err}); retry in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
  throw new Error(`Overpass failed: ${last}`);
}

function areaClause(sel: string): string {
  const [k, v] = sel.split('=');
  // Territories such as PR/VI/GU are tagged admin_level=2 but not always found via area[]; resolving the
  // relation explicitly is reliable for them. Countries keep the area[] lookup.
  if (k === 'ISO3166-1' && ['VI', 'GU', 'PR', 'AS', 'MP'].includes(v)) {
    return `rel["${k}"="${v}"][boundary=administrative];map_to_area->.a;`;
  }
  return `area["${k}"="${v}"]${k === 'ISO3166-1' ? '[admin_level=2]' : ''}->.a;`;
}

async function cached(cacheDir: string, name: string, fn: () => Promise<any>): Promise<any> {
  const file = path.join(cacheDir, name + '.json.gz');
  try {
    const buf = await readFile(file);
    return JSON.parse(gunzipSync(buf).toString('utf8'));
  } catch {
    /* not cached */
  }
  const d = await fn();
  await mkdir(cacheDir, { recursive: true });
  await writeFile(file + '.tmp', gzipSync(Buffer.from(JSON.stringify(d))));
  await rename(file + '.tmp', file);
  await sleep(1500);
  return d;
}

async function fetchRelations(cacheDir: string, sel: string, level: number): Promise<{ elements: OsmRel[]; base: string | null }> {
  const key = `${sel.replace('=', '_')}_L${level}`;
  const idsDoc = await cached(cacheDir, key + '_ids', () =>
    overpass(`[out:json][timeout:600];${areaClause(sel)}rel(area.a)[boundary=administrative][admin_level=${level}];out ids;`)
  );
  const ids: number[] = idsDoc.elements.map((e: OsmRel) => e.id);
  const elements: OsmRel[] = [];
  const CHUNK = 1500;
  if (ids.length <= CHUNK) {
    const d = await cached(cacheDir, key, () =>
      overpass(`[out:json][timeout:900];${areaClause(sel)}rel(area.a)[boundary=administrative][admin_level=${level}];out geom;`)
    );
    elements.push(...d.elements);
  } else {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const d = await cached(cacheDir, `${key}_part${i / CHUNK}`, () =>
        overpass(`[out:json][timeout:900];rel(id:${chunk.join(',')});out geom;`)
      );
      elements.push(...d.elements);
    }
  }
  return { elements, base: idsDoc.osm3s?.timestamp_osm_base ?? null };
}

function relationGeometry(rel: OsmRel): { geom: MultiPoly; unclosed: number } {
  const outerWays: Pos[][] = [];
  const innerWays: Pos[][] = [];
  for (const m of rel.members ?? []) {
    if (m.type !== 'way' || !m.geometry) continue;
    const pts: Pos[] = m.geometry.filter(Boolean).map((p) => [p.lon, p.lat]);
    if (pts.length < 2) continue;
    (m.role === 'inner' ? innerWays : outerWays).push(pts);
  }
  const o = stitchRings(outerWays);
  const i = stitchRings(innerWays);
  return { geom: assembleMultiPolygon(o.rings, i.rings), unclosed: o.unclosed + i.unclosed };
}

function namesOf(tags: Record<string, string>): string[] {
  const out: string[] = [];
  for (const k of ['name', 'name:en', 'official_name', 'short_name', 'alt_name', 'loc_name', 'reg_name', 'name:ja-Latn', 'name:ko-Latn']) {
    const v = tags[k];
    if (!v) continue;
    for (const part of k === 'alt_name' ? v.split(';') : [v]) {
      const t = part.trim();
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

interface RegionPoly {
  code: string;
  geom: MultiPoly;
  bbox: [number, number, number, number];
}

async function main() {
  const cacheDir = arg('cache', '/tmp/poweroutage-areas-build');
  const outDir = arg('out', path.join('output', '.areas'));
  const only = arg('only', '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const t0 = Date.now();
  const features: BoundaryFeature[] = [];
  let osmBase: string | null = null;
  const specs = LEVELS.filter((s) => !only.length || only.includes(s.country));
  const countries = Array.from(new Set(specs.map((s) => s.country)));

  // Parent regions
  const regionsByCountry = new Map<string, RegionPoly[]>();
  for (const c of countries) {
    const list: RegionPoly[] = [];
    for (const lvl of REGION_LEVELS[c] ?? []) {
      const { elements } = await fetchRelations(cacheDir, `ISO3166-1=${c}`, lvl);
      for (const rel of elements) {
        const code = rel.tags?.['ISO3166-2'];
        if (!code || !code.startsWith(c + '-')) continue;
        const { geom } = relationGeometry(rel);
        if (!geom.length) continue;
        list.push({ code, geom, bbox: bboxOfMulti(geom) });
      }
    }
    regionsByCountry.set(c, list);
    console.log(`[areas-build] ${c}: ${list.length} parent regions`);
  }

  const stats: Record<string, { n: number; bad: number }> = {};
  for (const spec of specs) {
    for (const [tier, levels] of [['county', spec.counties], ['subcounty', spec.subcounties]] as const) {
      for (const level of levels) {
        const t = Date.now();
        const { elements, base } = await fetchRelations(cacheDir, spec.sel, level);
        if (base && (!osmBase || base > osmBase)) osmBase = base;
        let n = 0, bad = 0;
        for (const rel of elements) {
          if (rel.type !== 'relation') continue;
          const tags = rel.tags ?? {};
          const names = namesOf(tags);
          if (!names.length) { bad++; continue; }
          const { geom } = relationGeometry(rel);
          if (!geom.length) { bad++; continue; }
          const pt = representativePoint(geom);
          let region = '';
          const parents = regionsByCountry.get(spec.country) ?? [];
          for (const rp of parents) {
            if (pt[0] < rp.bbox[0] || pt[0] > rp.bbox[2] || pt[1] < rp.bbox[1] || pt[1] > rp.bbox[3]) continue;
            if (pointInMulti(pt, rp.geom)) { region = rp.code; break; }
          }
          if (!region) {
            const self = tags['ISO3166-2'];
            region = self && self.startsWith(spec.country + '-') ? self : `${spec.country}-ALL`;
          }
          const simplified = roundMulti(simplifyMulti(geom, TOLERANCE[tier === 'county' ? 'counties' : 'subcounties']), 5);
          if (!simplified.length) { bad++; continue; }
          features.push({
            tier,
            osm_id: rel.id,
            name: names[0],
            names,
            country: spec.country,
            region,
            admin_level: level,
            bbox: bboxOfMulti(simplified).map((v) => Number(v.toFixed(5))) as [number, number, number, number],
            pt: [Number(pt[0].toFixed(5)), Number(pt[1].toFixed(5))],
            geometry: simplified,
          });
          n++;
        }
        const k = `${spec.sel} ${tier} L${level}`;
        stats[k] = { n, bad };
        console.log(`[areas-build] ${k}: ${n} polygons (${bad} skipped) in ${((Date.now() - t) / 1000).toFixed(1)}s`);
      }
    }
  }

  // District of Columbia is a county equivalent mapped at admin_level 4 in OSM.
  if (!only.length || only.includes('US')) {
    const d = await cached(cacheDir, 'ISO3166-2_US-DC_L4', () =>
      overpass('[out:json][timeout:300];rel["ISO3166-2"="US-DC"][boundary=administrative];out geom;')
    );
    for (const rel of d.elements as OsmRel[]) {
      const names = namesOf(rel.tags ?? {});
      const { geom } = relationGeometry(rel);
      if (!names.length || !geom.length) continue;
      const pt = representativePoint(geom);
      const simplified = roundMulti(simplifyMulti(geom, TOLERANCE.counties), 5);
      if (!simplified.length) continue;
      features.push({
        tier: 'county',
        osm_id: rel.id,
        name: names[0],
        names,
        country: 'US',
        region: 'US-DC',
        admin_level: 4,
        bbox: bboxOfMulti(simplified).map((v) => Number(v.toFixed(5))) as [number, number, number, number],
        pt: [Number(pt[0].toFixed(5)), Number(pt[1].toFixed(5))],
        geometry: simplified,
      });
      console.log('[areas-build] US-DC county equivalent: ' + names[0]);
    }
  }

  const beforeSpill = features.length;
  const keptFeatures = dropCrossBorderCopies(features);
  if (keptFeatures.length !== beforeSpill) {
    console.log('[areas-build] dropped ' + (beforeSpill - keptFeatures.length) + ' cross-border copies');
  }
  features.length = 0;
  features.push(...keptFeatures);

  const artifact: BoundaryArtifact = {
    version: 1,
    built_at: new Date().toISOString(),
    source: 'OpenStreetMap via Overpass API (boundary=administrative relations)',
    osm_base: osmBase,
    attribution: '© OpenStreetMap contributors (ODbL)',
    tolerances: TOLERANCE,
    levels: specs,
    features,
  };
  await mkdir(outDir, { recursive: true });
  const json = JSON.stringify(artifact);
  const gz = gzipSync(Buffer.from(json), { level: 9 });
  const file = path.join(outDir, BOUNDARY_FILE);
  await writeFile(file + '.tmp', gz);
  await rename(file + '.tmp', file);
  const joinFile = path.join(outDir, JOIN_FILE);
  const joinGz = gzipSync(Buffer.from(JSON.stringify(makeJoinIndex(artifact))), { level: 9 });
  await writeFile(joinFile + '.tmp', joinGz);
  await rename(joinFile + '.tmp', joinFile);
  console.log('[areas-build] wrote ' + joinFile + ': ' + (joinGz.length / 1e6).toFixed(1) + ' MB (per-cycle join index)');
  if (!process.argv.includes('--no-tiles')) {
    const tt = Date.now();
    const pm = await writeBoundaryPmtiles(artifact, outDir);
    console.log(
      `[areas-build] wrote ${pm.file}: ${pm.tiles} tiles, ${(pm.bytes / 1e6).toFixed(1)} MB (${pm.counties} counties, ${pm.subcounties} subcounties) in ${((Date.now() - tt) / 1000).toFixed(0)}s`
    );
  }
  const verts = features.reduce((s, f) => s + countVertices(f.geometry), 0);
  console.log(
    `[areas-build] wrote ${file}: ${features.length} polygons (${features.filter((f) => f.tier === 'county').length} counties, ` +
      `${features.filter((f) => f.tier === 'subcounty').length} subcounties), ${verts} vertices, json ${(json.length / 1e6).toFixed(1)} MB, gz ${(gz.length / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)}s`
  );
}

const isMain = process.argv[1] && /buildBoundaries\.(ts|js|mts)$/.test(process.argv[1]);
if (isMain) main().catch((err) => {
  console.error('[areas-build] failed:', err);
  process.exit(1);
});