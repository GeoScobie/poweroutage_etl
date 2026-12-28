/**
 * Trenton Municipal Utilities (Trenton, MO) — official Hometown Grid power outage map
 *
 * https://www.hometowngrid.com/trenton loads
 * GET https://www.hometowngrid.com/ht-outage-map-public.php?company=trenton&map_data=1&type=power
 * which emits window.HG_MAP_DATA = { outages: [{ code, url, coordinates }], boundaries: [...] }.
 * The public polygon feed does not disclose affected-customer counts.
 * Reuses parseHometownGridData from the Powell Valley / Georgetown Hometown Grid adapters.
 * Timezone: America/Chicago.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchText } from '../utils/http.ts';
import { parseHometownGridData } from './us-tn-pvec.ts';

export const TRENTON_URL =
  'https://www.hometowngrid.com/ht-outage-map-public.php?company=trenton&map_data=1&type=power';

// HIFLD Electric Retail Service Territories, EIA 19150 (returnExtentOnly, WGS84):
// [40.058796, -93.630168, 40.106575, -93.570972]. Extended to the city boundary
// published in the Hometown Grid feed itself (north 40.1198, west -93.6374, east -93.5599).
export const TRENTON_BBOX: [number, number, number, number] = [40.058796, -93.6374, 40.1198, -93.5599];

interface HometownOutage {
  code: string;
  coordinates: number[][][];
}

function inside(pt: unknown): pt is [number, number] {
  if (!Array.isArray(pt) || pt.length < 2) return false;
  const [lng, lat] = pt;
  const [s, w, n, e] = TRENTON_BBOX;
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= s &&
    lat <= n &&
    lng >= w &&
    lng <= e
  );
}

export function parseTrentonPayload(text: string, ingestedAt: string, meta: AdapterMetadata): AdapterExtractResult {
  const data = parseHometownGridData(text) as { outages?: unknown } | null;
  if (!data || !Array.isArray(data.outages)) {
    throw new Error('Trenton Municipal Utilities response lacks an outages array');
  }

  const dedup = new Map<string, NormalizedOutage>();
  for (const raw of data.outages as HometownOutage[]) {
    if (!raw || raw.code == null || !Array.isArray(raw.coordinates)) {
      throw new Error('Trenton Municipal Utilities returned an invalid outage');
    }
    const code = String(raw.code).trim();
    if (!code) throw new Error('Trenton Municipal Utilities returned an outage without an ID');
    const rings: number[][][] = [];
    for (const ring of raw.coordinates) {
      if (!Array.isArray(ring) || ring.length < 3 || !ring.every(inside)) {
        throw new Error('Trenton Municipal Utilities outage has invalid or out-of-bounds coordinates: ' + code);
      }
      const copy = ring.map((pt) => [pt[0], pt[1]]);
      const first = copy[0];
      const last = copy[copy.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) copy.push([...first]);
      rings.push(copy);
    }
    const polygon: GeoPolygon = { type: 'Polygon', coordinates: rings };
    const location = polygonCentroid(polygon);
    if (!location) throw new Error('Trenton Municipal Utilities outage has no location: ' + code);

    const id = meta.utility_id + ':' + code;
    if (dedup.has(id)) continue;
    dedup.set(id, {
      id,
      source_outage_id: code,
      utility_id: meta.utility_id,
      utility_name: meta.utility_name,
      source_platform: meta.source_platform,
      country: 'US',
      region: 'US-MO',
      municipality: 'Trenton',
      area: 'Trenton',
      outage_type: 'unplanned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: null,
      etr: null,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon,
    });
  }

  const outages = Array.from(dedup.values());
  return {
    outages,
    customers_served: null,
    customers_affected_reported: outages.length === 0 ? 0 : null,
    outages_reported: outages.length,
    source_updated_at: ingestedAt,
  };
}

export class TrentonMunicipalUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-mo-trenton',
    utility_name: 'Trenton Municipal Utilities',
    country: 'US',
    region: 'US-MO',
    source_platform: 'hometowngrid',
    bbox: TRENTON_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const text = await fetchText(TRENTON_URL + '&t=' + Date.now(), {
      timeoutMs: 15_000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!text) throw new Error('Trenton Municipal Utilities returned an empty response');
    return parseTrentonPayload(text, ingestedAt, this.meta);
  }
}
