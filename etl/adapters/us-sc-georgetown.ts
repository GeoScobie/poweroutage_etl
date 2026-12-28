/**
 * Georgetown Municipal Light Department — official Hometown Grid power outage map
 *
 * Linked from the city's electric utility department to
 * https://www.hometowngrid.com/georgetownsc
 *
 * GET https://www.hometowngrid.com/ht-outage-map-public.php?company=georgetownsc&map_data=1&type=power
 * The public polygon feed does not disclose affected-customer counts.
 * Timezone: America/New_York.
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

const GEORGETOWN_URL =
  'https://www.hometowngrid.com/ht-outage-map-public.php?company=georgetownsc&map_data=1&type=power';

// HIFLD Electric Retail Service Territories, EIA 7128 (returnExtentOnly, WGS84):
// [33.291918, -79.349469, 33.40887, -79.267433]. Eastern edge extended slightly
// to include Georgetown's own published city boundary (-79.2667).
const GEORGETOWN_BBOX: [number, number, number, number] = [33.291918, -79.349469, 33.40887, -79.266];

interface HometownOutage {
  code: string;
  coordinates: number[][][];
}

function inside(pt: unknown): pt is [number, number] {
  if (!Array.isArray(pt) || pt.length < 2) return false;
  const [lng, lat] = pt;
  const [s, w, n, e] = GEORGETOWN_BBOX;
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

export class GeorgetownMunicipalLightAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-sc-georgetown',
    utility_name: 'Georgetown Municipal Light Department',
    country: 'US',
    region: 'US-SC',
    source_platform: 'hometowngrid',
    bbox: GEORGETOWN_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const text = await fetchText(GEORGETOWN_URL + '&t=' + Date.now(), {
      timeoutMs: 15_000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!text) throw new Error('Georgetown Municipal Light Department returned an empty response');
    const data = parseHometownGridData(text) as { outages?: unknown } | null;
    if (!data || !Array.isArray(data.outages)) {
      throw new Error('Georgetown Municipal Light Department response lacks an outages array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const raw of data.outages as HometownOutage[]) {
      if (!raw || raw.code == null || !Array.isArray(raw.coordinates)) {
        throw new Error('Georgetown Municipal Light Department returned an invalid outage');
      }
      const code = String(raw.code).trim();
      if (!code) throw new Error('Georgetown Municipal Light Department returned an outage without an ID');
      const rings: number[][][] = [];
      for (const ring of raw.coordinates) {
        if (!Array.isArray(ring) || ring.length < 3 || !ring.every(inside)) {
          throw new Error('Georgetown Municipal Light Department outage has invalid or out-of-bounds coordinates: ' + code);
        }
        const copy = ring.map((pt) => [pt[0], pt[1]]);
        const first = copy[0];
        const last = copy[copy.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) copy.push([...first]);
        rings.push(copy);
      }
      const polygon: GeoPolygon = { type: 'Polygon', coordinates: rings };
      const location = polygonCentroid(polygon);
      if (!location) {
        throw new Error('Georgetown Municipal Light Department outage has no location: ' + code);
      }

      const id = this.meta.utility_id + ':' + code;
      if (dedup.has(id)) continue;
      dedup.set(id, {
        id,
        source_outage_id: code,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-SC',
        municipality: 'Georgetown',
        area: 'Georgetown',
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
}
