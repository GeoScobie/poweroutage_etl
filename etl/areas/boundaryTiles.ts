/**
 * Static geometry PMTiles for the areas layer (built offline together with the boundary artifact).
 * Layers "counties" (z4-10) and "subcounties" (z8-12) with identity properties only; live stats are
 * joined by the app through feature-state keyed by "area_key" (see docs/areas-layer.md).
 */

import { writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { zxyToTileId } from 'pmtiles';
import { assembleArchive, type BuiltTile } from '../sinks/pmtiles.ts';
import { simplifyMulti, roundMulti, type MultiPoly } from './geom.ts';
import { areaKey } from './names.ts';
import type { BoundaryArtifact, BoundaryFeature } from './buildBoundaries.ts';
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
  const tiles = new Map<number, { layers: Record<string, unknown> }>();
  for (const [tier, layerName] of [
    ['county', 'counties'],
    ['subcounty', 'subcounties'],
  ] as const) {
    const zooms = tier === 'county' ? TIER_ZOOMS.counties : TIER_ZOOMS.subcounties;
    const all = byTier[tier];
    for (let z = zooms.min; z <= zooms.max; z++) {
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
      const cands = new Set<string>();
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
          for (let y = y0; y <= y1; y++) for (let x = 0; x < n; x++) cands.add(x + '/' + y);
          continue;
        }
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cands.add(x + '/' + y);
      }
      for (const k of cands) {
        const [x, y] = k.split('/').map(Number);
        const tile = idx.getTile(z, x, y);
        if (!tile || !tile.features || tile.features.length === 0) continue;
        const tid = zxyToTileId(z, x, y);
        const e = tiles.get(tid) ?? { layers: {} };
        e.layers[layerName] = tile;
        tiles.set(tid, e);
      }
      console.log('[areas-build] ' + layerName + ' z' + z + ': ' + cands.size + ' candidate tiles');
    }
  }
  const tileList: BuiltTile[] = [];
  for (const [tid, e] of tiles) {
    tileList.push({
      tileId: tid,
      data: vtpbf.fromGeojsonVt(e.layers as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0], { version: 2, extent: EXTENT }),
    });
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
  const { archive, tileCount } = assembleArchive(tileList, metadata, bounds, [0, 20], 2);
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, AREAS_BOUNDARIES_PMTILES);
  await writeFile(file + '.tmp', archive);
  await rename(file + '.tmp', file);
  return { file, bytes: archive.length, tiles: tileCount, counties: byTier.county.length, subcounties: byTier.subcounty.length };
}

/**
 * Copy the static boundary tiles from <outDir>/.areas/ into <outDir>/ when they are new or changed,
 * so the Bunny publisher (which uploads from <outDir>) picks them up. Returns a log message or null.
 */
export async function syncBoundaryTiles(outDir: string): Promise<string | null> {
  const { copyFile, stat } = await import('node:fs/promises');
  const src = process.env.AREAS_BOUNDARIES_PMTILES || path.join(outDir, '.areas', AREAS_BOUNDARIES_PMTILES);
  const dst = path.join(outDir, AREAS_BOUNDARIES_PMTILES);
  let s;
  try {
    s = await stat(src);
  } catch {
    return null;
  }
  try {
    const d = await stat(dst);
    if (d.size === s.size && d.mtimeMs >= s.mtimeMs) return null;
  } catch {
    /* missing */
  }
  await mkdir(outDir, { recursive: true });
  await copyFile(src, dst);
  return `staged ${AREAS_BOUNDARIES_PMTILES} (${s.size} bytes) for publishing`;
}
