/**
 * Static geometry PMTiles for the areas layer (built offline together with the boundary artifact).
 * Layers "counties" (z4-10) and "subcounties" (z8-12) with identity properties only; live stats are
 * joined by the app through feature-state keyed by "area_key" (see docs/areas-layer.md).
 */

import { writeFile, rename, mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { zxyToTileId } from 'pmtiles';
import { gzipSync } from 'node:zlib';
import { assembleArchive, type BuiltTile } from '../sinks/pmtiles.ts';
import { simplifyMulti, roundMulti, type MultiPoly } from './geom.ts';
import { areaKey } from './names.ts';
import type { BoundaryArtifact, BoundaryFeature } from './buildBoundaries.ts';
import {
  copyStaticManifest, fingerprint, matchingManifest, sameFingerprint, statOrNull, writeJsonAtomic, writeStaticManifest,
  type FileFingerprint,
} from '../sinks/staticFiles.ts';
import { polygonKey, TIER_ZOOMS } from './areasPmtiles.ts';

export const AREAS_BOUNDARIES_PMTILES = 'areas-boundaries.pmtiles';
const EXTENT = 4096;
const BUFFER = 64;

export function zoomTolerance(z: number): number {
  if (z <= 4) return 0.04;
  if (z <= 5) return 0.02;
  if (z <= 6) return 0.01;
  if (z <= 7) return 0.005;
  if (z <= 8) return 0.0025;
  if (z <= 9) return 0.0012;
  if (z <= 10) return 0.0006;
  return 0;
}

export function staticProperties(f: BoundaryFeature): Record<string, string | number> {
  return {
    area_key: polygonKey(f),
    id: f.country + ':' + f.region + ':' + areaKey(f.name),
    name: f.name,
    country: f.country,
    region: f.region,
    admin_level: f.admin_level,
    tier: f.tier,
    osm_id: f.osm_id,
  };
}

function lonLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const clamped = Math.max(-85.0511287798, Math.min(85.0511287798, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n };
}

export async function writeBoundaryPmtiles(
  artifact: BoundaryArtifact,
  outDir: string
): Promise<{ file: string; bytes: number; tiles: number; counties: number; subcounties: number }> {
  type TF = { type: 'Feature'; geometry: { type: 'MultiPolygon'; coordinates: MultiPoly }; properties: Record<string, string | number> };
  const byTier: Record<'county' | 'subcounty', TF[]> = { county: [], subcounty: [] };
  for (const f of artifact.features) {
    byTier[f.tier].push({
      type: 'Feature',
      geometry: { type: 'MultiPolygon', coordinates: f.geometry },
      properties: staticProperties(f),
    });
  }
  // Process one zoom at a time and keep only gzip-compressed tiles, so peak memory stays modest
  // for ~140k polygons (the previous all-zooms-in-memory approach was OOM-killed).
  // Tiles are spooled to a temp dir as they are built so the ~500k tiles of a world build are not
  // all held on the heap at once.
  const spool = await mkdtemp(path.join(tmpdir(), 'areas-tiles-'));
  const spooled: { tileId: number; file: string }[] = [];
  const zMin = Math.min(TIER_ZOOMS.counties.min, TIER_ZOOMS.subcounties.min);
  const zMax = Math.max(TIER_ZOOMS.counties.max, TIER_ZOOMS.subcounties.max);
  for (let z = zMin; z <= zMax; z++) {
    const tiles = new Map<number, { layers: Record<string, unknown> }>();
    for (const [tier, layerName] of [
      ['county', 'counties'],
      ['subcounty', 'subcounties'],
    ] as const) {
      const zooms = tier === 'county' ? TIER_ZOOMS.counties : TIER_ZOOMS.subcounties;
      if (z < zooms.min || z > zooms.max) continue;
      const all = byTier[tier];
      const tol = zoomTolerance(z);
      const zFeats =
        tol > 0
          ? all
              .map((f) => ({
                ...f,
                geometry: { type: 'MultiPolygon' as const, coordinates: roundMulti(simplifyMulti(f.geometry.coordinates, tol), 5) },
              }))
              .filter((f) => f.geometry.coordinates.length > 0)
          : all;
      if (!zFeats.length) continue;
      const idx = geojsonvt({ type: 'FeatureCollection', features: zFeats } as any, {
        maxZoom: z,
        indexMaxZoom: z,
        indexMaxPoints: 0,
        tolerance: 0,
        extent: EXTENT,
        buffer: BUFFER,
      });
      const n = 2 ** z;
      const cands = new Set<number>();
      const pad = BUFFER / EXTENT;
      for (const f of zFeats) {
        let a = 180, b = 90, c = -180, d = -90;
        for (const poly of f.geometry.coordinates)
          for (const p of poly[0]) {
            if (p[0] < a) a = p[0];
            if (p[1] < b) b = p[1];
            if (p[0] > c) c = p[0];
            if (p[1] > d) d = p[1];
          }
        const tl = lonLatToTile(a, d, z);
        const br = lonLatToTile(c, b, z);
        const x0 = Math.max(0, Math.floor(tl.x - pad));
        const x1 = Math.min(n - 1, Math.floor(br.x + pad));
        const y0 = Math.max(0, Math.floor(tl.y - pad));
        const y1 = Math.min(n - 1, Math.floor(br.y + pad));
        if (c - a > 180) {
          for (let y = y0; y <= y1; y++) for (let x = 0; x < n; x++) cands.add(x * n + y);
          continue;
        }
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cands.add(x * n + y);
      }
      let kept = 0;
      for (const k of cands) {
        const x = Math.floor(k / n);
        const y = k % n;
        const tile = idx.getTile(z, x, y);
        if (!tile || !tile.features || tile.features.length === 0) continue;
        const tid = zxyToTileId(z, x, y);
        const e = tiles.get(tid) ?? { layers: {} };
        e.layers[layerName] = tile;
        tiles.set(tid, e);
        kept++;
      }
      console.log('[areas-build] ' + layerName + ' z' + z + ': ' + kept + ' tiles (' + cands.size + ' candidates)');
    }
    for (const [tid, e] of tiles) {
      const raw = vtpbf.fromGeojsonVt(e.layers as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0], {
        version: 2,
        extent: EXTENT,
      });
      const tf = path.join(spool, String(tid) + '.pbf');
      await writeFile(tf, gzipSync(raw));
      spooled.push({ tileId: tid, file: tf });
    }
    tiles.clear();
  }
  let bounds: [number, number, number, number] = [-180, -85, 180, 85];
  if (artifact.features.length) {
    bounds = [180, 90, -180, -90];
    for (const f of artifact.features) {
      bounds[0] = Math.min(bounds[0], f.bbox[0]);
      bounds[1] = Math.min(bounds[1], f.bbox[1]);
      bounds[2] = Math.max(bounds[2], f.bbox[2]);
      bounds[3] = Math.max(bounds[3], f.bbox[3]);
    }
  }
  const fields = {
    area_key: 'String',
    id: 'String',
    name: 'String',
    country: 'String',
    region: 'String',
    admin_level: 'Number',
    tier: 'String',
    osm_id: 'Number',
  };
  const metadata = {
    name: 'Power Outage Area Boundaries',
    description:
      'Static OSM admin boundary polygons for the county and sub-county outage choropleth. Join live stats from outages-areas.json by area_key.',
    version: '1',
    type: 'overlay',
    format: 'pbf',
    built_at: artifact.built_at,
    osm_base: artifact.osm_base,
    attribution: '© OpenStreetMap contributors',
    minzoom: TIER_ZOOMS.counties.min,
    maxzoom: TIER_ZOOMS.subcounties.max,
    bounds,
    center: [0, 20, 2],
    vector_layers: [
      { id: 'counties', description: 'County-level admin polygons', minzoom: TIER_ZOOMS.counties.min, maxzoom: TIER_ZOOMS.counties.max, fields },
      { id: 'subcounties', description: 'Sub-county admin polygons', minzoom: TIER_ZOOMS.subcounties.min, maxzoom: TIER_ZOOMS.subcounties.max, fields },
    ],
    tilestats: {
      layerCount: 2,
      layers: [
        { layer: 'counties', geometry: 'Polygon', count: byTier.county.length },
        { layer: 'subcounties', geometry: 'Polygon', count: byTier.subcounty.length },
      ],
    },
  };
  const tileList: BuiltTile[] = [];
  for (const s of spooled) tileList.push({ tileId: s.tileId, data: await readFile(s.file) });
  await rm(spool, { recursive: true, force: true });
  const { archive, tileCount } = assembleArchive(tileList, metadata, bounds, [0, 20], 2, true);
  tileList.length = 0;
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, AREAS_BOUNDARIES_PMTILES);
  await writeFile(file + '.tmp', archive);
  await rename(file + '.tmp', file);
  await writeStaticManifest(file, archive, artifact.built_at);
  return { file, bytes: archive.length, tiles: tileCount, counties: byTier.county.length, subcounties: byTier.subcounty.length };
}

interface SyncState {
  src: string;
  source: FileFingerprint;
  destination: FileFingerprint;
}

/**
 * Copy the static boundary tiles from <outDir>/.areas/ into <outDir>/ when they are new or changed,
 * so the Bunny publisher (which uploads from <outDir>) picks them up. Returns a log message or null.
 * Unchanged cycles only stat the files and read a small state file; the tiles are not read.
 */
export async function syncBoundaryTiles(outDir: string): Promise<string | null> {
  const { copyFile } = await import('node:fs/promises');
  const src = process.env.AREAS_BOUNDARIES_PMTILES || path.join(outDir, '.areas', AREAS_BOUNDARIES_PMTILES);
  const dst = path.join(outDir, AREAS_BOUNDARIES_PMTILES);
  let s;
  try {
    s = await statOrNull(src);
  } catch {
    return null;
  }
  if (!s) return null;
  if (path.resolve(src) === path.resolve(dst)) return null;
  const d = await statOrNull(dst).catch(() => null);
  const source = fingerprint(s);
  const destination = d ? fingerprint(d) : null;
  const statePath = path.join(outDir, '.state', 'areas-boundaries-sync.json');
  let state: SyncState | null = null;
  try {
    state = JSON.parse(await readFile(statePath, 'utf8')) as SyncState;
  } catch {
    /* first sync, or state removed */
  }
  if (
    state && state.src === path.resolve(src) &&
    sameFingerprint(state.source, source) && sameFingerprint(state.destination, destination)
  ) return null;

  const manifest = await matchingManifest(src, source);
  await mkdir(outDir, { recursive: true });

  // Adopt tiles staged by an earlier version, or a completed copy interrupted before its state was saved.
  if (d && destination) {
    const destManifest = await matchingManifest(dst, destination);
    const legacy = !state && !manifest && d.size === s.size && d.mtimeMs >= s.mtimeMs;
    const sameBuild = Boolean(
      manifest && destManifest && manifest.sha256 === destManifest.sha256 && manifest.built_at === destManifest.built_at
    );
    if (legacy || sameBuild) {
      await writeJsonAtomic(statePath, { src: path.resolve(src), source, destination } satisfies SyncState);
      return null;
    }
  }

  const tmp = dst + '.tmp.' + process.pid;
  try {
    await copyFile(src, tmp);
    const after = await statOrNull(src);
    if (!after || !sameFingerprint(source, fingerprint(after))) {
      throw new Error('boundary tiles changed while staging; retrying on the next cycle');
    }
    await rename(tmp, dst);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  const copied = await statOrNull(dst);
  if (!copied) throw new Error('staged boundary tiles disappeared');
  // A concurrent build may have written the manifest just after the first read.
  await copyStaticManifest(manifest ?? (await matchingManifest(src, source)), dst);
  await writeJsonAtomic(statePath, {
    src: path.resolve(src),
    source,
    destination: fingerprint(copied),
  } satisfies SyncState);
  return `staged ${AREAS_BOUNDARIES_PMTILES} (${s.size} bytes) for publishing`;
}
