/**
 * OG&E's single Kubra feed includes both Oklahoma and Arkansas.
 * Assign each outage to the state containing its coordinates.
 * Boundaries: U.S. Census Bureau TIGERweb state boundaries (WGS84).
 */
import { readFileSync } from 'node:fs';
import type { GeoPoint, OutageAdapter } from '../types.ts';

type Ring = number[][];
let boundaries: Record<string, Ring[]> | null = null;

function contains(rings: Ring[], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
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

function distance(rings: Ring[], x: number, y: number): number {
  const scale = Math.cos((y * Math.PI) / 180);
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - x) * scale;
      const ay = ring[i - 1][1] - y;
      const dx = (ring[i][0] - ring[i - 1][0]) * scale;
      const dy = ring[i][1] - ring[i - 1][1];
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
      const px = ax + t * dx;
      const py = ay + t * dy;
      best = Math.min(best, px * px + py * py);
    }
  }
  return best;
}

export function resolveOgeRegion(point: GeoPoint | null, fallback = 'US-OK'): string {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return fallback;
  boundaries ??= JSON.parse(
    readFileSync(new URL('../data/us-ok-ar-states.json', import.meta.url), 'utf8'),
  ) as Record<string, Ring[]>;
  for (const state of ['OK', 'AR']) {
    if (contains(boundaries[state], point.lng, point.lat)) return 'US-' + state;
  }
  const ok = distance(boundaries.OK, point.lng, point.lat);
  const ar = distance(boundaries.AR, point.lng, point.lat);
  if (Math.min(ok, ar) > 0.05 * 0.05) return fallback;
  return ar < ok ? 'US-AR' : 'US-OK';
}

export function withOgeStateRegions(adapter: OutageAdapter): OutageAdapter {
  const wrapped: OutageAdapter = {
    meta: adapter.meta,
    async fetch() {
      const result = await adapter.fetch();
      return {
        ...result,
        outages: result.outages.map((o) => ({
          ...o,
          region: resolveOgeRegion(o.location, o.region || adapter.meta.region),
        })),
        ...(result.county_areas
          ? {
              county_areas: result.county_areas.map((area) => {
                // Kubra reports OG&E totals by state, with names such as "Arkansas County".
                const name = area.name.trim().toLowerCase().replace(/ county$/, '');
                const region = name === 'arkansas' ? 'US-AR'
                  : name === 'oklahoma' ? 'US-OK'
                  : resolveOgeRegion(area.location, area.region);
                return { ...area, region };
              }),
            }
          : {}),
      };
    },
  };
  if (adapter.fetchCoverageArea) wrapped.fetchCoverageArea = adapter.fetchCoverageArea.bind(adapter);
  return wrapped;
}
