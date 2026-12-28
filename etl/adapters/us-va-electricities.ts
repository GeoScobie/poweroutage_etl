/**
 * ElectriCities — Virginia municipalities (Front Royal and Martinsville)
 *
 * Same official DataCapable Area-Mode feed as us-nc-electricities.ts:
 *   https://www.electricities.com/services/emergency-assistance/outage-map/
 *
 * Only Front Royal and Martinsville are included here. North Carolina stays in
 * ElectriCitiesNcAdapter; Danville and Bedford have their own direct adapters.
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
const VA_MUNICIPALITIES: Record<string, { slug: string; bbox: BBox }> = {
  'Front Royal': { slug: 'front-royal', bbox: [38.896784, -78.254, 38.970089, -78.07299] },
  Martinsville: { slug: 'martinsville', bbox: [36.550528, -80.070825, 36.784877, -79.773033] },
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

export class ElectriCitiesVaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-va-electricities',
    utility_name: 'ElectriCities Virginia (Front Royal & Martinsville)',
    country: 'US',
    region: 'US-VA',
    source_platform: 'datacapable-area',
    bbox: [36.550528, -80.070825, 38.970089, -78.07299],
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
      throw new Error('ElectriCities Virginia counts response was not an array');
    }
    if (needRegions) {
      if (!Array.isArray(rawRegions)) {
        throw new Error('ElectriCities Virginia regions response was not an array');
      }
      const regions = new Map<string, { lat: number; lng: number }>();
      for (const item of rawRegions) {
        const r = item?.region;
        const name = cleanText(r?.name);
        if (!name || !Object.prototype.hasOwnProperty.call(VA_MUNICIPALITIES, name)) continue;
        if (r?.type && r.type !== 'MUNICIPALITY') continue;
        if (typeof r?.latitude !== 'number' || typeof r?.longitude !== 'number') continue;
        const [s, w, n, e] = VA_MUNICIPALITIES[name].bbox;
        if (r.latitude < s || r.latitude > n || r.longitude < w || r.longitude > e) continue;
        regions.set(name, {
          lat: Number(r.latitude.toFixed(6)),
          lng: Number(r.longitude.toFixed(6)),
        });
      }
      for (const name of Object.keys(VA_MUNICIPALITIES)) {
        if (!regions.has(name)) {
          throw new Error('ElectriCities Virginia region missing or out of bounds: ' + name);
        }
      }
      this.regions = regions;
      this.regionsFetchedAt = Date.now();
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const item of counts) {
      const name = cleanText(item?.name);
      if (!name || !Object.prototype.hasOwnProperty.call(VA_MUNICIPALITIES, name)) continue;
      if (item.type && item.type !== 'MUNICIPALITY') continue;
      const affected = Number(item.customersAffected);
      if (!Number.isFinite(affected) || affected <= 0) continue;
      const location = this.regions?.get(name);
      if (!location) continue;
      const slug = VA_MUNICIPALITIES[name].slug;
      const id = this.meta.utility_id + ':' + slug;
      if (dedup.has(id)) continue;

      dedup.set(id, {
        id,
        source_outage_id: slug,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-VA',
        municipality: name,
        area: name + ' (ElectriCities VA)',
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
