/**
 * Global municipality enrichment via internal DisasterDB geocoder.
 *
 * Calls https://geocode.disasterdb.com/reverse?lat=...&lon=... on each ETL run
 * for any outage that has a location but no municipality.
 *
 * Response is a GeoJSON FeatureCollection; we extract properties.city (municipality),
 * properties.state, properties.osm_id, etc.
 *
 * Soft-fails (logs + continues) if the service is unavailable.
 * Simple concurrency limit to avoid hammering the endpoint.
 */

import type { GeoPoint, NormalizedOutage } from '../types.ts';

const GEOCODER_BASE = process.env.DISASTERDB_GEOCODER_URL ?? 'https://geocode.disasterdb.com';
const CONCURRENCY = Number(process.env.GEOCODER_CONCURRENCY || 8);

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

async function reverseGeocode(point: GeoPoint): Promise<GeocodeMatch | null> {
  const url = `${GEOCODER_BASE}/reverse?lat=${encodeURIComponent(point.lat)}&lon=${encodeURIComponent(point.lng)}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;

    const data = (await res.json()) as ReverseResponse;
    const props = data.features?.[0]?.properties;
    if (!props) return null;

    const municipality = props.city ?? props.district ?? props.name ?? null;
    if (!municipality || typeof municipality !== 'string') return null;

    return {
      municipality: municipality.trim(),
      municipality_id: props.osm_id != null ? String(props.osm_id) : null,
      municipality_type: props.type ?? null,
      census_division: props.state ?? props.county ?? null,
      census_division_id: null,
    };
  } catch {
    return null;
  }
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

  let enriched = 0;
  let index = 0;

  async function worker() {
    while (index < candidates.length) {
      const i = index++;
      const outage = candidates[i];
      if (!outage.location) continue;

      const match = await reverseGeocode(outage.location);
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

  if (enriched > 0) {
    console.log(`[geocode] Enriched ${enriched}/${candidates.length} outages (global) via DisasterDB geocoder`);
  }
}

/** @deprecated Use enrichMissingMunicipalities */
export const enrichCanadaMunicipalities = enrichMissingMunicipalities;
