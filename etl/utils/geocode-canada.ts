/**
 * Canada Census Subdivision (CSD) reverse geocoder for municipal enrichment.
 *
 * CSDs are Statistics Canada's official municipal structures (cities, towns, villages,
 * municipal districts, Indian reserves, unorganized territories, etc.).
 *
 * Usage:
 * 1. Download 2021 (or latest) Census Subdivision cartographic boundary file from
 *    Statistics Canada / open.canada.ca.
 * 2. Simplify geometries (e.g. with mapshaper or tippecanoe-like tools) to a reasonable size.
 * 3. Convert to GeoJSON and place at: etl/data/canada-csd-simplified.geojson
 *
 * Expected GeoJSON properties (per feature):
 *   - CSDUID: string (7-digit unique ID)
 *   - CSDNAME: string (municipality name)
 *   - CSDTYPE: string (type code: C=City, T=Town, VL=Village, MD=Municipal District, etc.)
 *   - CDNAME or CDUID: optional parent Census Division
 *
 * If the file is missing, the geocoder is a no-op.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { GeoPoint, NormalizedOutage } from '../types.ts';

interface CsdFeature {
  type: 'Feature';
  properties: {
    CSDUID?: string;
    CSDNAME?: string;
    CSDTYPE?: string;
    CDNAME?: string;
    CDUID?: string;
    [key: string]: unknown;
  };
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

interface CsdCollection {
  type: 'FeatureCollection';
  features: CsdFeature[];
}

export interface CsdMatch {
  municipality: string;
  municipality_id: string | null;
  municipality_type: string | null;
  census_division: string | null;
  census_division_id: string | null;
}

/** Simple ray-casting point-in-polygon for a single ring. */
function pointInRing(point: GeoPoint, ring: number[][]): boolean {
  const { lat, lng } = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Check if point is inside a Polygon or MultiPolygon (uses first ring of first polygon for simplicity). */
function pointInGeometry(point: GeoPoint, geometry: CsdFeature['geometry']): boolean {
  if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates as number[][][];
    if (!rings?.[0]) return false;
    return pointInRing(point, rings[0]);
  }
  if (geometry.type === 'MultiPolygon') {
    const polys = geometry.coordinates as number[][][][];
    for (const poly of polys) {
      if (poly?.[0] && pointInRing(point, poly[0])) return true;
    }
  }
  return false;
}

let cachedFeatures: CsdFeature[] | null = null;
let loadAttempted = false;

async function loadCsdFeatures(): Promise<CsdFeature[]> {
  if (loadAttempted) return cachedFeatures ?? [];
  loadAttempted = true;

  const candidates = [
    path.resolve(process.cwd(), 'etl/data/canada-csd-simplified.geojson'),
    path.resolve(process.cwd(), 'data/canada-csd-simplified.geojson'),
  ];

  for (const filePath of candidates) {
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as CsdCollection;
      if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
        cachedFeatures = parsed.features;
        console.log(`[geocode-canada] Loaded ${cachedFeatures.length} CSD features from ${filePath}`);
        return cachedFeatures;
      }
    } catch {
      // File missing or invalid — try next
    }
  }

  console.log('[geocode-canada] No CSD boundary file found — enrichment disabled. Place simplified GeoJSON at etl/data/canada-csd-simplified.geojson');
  cachedFeatures = [];
  return [];
}

export async function lookupCsd(point: GeoPoint): Promise<CsdMatch | null> {
  const features = await loadCsdFeatures();
  if (!features.length) return null;

  for (const feature of features) {
    if (pointInGeometry(point, feature.geometry)) {
      const p = feature.properties ?? {};
      return {
        municipality: String(p.CSDNAME ?? p.csdname ?? 'Unknown'),
        municipality_id: p.CSDUID ? String(p.CSDUID) : null,
        municipality_type: p.CSDTYPE ? String(p.CSDTYPE) : null,
        census_division: p.CDNAME ? String(p.CDNAME) : null,
        census_division_id: p.CDUID ? String(p.CDUID) : null,
      };
    }
  }
  return null;
}

/**
 * Enrich Canadian outages that lack a municipality by reverse-geocoding their location
 * against Census Subdivision boundaries.
 * Mutates the outages in place.
 */
export async function enrichCanadaMunicipalities(outages: NormalizedOutage[]): Promise<void> {
  const caOutages = outages.filter(
    (o) => o.country === 'CA' && o.location && (!o.municipality || o.municipality.trim() === '')
  );
  if (!caOutages.length) return;

  const features = await loadCsdFeatures();
  if (!features.length) return;

  let enriched = 0;
  for (const outage of caOutages) {
    const match = await lookupCsd(outage.location!);
    if (match) {
      outage.municipality = match.municipality;
      outage.municipality_id = match.municipality_id;
      outage.municipality_type = match.municipality_type;
      outage.census_division = match.census_division;
      outage.census_division_id = match.census_division_id;
      outage.geocode_source = 'csd_lookup';
      enriched++;
    }
  }

  if (enriched > 0) {
    console.log(`[geocode-canada] Enriched ${enriched} Canadian outages with CSD municipality`);
  }
}
