/**
 * Trenton Municipal Utilities (Trenton, MO) — official Hometown Grid power outage map
 *
 * https://www.hometowngrid.com/trenton loads
 * GET https://www.hometowngrid.com/ht-outage-map-public.php?company=trenton&map_data=1&type=power
 * which emits window.HG_MAP_DATA = { outages: [{ code, url, coordinates }], boundaries: [...] }.
 * The public polygon feed does not disclose affected-customer counts.
 * Thin wrapper over the shared HometownGridAdapter (etl/adapters/hometowngrid.ts).
 * Timezone: America/Chicago.
 */

import type { AdapterExtractResult, AdapterMetadata, OutageAdapter } from '../types.ts';
import { HometownGridAdapter, hometownGridUrl, parseHometownGridPayload } from './hometowngrid.ts';

export const TRENTON_URL = hometownGridUrl('trenton');

// HIFLD Electric Retail Service Territories, EIA 19150 (returnExtentOnly, WGS84):
// [40.058796, -93.630168, 40.106575, -93.570972]. Extended to the city boundary
// published in the Hometown Grid feed itself (north 40.1198, west -93.6374, east -93.5599).
export const TRENTON_BBOX: [number, number, number, number] = [40.058796, -93.6374, 40.1198, -93.5599];

export function parseTrentonPayload(text: string, ingestedAt: string, meta: AdapterMetadata): AdapterExtractResult {
  return parseHometownGridPayload(text, ingestedAt, meta, {
    bbox: TRENTON_BBOX,
    municipality: 'Trenton',
    area: 'Trenton',
  });
}

export class TrentonMunicipalUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly inner: HometownGridAdapter;

  constructor() {
    this.inner = new HometownGridAdapter({
      utility_id: 'us-mo-trenton',
      utility_name: 'Trenton Municipal Utilities',
      country: 'US',
      region: 'US-MO',
      company: 'trenton',
      bbox: TRENTON_BBOX,
      municipality: 'Trenton',
    });
    this.meta = this.inner.meta;
  }

  fetch(): Promise<AdapterExtractResult> {
    return this.inner.fetch();
  }
}
