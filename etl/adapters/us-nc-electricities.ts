/**
 * ElectriCities of North Carolina — DataCapable Area-Mode Outage Adapter
 *
 * Official DataCapable ("Utilisocial") Area-Mode API powering:
 *   https://www.electricities.com/services/emergency-assistance/outage-map/
 *   https://utilisocial.io/map/?provider=ElectriCities
 *
 * Endpoints:
 *   - Live counts (~7 KB):  GET https://utilisocial.io/datacapable/v2/p/ElectriCities/map/events/count?types=MUNICIPALITY
 *   - Region centroids:     GET https://utilisocial.io/datacapable/v2/p/ElectriCities/map/regions?type=MUNICIPALITY
 *
 * Deduplication:
 *   ElectriCities reports 85 member municipalities across NC, SC, and VA.
 *   This adapter strictly allowlists the 54 net-new North Carolina public-power
 *   members (231,467 HIFLD tracked customers) and excludes:
 *     - 14 NC municipalities already directly covered in etl/registry/us/south.ts
 *       (Apex, Clayton, Concord, Fayetteville PWC, Gastonia, Greenville Utilities,
 *        High Point, Monroe, New Bern, New River Light & Power, Shelby, Statesville,
 *        Wake Forest, Wilson)
 *     - 17 SC and VA member municipalities outside US-NC.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, toIsoUtc } from '../utils/normalize.ts';

const COUNTS_URL =
  'https://utilisocial.io/datacapable/v2/p/ElectriCities/map/events/count?types=MUNICIPALITY';
const REGIONS_URL =
  'https://utilisocial.io/datacapable/v2/p/ElectriCities/map/regions?type=MUNICIPALITY';

const NC_BBOX: [number, number, number, number] = [33.8, -84.35, 36.65, -75.4];
const REGION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * 54 net-new North Carolina ElectriCities member municipalities not covered by
 * dedicated direct adapters in etl/registry/us/south.ts.
 */
const NET_NEW_NC_MUNICIPALITIES = new Set<string>([
  'Albemarle',
  'Ayden',
  'Belhaven',
  'Benson',
  'Bostic',
  'Cherryville',
  'Cornelius',
  'Dallas',
  'Drexel',
  'Edenton',
  'Elizabeth City',
  'Enfield',
  'Farmville',
  'Forest City',
  'Fountain',
  'Fremont',
  'Granite Falls',
  'Hamilton',
  'Hertford',
  'Hobgood',
  'Hookerton',
  'Huntersville',
  'Kings Mountain',
  'Kinston',
  'La Grange',
  'Landis',
  'Laurinburg',
  'Lexington',
  'Lincolnton',
  'Louisburg',
  'Lumberton',
  'Macclesfield',
  'Maiden',
  'Morganton',
  'Newton',
  'Pikeville',
  'Pinetops',
  'Pineville',
  'Red Springs',
  'Robersonville',
  'Rocky Mount',
  'Scotland Neck',
  'Selma',
  'Sharpsburg',
  'Smithfield',
  'Southport',
  'Stantonsburg',
  'Tarboro',
  'Walstonburg',
  'Washington',
  'Waynesville',
  'Western Carolina University',
  'Windsor',
  'Winterville',
]);

interface ElectriCitiesCountItem {
  name?: string | null;
  type?: string | null;
  customersAffected?: number | null;
  customersServed?: number | null;
}

interface ElectriCitiesRegionItem {
  region?: {
    id?: number | null;
    name?: string | null;
    type?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    lastUpdatedDate?: number | null;
  } | null;
}

interface CachedRegionMeta {
  lat: number;
  lng: number;
  lastUpdatedAt: string | null;
}

let regionCache: { map: Map<string, CachedRegionMeta>; fetchedAt: number } | null = null;

async function getRegionCentroids(): Promise<Map<string, CachedRegionMeta>> {
  const now = Date.now();
  if (regionCache && now - regionCache.fetchedAt < REGION_CACHE_TTL_MS) {
    return regionCache.map;
  }
  const raw = await fetchJson<ElectriCitiesRegionItem[]>(REGIONS_URL, { timeoutMs: 25_000 });
  const map = new Map<string, CachedRegionMeta>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const r = item?.region;
      const name = cleanText(r?.name);
      const lat = Number(r?.latitude);
      const lng = Number(r?.longitude);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      map.set(name, {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        lastUpdatedAt: toIsoUtc(r?.lastUpdatedDate),
      });
    }
  }
  regionCache = { map, fetchedAt: now };
  return map;
}

function slugifyMunicipality(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export class ElectriCitiesNcAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-nc-electricities',
    utility_name: 'ElectriCities of North Carolina',
    country: 'US',
    region: 'US-NC',
    source_platform: 'datacapable-area',
    bbox: NC_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [counts, regions] = await Promise.all([
      fetchJson<ElectriCitiesCountItem[]>(COUNTS_URL, { timeoutMs: 15_000 }),
      getRegionCentroids(),
    ]);

    const list = Array.isArray(counts) ? counts : [];
    const [minLat, minLng, maxLat, maxLng] = NC_BBOX;
    const outages: NormalizedOutage[] = [];
    let totalCustomersOut = 0;

    for (const item of list) {
      const name = cleanText(item?.name);
      if (!name || !NET_NEW_NC_MUNICIPALITIES.has(name)) continue;

      const affected = Number(item?.customersAffected);
      if (!Number.isFinite(affected) || affected <= 0) continue;

      const regionMeta = regions.get(name);
      if (!regionMeta) continue;
      if (
        regionMeta.lat < minLat ||
        regionMeta.lat > maxLat ||
        regionMeta.lng < minLng ||
        regionMeta.lng > maxLng
      ) {
        continue;
      }

      const customers = Math.round(affected);
      totalCustomersOut += customers;
      const slug = slugifyMunicipality(name);
      const location: GeoPoint = { lat: regionMeta.lat, lng: regionMeta.lng };

      outages.push({
        id: `${this.meta.utility_id}:${slug}`,
        source_outage_id: slug,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: name,
        area: `${name} (ElectriCities NC)`,
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: regionMeta.lastUpdatedAt ?? ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    return {
      outages,
      customers_served: null,
      customers_affected_reported: totalCustomersOut,
      outages_reported: outages.length,
      source_updated_at: ingestedAt,
    };
  }
}
