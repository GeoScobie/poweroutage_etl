/**
 * Global municipality enrichment via internal DisasterDB geocoder.
 *
 * Calls https://geocode.disasterdb.com/reverse?lat=...&lon=... on each ETL run
 * for any outage that has a location but no municipality.
 *
 * Response is a GeoJSON FeatureCollection; we extract properties.city (municipality),
 * properties.state, properties.osm_id, etc.
 *
 * Results are cached in memory and persisted to .cache/reverse-geocode-cache.json,
 * keyed by coordinates rounded to 3 decimals (~110 m). Positive matches live 30 days;
 * definitive misses (ocean / unmatched) live 24 hours. Transport errors and non-OK
 * responses are never cached, so a temporary geocoder outage cannot poison the cache.
 *
 * Soft-fails (logs + continues) if the service is unavailable.
 * Simple concurrency limit to avoid hammering the endpoint.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GeoPoint, NormalizedOutage } from '../types.ts';

const GEOCODER_BASE = process.env.DISASTERDB_GEOCODER_URL ?? 'https://geocode.disasterdb.com';
const CONCURRENCY = Number(process.env.GEOCODER_CONCURRENCY || 8);

const CACHE_PATH =
  process.env.REVERSE_GEOCODE_CACHE_PATH ??
  path.resolve(process.cwd(), '.cache/reverse-geocode-cache.json');
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 50_000;
const CACHE_VERSION = 1;

interface ReverseProperties {
  city?: string;
  state?: string;
  country?: string;
  countrycode?: string;
  district?: string;
  county?: string;
  name?: string;
  type?: string;
  osm_id?: number | string;
  osm_type?: string;
  postcode?: string;
  [key: string]: unknown;
}

interface ReverseResponse {
  type?: string;
  features?: Array<{
    properties?: ReverseProperties;
  }>;
}

export interface GeocodeMatch {
  municipality: string;
  municipality_id: string | null;
  municipality_type: string | null;
  census_division: string | null;
  census_division_id: string | null;
}

/** Disk/memory entry. `m: null` is a cached definitive miss. `t` is stored-at epoch ms. */
interface CacheEntry {
  t: number;
  m: GeocodeMatch | null;
}

interface CacheFile {
  version: number;
  entries: Record<string, CacheEntry>;
}

type LookupResult =
  | { kind: 'match'; match: GeocodeMatch }
  | { kind: 'miss' }
  | { kind: 'error' };

const memoryCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<LookupResult>>();
let loadPromise: Promise<void> | null = null;
let dirty = false;

function cacheKey(point: GeoPoint): string {
  return `${point.lat.toFixed(3)},${point.lng.toFixed(3)}`;
}

function isFresh(entry: CacheEntry, now: number): boolean {
  const ttl = entry.m === null ? MISS_TTL_MS : HIT_TTL_MS;
  return now - entry.t < ttl && entry.t <= now + 60_000;
}

function isCacheEntry(value: unknown): value is CacheEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as { t?: unknown; m?: unknown };
  if (typeof v.t !== 'number' || !Number.isFinite(v.t)) return false;
  if (v.m === null) return true;
  if (!v.m || typeof v.m !== 'object') return false;
  return typeof (v.m as GeocodeMatch).municipality === 'string';
}

async function loadCache(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const raw = await readFile(CACHE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as Partial<CacheFile>;
        const entries = parsed?.entries;
        if (!entries || typeof entries !== 'object') return;
        const now = Date.now();
        for (const [key, entry] of Object.entries(entries)) {
          if (isCacheEntry(entry) && isFresh(entry, now)) {
            memoryCache.set(key, entry);
          }
        }
        pruneCache();
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          console.warn(
            `[geocode] could not read cache ${CACHE_PATH}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    })();
  }
  return loadPromise;
}

/** Drop expired entries, then oldest entries until within MAX_ENTRIES. */
function pruneCache(): void {
  const now = Date.now();
  for (const [key, entry] of memoryCache) {
    if (!isFresh(entry, now)) {
      memoryCache.delete(key);
      dirty = true;
    }
  }
  if (memoryCache.size <= MAX_ENTRIES) return;
  const oldestFirst = Array.from(memoryCache.entries()).sort((a, b) => a[1].t - b[1].t);
  const removeCount = memoryCache.size - MAX_ENTRIES;
  for (let i = 0; i < removeCount; i++) {
    memoryCache.delete(oldestFirst[i][0]);
  }
  dirty = true;
}

async function saveCache(): Promise<void> {
  if (!dirty) return;
  pruneCache();
  const payload: CacheFile = {
    version: CACHE_VERSION,
    entries: Object.fromEntries(memoryCache),
  };
  const tmp = `${CACHE_PATH}.tmp.${process.pid}.${Date.now()}`;
  try {
    await mkdir(path.dirname(CACHE_PATH), { recursive: true });
    await writeFile(tmp, JSON.stringify(payload), 'utf8');
    await rename(tmp, CACHE_PATH);
    dirty = false;
  } catch (err) {
    console.warn(
      `[geocode] could not write cache ${CACHE_PATH}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function reverseGeocode(point: GeoPoint): Promise<LookupResult> {
  const url = `${GEOCODER_BASE}/reverse?lat=${encodeURIComponent(point.lat)}&lon=${encodeURIComponent(point.lng)}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { kind: 'error' };

    const data = (await res.json()) as ReverseResponse;
    const props = data.features?.[0]?.properties;
    if (!props) return { kind: 'miss' };

    const municipality = props.city ?? props.district ?? props.name ?? null;
    if (!municipality || typeof municipality !== 'string') return { kind: 'miss' };

    return {
      kind: 'match',
      match: {
        municipality: municipality.trim(),
        municipality_id: props.osm_id != null ? String(props.osm_id) : null,
        municipality_type: props.type ?? null,
        census_division: props.state ?? props.county ?? null,
        census_division_id: null,
      },
    };
  } catch {
    return { kind: 'error' };
  }
}

/**
 * Resolve one rounded coordinate through the cache, coalescing concurrent
 * lookups of the same key into a single geocoder request.
 */
async function lookupCached(
  point: GeoPoint,
  stats: { hits: number; misses: number; fetched: number }
): Promise<GeocodeMatch | null> {
  const key = cacheKey(point);
  const cached = memoryCache.get(key);
  if (cached && isFresh(cached, Date.now())) {
    stats.hits++;
    return cached.m;
  }
  if (cached) {
    memoryCache.delete(key);
    dirty = true;
  }
  stats.misses++;

  let pending = inFlight.get(key);
  if (!pending) {
    pending = reverseGeocode(point).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, pending);
    stats.fetched++;
  }
  const result = await pending;
  if (result.kind === 'error') return null;

  memoryCache.set(key, {
    t: Date.now(),
    m: result.kind === 'match' ? result.match : null,
  });
  dirty = true;
  return result.kind === 'match' ? result.match : null;
}

/**
 * Enrich any outages that lack a municipality by calling the internal
 * DisasterDB reverse geocoder. Mutates outages in place.
 * Works globally — no country filter.
 */
export async function enrichMissingMunicipalities(outages: NormalizedOutage[]): Promise<void> {
  const candidates = outages.filter(
    (o) =>
      o.location &&
      (!o.municipality || o.municipality.trim() === '')
  );
  if (!candidates.length) return;

  await loadCache();

  const stats = { hits: 0, misses: 0, fetched: 0 };
  let enriched = 0;
  let index = 0;

  async function worker() {
    while (index < candidates.length) {
      const i = index++;
      const outage = candidates[i];
      if (!outage.location) continue;

      const match = await lookupCached(outage.location, stats);
      if (match) {
        outage.municipality = match.municipality;
        outage.municipality_id = match.municipality_id;
        outage.municipality_type = match.municipality_type;
        outage.census_division = match.census_division;
        outage.census_division_id = match.census_division_id;
        outage.geocode_source = 'disasterdb';
        enriched++;
      }
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, () => worker());
  await Promise.all(workers);

  await saveCache();

  console.log(
    `[geocode] hits=${stats.hits} misses=${stats.misses} fetched=${stats.fetched} ` +
      `enriched=${enriched}/${candidates.length} cache_entries=${memoryCache.size}`
  );
}

/** @deprecated Use enrichMissingMunicipalities */
export const enrichCanadaMunicipalities = enrichMissingMunicipalities;
