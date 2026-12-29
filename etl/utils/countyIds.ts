/**
 * Shared ids for by_county summaries, county change events and live outage area_id.
 * Shape: "<country>:<region>:<normalized name>", e.g. "US:US-CA:altadena".
 */
import type { AdapterCountyArea, GeoPolygon, NormalizedOutage } from '../types.ts';
import { pointInPoly, type Poly, type Pos } from '../areas/geom.ts';

export function normalizeCountyKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(county|parish|borough|municipality|city of)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Official adapter county/municipality name, normalized as published. */
export function countyAreaId(country: string, region: string, name: string): string | null {
  const norm = normalizeCountyKey(name);
  return norm ? `${country}:${region}:${norm}` : null;
}

/** Some feeds concatenate localities with commas + counts: "CRANBOURNE (2108), CLYDE (68)". */
export function primaryLocality(name: string | null | undefined): string {
  const raw = name?.trim();
  if (!raw) return '';
  return raw
    .split(',')[0]
    .replace(/\s*\(\d+\)\s*$/, '')
    .trim();
}

/** Id built from an outage's municipality (or the given locality/area name). */
export function outageAreaId(
  o: Pick<NormalizedOutage, 'country' | 'region' | 'municipality'>,
  name: string | null | undefined = o.municipality
): string | null {
  const primary = primaryLocality(name);
  return primary ? countyAreaId(o.country, o.region, primary) : null;
}

interface SnapshotAreas {
  utility_id: string;
  status: string;
  county_areas?: AdapterCountyArea[];
}

interface OfficialArea {
  id: string;
  polygon: Poly | null;
  name: string;
  box?: [number, number, number, number];
}

const regionKey = (utility: string, country: string, region: string) =>
  JSON.stringify([utility, country, region]);

function contains(a: OfficialArea, lat: number, lng: number): boolean {
  if (!a.polygon?.length) return false;
  if (!a.box) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of a.polygon[0] ?? []) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    a.box = [minX, minY, maxX, maxY];
  }
  const [minX, minY, maxX, maxY] = a.box;
  if (lng < minX || lng > maxX || lat < minY || lat > maxY) return false;
  return pointInPoly([lng, lat] as Pos, a.polygon);
}

function asPoly(p: GeoPolygon | null | undefined): Poly | null {
  return p && Array.isArray(p.coordinates) && p.coordinates.length ? (p.coordinates as Poly) : null;
}

/**
 * Assign area_id to every outage in place. Every assigned id is a current by_county id.
 * Utilities that report their own county tables (e.g. Kubra) are linked to those tables:
 * by name first, then by containment in the reported county polygon, then to the only
 * official area the utility reports in that region. No nearest-point guessing.
 */
export function assignOutageAreaIds(
  snapshots: SnapshotAreas[],
  outages: NormalizedOutage[],
  counties: ReadonlyArray<{ id: string }>
): void {
  const known = new Set(counties.map((c) => c.id));
  const officialUtilities = new Set(
    snapshots.filter((s) => (s.county_areas?.length ?? 0) > 0).map((s) => s.utility_id)
  );
  const official = new Map<string, Map<string, OfficialArea>>();
  for (const s of snapshots) {
    if (s.status === 'error' || !s.county_areas?.length) continue;
    for (const a of s.county_areas) {
      const id = countyAreaId(a.country, a.region, a.name);
      if (!id || !known.has(id)) continue;
      const k = regionKey(s.utility_id, a.country, a.region);
      let m = official.get(k);
      if (!m) official.set(k, (m = new Map()));
      const old = m.get(id);
      if (!old) m.set(id, { id, name: a.name, polygon: asPoly(a.polygon) });
      else if (!old.polygon && a.polygon) old.polygon = asPoly(a.polygon);
    }
  }

  for (const o of outages) {
    const muni = outageAreaId(o);
    const area = outageAreaId(o, o.area ?? null);
    let id: string | null = null;

    if (!officialUtilities.has(o.utility_id)) {
      if (muni && known.has(muni)) id = muni;
      else if (!primaryLocality(o.municipality) && area && known.has(area)) id = area;
    } else {
      const own = official.get(regionKey(o.utility_id, o.country, o.region));
      if (own?.size) {
        const metaCounty = typeof o.metadata?.county === 'string' ? o.metadata.county : null;
        const candidates = [
          muni,
          area,
          o.municipality ? countyAreaId(o.country, o.region, o.municipality) : null,
          o.area ? countyAreaId(o.country, o.region, o.area) : null,
          metaCounty ? countyAreaId(o.country, o.region, metaCounty) : null,
          o.census_division ? countyAreaId(o.country, o.region, o.census_division) : null,
        ];
        // Most specific names win; census divisions can name a broader county.
        id = candidates.find((c) => c && own.has(c)) ?? null;

        if (!id && o.location && Number.isFinite(o.location.lat) && Number.isFinite(o.location.lng)) {
          const hits: string[] = [];
          for (const a of own.values()) {
            if (contains(a, o.location.lat, o.location.lng)) hits.push(a.id);
          }
          if (hits.length === 1) id = hits[0];
        }
        if (!id && own.size === 1) id = own.keys().next().value ?? null;
      }
      if (!id) {
        id = [muni, area].find((c) => c && known.has(c)) ?? null;
      }
    }

    if (id) o.area_id = id;
    else delete o.area_id;
  }
}
