/**
 * ElectriCities — South Carolina municipalities
 *
 * Same official DataCapable Area-Mode feed as us-nc-electricities.ts:
 *   https://www.electricities.com/services/emergency-assistance/outage-map/
 *
 * Only the seven municipalities listed below are included. Greer, Easley, Laurens CPW, Rock Hill, Gaffney, and City of Newberry have their
 * own direct adapters. They and every other non-allowlisted municipality are excluded.
 * Timezone: America/New_York.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText } from '../utils/normalize.ts';

const COUNTS_URL =
  'https://utilisocial.io/datacapable/v2/p/ElectriCities/map/events/count?types=MUNICIPALITY';
const REGIONS_URL =
  'https://utilisocial.io/datacapable/v2/p/ElectriCities/map/regions?type=MUNICIPALITY';

type BBox = [number, number, number, number];

// HIFLD Electric Retail Service Territories (returnExtentOnly, WGS84)
const SC_MUNICIPALITIES: Record<string, { slug: string; bbox: BBox }> = {
  Camden: { slug: 'camden', bbox: [34.217079, -80.645802, 34.306509, -80.529202] }, // EIA 2890
  Union: { slug: 'union', bbox: [34.688316, -81.688953, 34.760718, -81.577004] }, // EIA 19431
  Bennettsville: { slug: 'bennettsville', bbox: [34.580305, -79.728935, 34.676664, -79.652175] }, // EIA 1566
  // HIFLD EIA 3804 ends at 34.493218; the official ElectriCities Clinton
  // polygon extends to 34.522621 and its published point is at 34.518366.
  Clinton: { slug: 'clinton', bbox: [34.4056, -81.918705, 34.522621, -81.802571] }, // EIA 3804
  Abbeville: { slug: 'abbeville', bbox: [34.156819, -82.406603, 34.203107, -82.346083] }, // EIA 34
  Bamberg: { slug: 'bamberg', bbox: [33.278621, -81.05286, 33.321868, -81.005468] }, // EIA 1170
  Westminster: { slug: 'westminster', bbox: [34.649141, -83.114582, 34.683213, -83.069686] }, // EIA 20490
};

interface CountItem {
  name?: string | null;
  type?: string | null;
  customersAffected?: number | null;
}

interface RegionItem {
  region?: {
    name?: string | null;
    type?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  } | null;
}

export class ElectriCitiesScAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-sc-electricities',
    utility_name: 'ElectriCities South Carolina (7 municipalities)',
    country: 'US',
    region: 'US-SC',
    source_platform: 'datacapable-area',
    bbox: [33.278621, -83.114582, 34.760718, -79.652175],
  };

  private regions: Map<string, { lat: number; lng: number }> | null = null;
  private regionsFetchedAt = 0;

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const needRegions =
      !this.regions || Date.now() - this.regionsFetchedAt >= 24 * 60 * 60 * 1000;

    const [counts, rawRegions] = await Promise.all([
      fetchJson<CountItem[]>(COUNTS_URL, { timeoutMs: 15_000 }),
      needRegions
        ? fetchJson<RegionItem[]>(REGIONS_URL, { timeoutMs: 25_000 })
        : Promise.resolve(null),
    ]);

    if (!Array.isArray(counts)) {
      throw new Error('ElectriCities South Carolina counts response was not an array');
    }
    if (needRegions) {
      if (!Array.isArray(rawRegions)) {
        throw new Error('ElectriCities South Carolina regions response was not an array');
      }
      const regions = new Map<string, { lat: number; lng: number }>();
      for (const item of rawRegions) {
        const r = item?.region;
        const name = cleanText(r?.name);
        if (!name || !Object.prototype.hasOwnProperty.call(SC_MUNICIPALITIES, name)) continue;
        if (r?.type && r.type !== 'MUNICIPALITY') continue;
        if (typeof r?.latitude !== 'number' || typeof r?.longitude !== 'number') continue;
        const [s, w, n, e] = SC_MUNICIPALITIES[name].bbox;
        if (r.latitude < s || r.latitude > n || r.longitude < w || r.longitude > e) continue;
        regions.set(name, {
          lat: Number(r.latitude.toFixed(6)),
          lng: Number(r.longitude.toFixed(6)),
        });
      }
      for (const name of Object.keys(SC_MUNICIPALITIES)) {
        if (!regions.has(name)) {
          throw new Error('ElectriCities South Carolina region missing or out of bounds: ' + name);
        }
      }
      this.regions = regions;
      this.regionsFetchedAt = Date.now();
    }

    const reported = new Set(
      counts
        .filter((item) => !item?.type || item.type === 'MUNICIPALITY')
        .map((item) => cleanText(item?.name)),
    );
    for (const name of Object.keys(SC_MUNICIPALITIES)) {
      if (!reported.has(name)) {
        throw new Error('ElectriCities South Carolina counts missing municipality: ' + name);
      }
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const item of counts) {
      const name = cleanText(item?.name);
      if (!name || !Object.prototype.hasOwnProperty.call(SC_MUNICIPALITIES, name)) continue;
      if (item.type && item.type !== 'MUNICIPALITY') continue;
      const affected = Number(item.customersAffected);
      if (!Number.isFinite(affected) || affected <= 0) continue;
      const location = this.regions?.get(name);
      if (!location) continue;
      const slug = SC_MUNICIPALITIES[name].slug;
      const id = this.meta.utility_id + ':' + slug;
      if (dedup.has(id)) continue;

      dedup.set(id, {
        id,
        source_outage_id: slug,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-SC',
        municipality: name,
        area: name + ' (ElectriCities SC)',
        outage_type: 'unplanned',
        customers_affected: Math.round(affected),
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        // Region geometry timestamps are static; the counts are fetched live.
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { ...location },
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      outages,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
      source_updated_at: ingestedAt,
    };
  }
}
