/**
 * Pepco's single Kubra feed covers Washington, D.C. and Maryland.
 * Boundary: U.S. Census Bureau TIGERweb state boundaries (WGS84).
 */
import { readFileSync } from 'node:fs';
import type { AdapterCountyArea, AdapterExtractResult, GeoPoint, OutageAdapter } from '../types.ts';

let dcRings: number[][][] | null = null;

// Verified against Pepco's live county report on 2026-12-28.
export const PEPCO_BASELINE_SERVED: Readonly<Record<'US-DC' | 'US-MD', number>> = {
  'US-DC': 324_393,
  'US-MD': 594_081,
};

export function resolvePepcoRegion(point: GeoPoint | null, fallback = 'US-MD'): string {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return fallback;
  dcRings ??= (
    JSON.parse(readFileSync(new URL('../data/us-dc-boundary.json', import.meta.url), 'utf8')) as {
      DC: number[][][];
    }
  ).DC;
  const x = point.lng;
  const y = point.lat;
  let inside = false;
  for (const ring of dcRings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside ? 'US-DC' : 'US-MD';
}

function countyKey(name: string): string {
  return name.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/ county$/, '');
}

export function assignPepcoRegions<
  T extends Pick<AdapterExtractResult, 'outages' | 'county_areas'>,
>(result: T): T {
  const outages = result.outages.map((o) => ({
    ...o,
    region: resolvePepcoRegion(o.location, o.region || 'US-MD'),
  }));
  const areas = result.county_areas ?? [];
  const county_areas: AdapterCountyArea[] = areas.map((area) => {
    const key = countyKey(area.name);
    if (key === 'district of columbia') {
      return { ...area, region: 'US-DC', name: 'District of Columbia' };
    }
    if (key === 'montgomery' || key === "prince george's" || key === 'prince georges') {
      return { ...area, region: 'US-MD' };
    }
    return { ...area, region: resolvePepcoRegion(area.location, area.region || 'US-MD') };
  });
  return {
    ...result,
    outages,
    ...(result.county_areas ? { county_areas } : {}),
  };
}

export function withPepcoStateRegions(adapter: OutageAdapter): OutageAdapter {
  const wrapped: OutageAdapter = {
    meta: adapter.meta,
    async fetch(): Promise<AdapterExtractResult> {
      const result = assignPepcoRegions(await adapter.fetch());
      const areas = result.county_areas ?? [];
      const keys = new Set(areas.map((a) => countyKey(a.name)));
      const complete =
        areas.length === 3 &&
        keys.has('district of columbia') &&
        keys.has('montgomery') &&
        (keys.has("prince george's") || keys.has('prince georges')) &&
        areas.every((a) => typeof a.customers_served === 'number' && Number.isFinite(a.customers_served));
      const served = areas.reduce((n, a) => n + (a.customers_served ?? 0), 0);
      if (
        !complete ||
        (typeof result.customers_served === 'number' && result.customers_served !== served)
      ) {
        // Keep live incidents, but let consolidation use a disjoint baseline split
        // rather than publishing an incomplete or duplicated county breakdown.
        return { ...result, county_areas: [] };
      }
      return result;
    },
  };
  if (adapter.fetchCoverageArea) wrapped.fetchCoverageArea = adapter.fetchCoverageArea.bind(adapter);
  return wrapped;
}

export function pepcoFallbackServed(total: number | null): Record<'US-DC' | 'US-MD', number> {
  if (total === null) return { ...PEPCO_BASELINE_SERVED };
  const baseTotal = PEPCO_BASELINE_SERVED['US-DC'] + PEPCO_BASELINE_SERVED['US-MD'];
  const dc =
    total === baseTotal
      ? PEPCO_BASELINE_SERVED['US-DC']
      : Math.round((total * PEPCO_BASELINE_SERVED['US-DC']) / baseTotal);
  return { 'US-DC': dc, 'US-MD': total - dc };
}
