/**
 * Georgetown Municipal Light Department — official Hometown Grid power outage map
 *
 * Linked from the city's electric utility department to
 * https://www.hometowngrid.com/georgetownsc
 *
 * GET https://www.hometowngrid.com/ht-outage-map-public.php?company=georgetownsc&map_data=1&type=power
 * The public polygon feed does not disclose affected-customer counts.
 * Thin wrapper over the shared HometownGridAdapter (etl/adapters/hometowngrid.ts).
 * Timezone: America/New_York.
 */

import type { AdapterExtractResult, AdapterMetadata, OutageAdapter } from '../types.ts';
import { HometownGridAdapter } from './hometowngrid.ts';

// HIFLD Electric Retail Service Territories, EIA 7128 (returnExtentOnly, WGS84):
// [33.291918, -79.349469, 33.40887, -79.267433]. Eastern edge extended slightly
// to include Georgetown's own published city boundary (-79.2667).
const GEORGETOWN_BBOX: [number, number, number, number] = [33.291918, -79.349469, 33.40887, -79.266];

export class GeorgetownMunicipalLightAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly inner: HometownGridAdapter;

  constructor() {
    this.inner = new HometownGridAdapter({
      utility_id: 'us-sc-georgetown',
      utility_name: 'Georgetown Municipal Light Department',
      country: 'US',
      region: 'US-SC',
      company: 'georgetownsc',
      bbox: GEORGETOWN_BBOX,
      municipality: 'Georgetown',
    });
    this.meta = this.inner.meta;
  }

  fetch(): Promise<AdapterExtractResult> {
    return this.inner.fetch();
  }
}
