/**
 * Changes PMTiles: last-24h change events (new outages / restorations) as a point layer.
 *
 * Writes <outDir>/changes-24h.pmtiles every cycle (full rebuild, atomic temp + rename), including
 * when there are no events (valid empty archive), so the published file never goes stale.
 *
 * IMPORTANT: this writer never calls writePmtiles(), which always writes outages-latest.pmtiles.
 * The previous implementation did, which overwrote outages-latest.pmtiles with change points
 * (observed live on 2026-12-29: both CDN files were byte-identical change tiles).
 *
 * Source: <outDir>/changes-24h.json (schema unchanged). Each event is placed at the centroid of
 * its county/municipality (level "county") or region (level "region"):
 *   1. current run's summary geometry (by_county[].location / by_region[].location)
 *   2. persisted centroid index <outDir>/.state/change-area-centroids.json, which remembers every
 *      area location seen in earlier runs (areas drop out of by_county once fully restored)
 *   3. optional forward geocode of the area name with the shared DisasterDB Photon geocoder
 *      (same service the pipeline already uses for reverse geocoding), cached in the index,
 *      bounded per run; disable with CHANGES_GEOCODE=0
 *   4. region centroid (getRegionCentroid) as a last resort, flagged location_precision="region"
 * Events that still have no location are left out and counted in the log line.
 *
 * Layer "changes", zooms 0-12, with |delta| tiering so low zooms only show larger changes.
 * Archive assembly (PMTiles v3) is shared with pmtiles.ts.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { zxyToTileId } from 'pmtiles';
import type { ConsolidatedFeed } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';
import { assembleArchive, type BuiltTile } from './pmtiles.ts';
import { buildAreaUtilityIndex } from './changeUtilities.ts';
import { getRegionCentroid, getRegionName } from '../registry/customers-tracked.ts';

export const CHANGES_PMTILES_FILENAME = 'changes-24h.pmtiles';
export const CHANGES_LAYER_NAME = 'changes';
export const CHANGES_MIN_ZOOM = 0;
export const CHANGES_MAX_ZOOM = 12;

/** Minimum |delta| (customers) for an event to appear at zoom z. */
export function minAbsDeltaForZoom(z: number): number {
  if (z <= 2) return 1000;
  if (z <= 4) return 250;
  if (z <= 6) return 100;
  return 0;
}

const EXTENT = 4096;
const BUFFER = 64;
const MAX_LAT = 85.0511287798;
const INDEX_FILE = path.join('.state', 'change-area-centroids.json');
const GEOCODE_MAX_PER_RUN = Number(process.env.CHANGES_GEOCODE_MAX_PER_RUN || 400);
const GEOCODE_CONCURRENCY = 6;
const GEOCODE_TIMEOUT_MS = 5000;
const GEOCODE_MISS_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const INDEX_RETAIN_MS = 30 * 24 * 60 * 60 * 1000;

type Precision = 'area' | 'area_cached' | 'geocoded' | 'region';

interface LatLng {
  lat: number;
  lng: number;
}

interface IndexEntry {
  lat?: number;
  lng?: number;
  precision?: 'area' | 'geocoded';
  seen: string;
  geocode_miss_at?: string;
}

interface CentroidIndex {
  version: 1;
  areas: Record<string, IndexEntry>;
}

export interface ChangesPmtilesResult {
  file: string;
  events: number;
  points: number;
  located: number;
  unlocated: number;
  byPrecision: Record<Precision, number>;
  tiles: number;
  bytes: number;
  geocoded: number;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function atomicWrite(file: string, data: string | Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, data);
  await rename(tmp, file);
}

function validPoint(p: LatLng | null | undefined): p is LatLng {
  return (
    !!p &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lng) <= 180 &&
    !(p.lat === 0 && p.lng === 0)
  );
}

/** Accent-insensitive normalization for matching area names. */
export function normalizeAreaKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(county|parish|borough|municipality|city of)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function areaKey(e: ChangeEventLike): string {
  if (e.level === 'region') return 'region:' + e.id;
  return 'county:' + e.id;
}

function clampLat(lat: number): number {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

function lonLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const sin = Math.sin((clampLat(lat) * Math.PI) / 180);
  const x = ((lng + 180) / 360) * n;
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
  return { x, y };
}

// ---------------------------------------------------------------------------
// Forward geocode (optional fallback for areas never seen with a location)
// ---------------------------------------------------------------------------

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: { name?: string; countrycode?: string; osm_key?: string };
}

async function geocodeArea(e: ChangeEventLike): Promise<LatLng | null> {
  const base = (process.env.DISASTERDB_GEOCODER_URL ?? 'https://geocode.disasterdb.com').replace(/\/+$/, '');
  const region = e.region || (e.level === 'region' ? e.id : '');
  const regionName = region ? getRegionName(region).replace(/\s*\(.*\)\s*$/, '') : '';
  const q =
    regionName && !/ALL$/i.test(region) && e.level !== 'region' ? e.name + ', ' + regionName : e.name;
  const url = base + '/api?' + new URLSearchParams({ q, limit: '5' }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  const want = new Set<string>([normalizeAreaKey(e.name)]);
  if (e.level === 'county') {
    const parts = e.id.split(':');
    if (parts.length >= 3) want.add(normalizeAreaKey(parts.slice(2).join(':')));
  }
  for (const f of data.features ?? []) {
    const p = f.properties ?? {};
    if (e.country && p.countrycode && p.countrycode.toUpperCase() !== e.country.toUpperCase()) continue;
    if (p.osm_key && p.osm_key !== 'place' && p.osm_key !== 'boundary') continue;
    if (!want.has(normalizeAreaKey(p.name ?? ''))) continue;
    const c = f.geometry?.coordinates;
    if (!c) continue;
    const pt = { lat: c[1], lng: c[0] };
    if (validPoint(pt)) return pt;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

export async function writeChangesGeoJson(
  feed: ConsolidatedFeed,
  outDir: string
): Promise<ChangesPmtilesResult | null> {
  try {
    const rawEvents = await readJson<ChangeEventLike[]>(path.join(outDir, 'changes-24h.json'));
    const events = Array.isArray(rawEvents) ? rawEvents : [];
    const nowMs = Date.parse(feed.generated_at) || Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const countyNow = new Map<string, { loc: LatLng | null; customers: number; utilities: string[] }>();
    for (const c of feed.by_county ?? []) {
      countyNow.set(c.id, {
        loc: validPoint(c.location) ? c.location : null,
        customers: c.customers_affected,
        utilities: c.utilities ?? [],
      });
    }
    const regionNow = new Map<string, { loc: LatLng | null; customers: number }>();
    for (const r of feed.by_region ?? []) {
      const loc = validPoint(r.location) ? r.location : getRegionCentroid(r.region);
      regionNow.set(r.region, { loc: validPoint(loc) ? loc : null, customers: r.customers_affected });
    }

    const indexPath = path.join(outDir, INDEX_FILE);
    const loaded = await readJson<CentroidIndex>(indexPath);
    const index: CentroidIndex =
      loaded && loaded.version === 1 && loaded.areas && typeof loaded.areas === 'object'
        ? loaded
        : { version: 1, areas: {} };
    for (const [id, c] of countyNow) {
      if (c.loc) index.areas['county:' + id] = { lat: c.loc.lat, lng: c.loc.lng, precision: 'area', seen: nowIso };
    }
    for (const [id, r] of regionNow) {
      if (r.loc) index.areas['region:' + id] = { lat: r.loc.lat, lng: r.loc.lng, precision: 'area', seen: nowIso };
    }

    const resolved: Array<{ e: ChangeEventLike; loc: LatLng | null; precision: Precision | null }> = [];
    const needGeocode = new Map<string, ChangeEventLike>();
    for (const e of events) {
      if (!e || typeof e.delta !== 'number' || typeof e.id !== 'string') continue;
      const key = areaKey(e);
      let loc: LatLng | null = null;
      let precision: Precision | null = null;
      const cur = e.level === 'region' ? regionNow.get(e.id)?.loc : countyNow.get(e.id)?.loc;
      if (validPoint(cur)) {
        loc = cur;
        precision = 'area';
      } else {
        const cached = index.areas[key];
        if (cached && validPoint({ lat: cached.lat as number, lng: cached.lng as number })) {
          loc = { lat: cached.lat as number, lng: cached.lng as number };
          precision = cached.precision === 'geocoded' ? 'geocoded' : 'area_cached';
        }
      }
      if (!loc) {
        const cached = index.areas[key];
        const missAt = cached?.geocode_miss_at ? Date.parse(cached.geocode_miss_at) : NaN;
        if (!Number.isFinite(missAt) || nowMs - missAt > GEOCODE_MISS_RETRY_MS) needGeocode.set(key, e);
      }
      resolved.push({ e, loc, precision });
    }

    let geocoded = 0;
    const geocodeEnabled = (process.env.CHANGES_GEOCODE ?? '1') !== '0';
    if (geocodeEnabled && needGeocode.size > 0) {
      const todo = Array.from(needGeocode.entries()).slice(0, Math.max(0, GEOCODE_MAX_PER_RUN));
      const found = new Map<string, LatLng | null>();
      let transportErrors = 0;
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(GEOCODE_CONCURRENCY, todo.length) }, async () => {
          while (cursor < todo.length) {
            const [key, e] = todo[cursor++];
            try {
              found.set(key, await geocodeArea(e));
            } catch {
              transportErrors++;
            }
          }
        })
      );
      for (const [key, pt] of found) {
        if (pt) {
          index.areas[key] = { lat: pt.lat, lng: pt.lng, precision: 'geocoded', seen: nowIso };
          geocoded++;
        } else {
          index.areas[key] = {
            ...(index.areas[key] ?? {}),
            seen: index.areas[key]?.seen ?? nowIso,
            geocode_miss_at: nowIso,
          };
        }
      }
      if (transportErrors) {
        console.warn('[changes-pmtiles] geocoder unavailable for ' + transportErrors + ' lookup(s); will retry next run');
      }
      for (const r of resolved) {
        if (r.loc) continue;
        const pt = found.get(areaKey(r.e));
        if (pt) {
          r.loc = pt;
          r.precision = 'geocoded';
        }
      }
    }

    for (const r of resolved) {
      if (r.loc) continue;
      const region = r.e.level === 'region' ? r.e.id : r.e.region;
      const rc = region ? regionNow.get(region)?.loc ?? getRegionCentroid(region) : null;
      if (validPoint(rc)) {
        r.loc = rc;
        r.precision = 'region';
      }
    }

    const byPrecision: Record<Precision, number> = { area: 0, area_cached: 0, geocoded: 0, region: 0 };
    type Feat = {
      type: 'Feature';
      geometry: { type: 'Point'; coordinates: [number, number] };
      properties: Record<string, string | number>;
      absDelta: number;
    };
    const features: Feat[] = [];
    // Fallback only for events written before utility_ids existed.
    const fallbackIndex = resolved.some((r) => !Array.isArray(r.e.utility_ids))
      ? buildAreaUtilityIndex(feed)
      : null;
    for (const r of resolved) {
      if (!r.loc || !r.precision) continue;
      byPrecision[r.precision]++;
      const e = r.e;
      const county = e.level === 'county' ? countyNow.get(e.id) : undefined;
      const region = e.level === 'region' ? regionNow.get(e.id) : undefined;
      // County missing from the current summary means it has no active outages now.
      const customersOut = county ? county.customers : region ? region.customers : e.level === 'county' ? 0 : null;
      const tsMs = Date.parse(e.ts);
      const props: Record<string, string | number> = {
        type: e.type,
        delta: e.delta,
        abs_delta: Math.abs(e.delta),
        ts: e.ts,
        age_minutes: Number.isFinite(tsMs) ? Math.max(0, Math.round((nowMs - tsMs) / 60000)) : 0,
        level: e.level,
        id: e.id,
        name: e.name ?? '',
        region: e.region ?? (e.level === 'region' ? e.id : ''),
        country: e.country ?? '',
        location_precision: r.precision,
      };
      if (customersOut !== null && customersOut !== undefined) props.customers_out = customersOut;
      if (county && county.utilities.length) props.utilities = county.utilities.join(', ');
      // MVT properties are scalar: encode utility ids as a comma-separated string (no spaces).
      let utilityIds = Array.isArray(e.utility_ids) ? e.utility_ids : null;
      if (!utilityIds && fallbackIndex) {
        if (e.level === 'region') {
          const rk = 'region:' + (e.country ?? '') + ':' + e.id;
          utilityIds = [...(fallbackIndex.regions.get(rk) ?? fallbackIndex.regionReporting.get(rk) ?? [])];
        } else {
          utilityIds = [...(fallbackIndex.counties.get('county:' + e.id) ?? [])];
        }
      }
      props.utility_ids = (utilityIds ?? []).join(',');
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [Number(r.loc.lng.toFixed(5)), Number(r.loc.lat.toFixed(5))],
        },
        properties: props,
        absDelta: Math.abs(e.delta),
      });
    }

    let bounds: [number, number, number, number] = [-180, -85, 180, 85];
    let center: [number, number] = [0, 0];
    let centerZoom = 0;
    if (features.length) {
      let minLng = 180, maxLng = -180, minLat = 90, maxLat = -90;
      for (const f of features) {
        const [lng, lat] = f.geometry.coordinates;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      bounds = [minLng, minLat, maxLng, maxLat];
      center = [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
      const span = Math.max(maxLng - minLng, maxLat - minLat);
      centerZoom = Math.max(0, Math.min(CHANGES_MAX_ZOOM, span > 0 ? Math.floor(Math.log2(360 / span)) : 6));
    }

    const tileList: BuiltTile[] = [];
    for (let z = CHANGES_MIN_ZOOM; z <= CHANGES_MAX_ZOOM; z++) {
      const minDelta = minAbsDeltaForZoom(z);
      const zFeatures = features.filter((f) => f.absDelta >= minDelta);
      if (!zFeatures.length) continue;
      const idx = geojsonvt(
        { type: 'FeatureCollection', features: zFeatures.map(({ absDelta, ...f }) => f) },
        { maxZoom: z, indexMaxZoom: z, indexMaxPoints: 0, tolerance: 0, extent: EXTENT, buffer: BUFFER }
      );
      const edge = BUFFER / EXTENT;
      const candidates = new Set<string>();
      const n = 2 ** z;
      for (const f of zFeatures) {
        const [lng, lat] = f.geometry.coordinates;
        const { x: fx, y: fy } = lonLatToTile(lng, lat, z);
        const tx = Math.min(n - 1, Math.max(0, Math.floor(fx)));
        const ty = Math.min(n - 1, Math.max(0, Math.floor(fy)));
        const dxs = [0];
        const dys = [0];
        if (fx - tx < edge) dxs.push(-1);
        if (tx + 1 - fx < edge) dxs.push(1);
        if (fy - ty < edge) dys.push(-1);
        if (ty + 1 - fy < edge) dys.push(1);
        for (const dx of dxs) {
          for (const dy of dys) {
            const x = tx + dx;
            const y = ty + dy;
            if (x < 0 || y < 0 || x >= n || y >= n) continue;
            candidates.add(x + '/' + y);
          }
        }
      }
      for (const key of candidates) {
        const [x, y] = key.split('/').map(Number);
        const tile = idx.getTile(z, x, y);
        if (!tile || !tile.features || tile.features.length === 0) continue;
        const layers = { [CHANGES_LAYER_NAME]: tile } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0];
        tileList.push({ tileId: zxyToTileId(z, x, y), data: vtpbf.fromGeojsonVt(layers, { version: 2, extent: EXTENT }) });
      }
    }

    const metadata = {
      name: 'Power Outage Changes (24h)',
      description:
        'New-outage and restoration events from the last 24 hours, one point per event at the county/area or region centroid. Rebuilt every ETL cycle.',
      version: '2',
      type: 'overlay',
      format: 'pbf',
      generated_at: feed.generated_at,
      attribution: 'Utility outage maps; aggregated by DisasterDB (poweroutagemap.live)',
      minzoom: CHANGES_MIN_ZOOM,
      maxzoom: CHANGES_MAX_ZOOM,
      zoom_min_abs_delta: Object.fromEntries(
        Array.from({ length: CHANGES_MAX_ZOOM + 1 }, (_, z) => [z, minAbsDeltaForZoom(z)])
      ),
      bounds,
      center: [center[0], center[1], centerZoom],
      vector_layers: [
        {
          id: CHANGES_LAYER_NAME,
          description:
            'Change events (type=new|restored). utility_ids is a comma-separated string of utility_id values; split on "," to decode.',
          minzoom: CHANGES_MIN_ZOOM,
          maxzoom: CHANGES_MAX_ZOOM,
          fields: {
            type: 'String',
            delta: 'Number',
            abs_delta: 'Number',
            customers_out: 'Number',
            ts: 'String',
            age_minutes: 'Number',
            level: 'String',
            id: 'String',
            name: 'String',
            region: 'String',
            country: 'String',
            utilities: 'String',
            utility_ids: 'String',
            location_precision: 'String',
          },
        },
      ],
      tilestats: {
        layerCount: 1,
        layers: [{ layer: CHANGES_LAYER_NAME, geometry: 'Point', count: features.length }],
      },
    };

    const { archive, tileCount } = assembleArchive(tileList, metadata, bounds, center, centerZoom);
    const file = path.join(outDir, CHANGES_PMTILES_FILENAME);
    await atomicWrite(file, archive);

    for (const [k, v] of Object.entries(index.areas)) {
      const seen = Date.parse(v.seen);
      if (Number.isFinite(seen) && nowMs - seen > INDEX_RETAIN_MS) delete index.areas[k];
    }
    try {
      await atomicWrite(indexPath, JSON.stringify(index));
    } catch (err) {
      console.error('[changes-pmtiles] could not write centroid index:', err instanceof Error ? err.message : err);
    }

    const located = features.length;
    const unlocated = resolved.length - located;
    const pct = resolved.length ? ((located / resolved.length) * 100).toFixed(1) : '100.0';
    console.log(
      '[changes-pmtiles] wrote ' + located + '/' + resolved.length + ' events located (' + pct + '%: area=' +
        byPrecision.area + ', cached=' + byPrecision.area_cached + ', geocoded=' + byPrecision.geocoded +
        ', region=' + byPrecision.region + '; unlocated=' + unlocated + '; new geocodes=' + geocoded + ') ' +
        tileCount + ' tiles, ' + archive.length + ' bytes -> ' + file
    );
    return {
      file,
      events: resolved.length,
      points: located,
      located,
      unlocated,
      byPrecision,
      tiles: tileCount,
      bytes: archive.length,
      geocoded,
    };
  } catch (err) {
    console.error('[changes-pmtiles] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
