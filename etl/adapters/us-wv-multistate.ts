/**
 * Assign individual outages from multi-state utilities serving West Virginia
 * to the state containing their coordinates.
 * Boundaries: U.S. Census Bureau TIGERweb state boundaries (WGS84).
 */
import { readFileSync } from 'node:fs';
import type { AdapterExtractResult, GeoPoint, OutageAdapter } from '../types.ts';

type Ring = number[][];
type StateBoundary = { region: string; bbox: [number, number, number, number]; rings: Ring[] };

let boundaries: StateBoundary[] | null = null;

function loadBoundaries(): StateBoundary[] {
  if (boundaries) return boundaries;
  const data = JSON.parse(
    readFileSync(new URL('../data/us-wv-neighbor-states.json', import.meta.url), 'utf8')
  ) as Record<string, Ring[]>;
  boundaries = Object.entries(data).map(([state, rings]) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of rings) {
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { region: `US-${state}`, bbox: [minX, minY, maxX, maxY], rings };
  });
  return boundaries;
}

function contains(state: StateBoundary, x: number, y: number): boolean {
  const [minX, minY, maxX, maxY] = state.bbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  let inside = false;
  for (const ring of state.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function boundaryDistance(state: StateBoundary, x: number, y: number): number {
  const scale = Math.cos((y * Math.PI) / 180);
  let best = Infinity;
  for (const ring of state.rings) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - x) * scale;
      const ay = ring[i - 1][1] - y;
      const bx = (ring[i][0] - x) * scale;
      const by = ring[i][1] - y;
      const dx = bx - ax, dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
      const px = ax + t * dx, py = ay + t * dy;
      const d = px * px + py * py;
      if (d < best) best = d;
    }
  }
  return best;
}

export function resolveMultiStateRegion(
  point: GeoPoint | null,
  allowedRegions: readonly string[],
  fallback: string
): string {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return fallback;
  const candidates = loadBoundaries().filter((s) => allowedRegions.includes(s.region));
  for (const state of candidates) {
    if (contains(state, point.lng, point.lat)) return state.region;
  }
  // Simplified boundaries can leave coastal or river-edge points just outside.
  let best = Infinity;
  let result = fallback;
  for (const state of candidates) {
    const d = boundaryDistance(state, point.lng, point.lat);
    if (d < best) {
      best = d;
      result = state.region;
    }
  }
  return best <= 0.05 * 0.05 ? result : fallback;
}

export const WV_MULTISTATE_REGIONS: Readonly<Record<string, readonly string[]>> = {
  'us-wv-appalachianpower': ['US-WV', 'US-VA', 'US-TN', 'US-NC'],
  'us-md-firstenergy': ['US-WV', 'US-MD'],
  'us-va-craigbotetourt': ['US-VA', 'US-WV'],
  'us-va-svec': ['US-VA', 'US-WV'],
};

export function withWestVirginiaStateRegions(adapter: OutageAdapter): OutageAdapter {
  const allowed = WV_MULTISTATE_REGIONS[adapter.meta.utility_id];
  if (!allowed) return adapter;
  const wrapped: OutageAdapter = {
    meta: adapter.meta,
    async fetch(): Promise<AdapterExtractResult> {
      const result = await adapter.fetch();
      const outages = result.outages.map((o) => ({
        ...o,
        region: resolveMultiStateRegion(o.location, allowed, o.region || adapter.meta.region),
      }));
      return { ...result, outages };
    },
  };
  if (adapter.fetchCoverageArea) {
    wrapped.fetchCoverageArea = adapter.fetchCoverageArea.bind(adapter);
  }
  return wrapped;
}
