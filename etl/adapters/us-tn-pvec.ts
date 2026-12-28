/**
 * Powell Valley Electric Cooperative — official Hometown Grid power outage map
 *
 * https://www.pve.coop/ -> https://outages.pve.coop/ -> https://www.hometowngrid.com/pve
 * Public map data:
 *   GET https://www.hometowngrid.com/ht-outage-map-public.php?company=pve&map_data=1&type=power
 *
 * The public polygon feed does not disclose affected-customer counts, so those
 * remain null rather than being estimated. type=power restricts to electric outages.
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
import { parseHometownGridData } from './hometowngrid.ts';

const PVE_URL =
  'https://www.hometowngrid.com/ht-outage-map-public.php?company=pve&map_data=1&type=power';

// HIFLD Electric Retail Service Territories, EIA 15293 (returnExtentOnly, WGS84)
const PVE_BBOX: [number, number, number, number] = [36.272388, -83.986512, 36.890858, -82.758904];

interface HometownOutage {
  code: string;
  coordinates: number[][][];
}

// Parser promoted to the shared Hometown Grid adapter; re-exported for existing imports.
export { parseHometownGridData } from './hometowngrid.ts';

function inside(pt: unknown): pt is [number, number] {
  if (!Array.isArray(pt) || pt.length < 2) return false;
  const [lng, lat] = pt;
  const [s, w, n, e] = PVE_BBOX;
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

export class PowellValleyElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-tn-pvec',
    utility_name: 'Powell Valley Electric Cooperative',
    country: 'US',
    region: 'US-TN',
    source_platform: 'hometowngrid',
    bbox: PVE_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const text = await fetchText(PVE_URL + '&t=' + Date.now(), {
      timeoutMs: 15_000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!text) throw new Error('Powell Valley Electric returned an empty response');
    const data = parseHometownGridData(text) as { outages?: unknown } | null;
    if (!data || !Array.isArray(data.outages)) {
      throw new Error('Powell Valley Electric response lacks an outages array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const raw of data.outages as HometownOutage[]) {
      if (!raw || raw.code == null || !Array.isArray(raw.coordinates)) continue;
      const code = String(raw.code).trim();
      if (!code) continue;
      const rings: number[][][] = [];
      let valid = true;
      for (const ring of raw.coordinates) {
        if (!Array.isArray(ring) || ring.length < 3 || !ring.every(inside)) {
          valid = false;
          break;
        }
        const copy = ring.map((pt) => [pt[0], pt[1]]);
        const first = copy[0];
        const last = copy[copy.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) copy.push([...first]);
        rings.push(copy);
      }
      if (!valid || rings.length === 0) continue;
      const polygon: GeoPolygon = { type: 'Polygon', coordinates: rings };
      const location = polygonCentroid(polygon);
      if (!location) continue;

      const id = this.meta.utility_id + ':' + code;
      if (dedup.has(id)) continue;

      // The Tennessee-Virginia boundary follows approximately 36.598 N.
      const region = location.lat >= 36.598 ? 'US-VA' : 'US-TN';
      dedup.set(id, {
        id,
        source_outage_id: code,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region,
        municipality: null,
        area: null,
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
