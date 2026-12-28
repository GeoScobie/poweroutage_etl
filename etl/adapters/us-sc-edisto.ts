/**
 * Reusable adapter for South Carolina utilities that host their own
 * /outages/details county CMS endpoint on the utility's own domain.
 *
 * Edisto Electric Cooperative:
 *   POST https://outages.edistoelectric.com/outages/details
 *   Header: X-Requested-With: XMLHttpRequest
 *
 * Only DetailsByCountyAlpha is read. The other tables in the response are
 * alternate sort orders of the same data and must not be added to the totals.
 * There is no fallback to any trade-association aggregator.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';

type BBox = [number, number, number, number];

export interface CmsCounty extends GeoPoint {
  fips: string;
}

// US Census Bureau TIGERweb county centroids (WGS84).
export const SC_COUNTIES: Record<string, CmsCounty> = {
  Abbeville: { fips: '45001', lat: 34.222570, lng: -82.459353 },
  Aiken: { fips: '45003', lat: 33.544182, lng: -81.634913 },
  Allendale: { fips: '45005', lat: 32.988058, lng: -81.358184 },
  Anderson: { fips: '45007', lat: 34.519187, lng: -82.637828 },
  Bamberg: { fips: '45009', lat: 33.214728, lng: -81.054177 },
  Barnwell: { fips: '45011', lat: 33.266041, lng: -81.435127 },
  Beaufort: { fips: '45013', lat: 32.356897, lng: -80.692302 },
  Berkeley: { fips: '45015', lat: 33.197040, lng: -79.952060 },
  Calhoun: { fips: '45017', lat: 33.674857, lng: -80.780107 },
  Charleston: { fips: '45019', lat: 32.826615, lng: -79.894030 },
  Cherokee: { fips: '45021', lat: 35.048094, lng: -81.620506 },
  Chester: { fips: '45023', lat: 34.692172, lng: -81.159665 },
  Chesterfield: { fips: '45025', lat: 34.639749, lng: -80.158608 },
  Clarendon: { fips: '45027', lat: 33.665731, lng: -80.216622 },
  Colleton: { fips: '45029', lat: 32.843419, lng: -80.649491 },
  Darlington: { fips: '45031', lat: 34.332474, lng: -79.957784 },
  Dillon: { fips: '45033', lat: 34.391568, lng: -79.378847 },
  Dorchester: { fips: '45035', lat: 33.079272, lng: -80.406453 },
  Edgefield: { fips: '45037', lat: 33.772157, lng: -81.966442 },
  Fairfield: { fips: '45039', lat: 34.395115, lng: -81.121173 },
  Florence: { fips: '45041', lat: 34.024383, lng: -79.702836 },
  Georgetown: { fips: '45043', lat: 33.415355, lng: -79.299613 },
  Greenville: { fips: '45045', lat: 34.893692, lng: -82.370441 },
  Greenwood: { fips: '45047', lat: 34.153616, lng: -82.125855 },
  Hampton: { fips: '45049', lat: 32.776239, lng: -81.140801 },
  Horry: { fips: '45051', lat: 33.904352, lng: -78.976041 },
  Jasper: { fips: '45053', lat: 32.420299, lng: -81.022026 },
  Kershaw: { fips: '45055', lat: 34.338695, lng: -80.590366 },
  Lancaster: { fips: '45057', lat: 34.686597, lng: -80.705376 },
  Laurens: { fips: '45059', lat: 34.483333, lng: -82.005612 },
  Lee: { fips: '45061', lat: 34.163233, lng: -80.254441 },
  Lexington: { fips: '45063', lat: 33.902187, lng: -81.271892 },
  McCormick: { fips: '45065', lat: 33.899419, lng: -82.309773 },
  Marion: { fips: '45067', lat: 34.079845, lng: -79.362468 },
  Marlboro: { fips: '45069', lat: 34.601931, lng: -79.678610 },
  Newberry: { fips: '45071', lat: 34.289759, lng: -81.600109 },
  Oconee: { fips: '45073', lat: 34.753358, lng: -83.065908 },
  Orangeburg: { fips: '45075', lat: 33.439164, lng: -80.799966 },
  Pickens: { fips: '45077', lat: 34.887244, lng: -82.725280 },
  Richland: { fips: '45079', lat: 34.021772, lng: -80.902777 },
  Saluda: { fips: '45081', lat: 34.005936, lng: -81.726616 },
  Spartanburg: { fips: '45083', lat: 34.930713, lng: -81.990650 },
  Sumter: { fips: '45085', lat: 33.916171, lng: -80.382382 },
  Union: { fips: '45087', lat: 34.689446, lng: -81.619061 },
  Williamsburg: { fips: '45089', lat: 33.619862, lng: -79.727762 },
  York: { fips: '45091', lat: 34.974896, lng: -81.184380 },
};

export interface EcscUtilityCmsConfig {
  utility_id: string;
  utility_name: string;
  country: 'US';
  region: string;
  /** Base URL of the individual utility's own outage portal. */
  baseUrl: string;
  bbox: BBox;
  timezone?: string;
  /** Override county locations, keyed by county name without "County". */
  countyLocations?: Record<string, GeoPoint>;
  counties?: Record<string, CmsCounty>;
}

function assertDirectUrl(url: URL): void {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Unsupported utility CMS protocol: ' + url.protocol);
  }
  if (host === 'ecsc.org' || host.endsWith('.ecsc.org')) {
    throw new Error('Utility CMS adapter requires a direct individual utility domain');
  }
}

function decodeHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, code: string) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function countyKey(name: string): string {
  return name.toLowerCase().replace(/\s+county$/, '').replace(/[^a-z0-9]/g, '');
}

function parseCount(value: string, utility: string, county: string): number {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) {
    throw new Error(utility + ' returned an invalid count for ' + county + ': ' + value);
  }
  return Number(value.replace(/,/g, ''));
}

function inBox(p: GeoPoint, b: BBox): boolean {
  return (
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= b[0] &&
    p.lat <= b[2] &&
    p.lng >= b[1] &&
    p.lng <= b[3]
  );
}

export class EcscUtilityCmsAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  readonly timezone: string;
  readonly endpoint: string;
  private readonly config: EcscUtilityCmsConfig;

  constructor(config: EcscUtilityCmsConfig) {
    const url = new URL('/outages/details', config.baseUrl);
    assertDirectUrl(url);
    this.config = config;
    this.endpoint = url.toString();
    this.timezone = config.timezone ?? 'America/New_York';
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'utility-cms-county',
      bbox: config.bbox,
    };
  }

  parse(payload: unknown, ingestedAt = new Date().toISOString()): AdapterExtractResult {
    const utility = this.meta.utility_name;
    const html =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>).DetailsByCountyAlpha
        : null;
    if (typeof html !== 'string') {
      throw new Error(utility + ' response lacks DetailsByCountyAlpha');
    }

    const counties = this.config.counties ?? SC_COUNTIES;
    const byName = new Map<string, { name: string; county: CmsCounty }>();
    for (const [name, county] of Object.entries(counties)) {
      byName.set(countyKey(name), { name, county });
    }

    const seen = new Map<string, { served: number; affected: number }>();
    const countyAreas: AdapterCountyArea[] = [];
    const outages: NormalizedOutage[] = [];
    let servedTotal = 0;
    let affectedTotal = 0;

    for (const row of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: { classes: string[]; text: string }[] = [];
      for (const cell of row[1].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)) {
        const cls = /\bclass\s*=\s*["']([^"']*)["']/i.exec(cell[1]);
        cells.push({
          classes: cls ? cls[1].split(/\s+/) : [],
          text: decodeHtml(cell[2]),
        });
      }
      if (!cells.length) continue;
      if (cells.some((c) => c.classes.includes('row-spacer'))) continue;

      const title = cells.find((c) => c.classes.includes('title'));
      const servedCell = cells.find((c) => c.classes.includes('members-served'));
      const affectedCell = cells.find((c) => c.classes.includes('members-affected'));
      if (title && /^totals?:?$/i.test(title.text)) continue;
      if (!title || !servedCell || !affectedCell) {
        throw new Error(utility + ' county table contains an unrecognized row');
      }

      const key = countyKey(title.text);
      const entry = byName.get(key);
      if (!entry) throw new Error(utility + ' returned an unknown county: ' + title.text);
      const served = parseCount(servedCell.text, utility, entry.name);
      const affected = parseCount(affectedCell.text, utility, entry.name);

      const previous = seen.get(key);
      if (previous) {
        if (previous.served !== served || previous.affected !== affected) {
          throw new Error(utility + ' returned conflicting rows for ' + entry.name);
        }
        continue;
      }
      seen.set(key, { served, affected });

      const override = this.config.countyLocations?.[entry.name];
      const location: GeoPoint = override
        ? { lat: override.lat, lng: override.lng }
        : { lat: entry.county.lat, lng: entry.county.lng };
      if (!inBox(location, this.config.bbox)) {
        throw new Error(utility + ' county location is outside its service bounds: ' + entry.name);
      }

      const countyName = entry.name + ' County';
      servedTotal += served;
      affectedTotal += affected;
      countyAreas.push({
        country: this.meta.country,
        region: this.meta.region,
        name: countyName,
        area_type: 'county',
        outages_count: affected > 0 ? 1 : 0,
        customers_affected: affected,
        customers_served: served,
        location: { ...location },
      });

      if (affected > 0) {
        const sourceId = 'county-' + entry.county.fips;
        outages.push({
          id: this.meta.utility_id + ':' + sourceId,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: null,
          area: countyName,
          census_division: countyName,
          census_division_id: entry.county.fips,
          outage_type: 'unplanned',
          customers_affected: affected,
          customers_affected_masked: false,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location: { ...location },
          polygon: null,
        });
      }
    }

    if (!countyAreas.length) {
      throw new Error(utility + ' response contains no county rows');
    }

    return {
      outages,
      customers_served: servedTotal,
      customers_affected_reported: affectedTotal,
      outages_reported: outages.length,
      source_updated_at: ingestedAt,
      county_areas: countyAreas,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let url = new URL(this.endpoint);
        let response: Response | null = null;
        for (let redirects = 0; redirects <= 3; redirects++) {
          assertDirectUrl(url);
          response = await fetch(url, {
            method: 'POST',
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; GlobalPowerOutageETL/1.0)',
              Accept: 'application/json, */*',
              'X-Requested-With': 'XMLHttpRequest',
            },
            redirect: 'manual',
            signal: AbortSignal.timeout(15_000),
          });
          if (response.status >= 300 && response.status < 400) {
            const target = response.headers.get('location');
            await response.body?.cancel();
            if (!target || redirects === 3) {
              throw new Error(this.meta.utility_name + ' returned an invalid redirect');
            }
            const next = new URL(target, url);
            assertDirectUrl(next);
            if (next.origin !== new URL(this.endpoint).origin) {
              throw new Error(this.meta.utility_name + ' redirected outside its utility domain');
            }
            url = next;
            continue;
          }
          break;
        }
        if (!response) throw new Error(this.meta.utility_name + ' returned no response');
        if (!response.ok) {
          const error = new Error('HTTP ' + response.status + ' for ' + url.toString());
          if (response.status < 500 && response.status !== 429) {
            throw Object.assign(error, { permanent: true });
          }
          throw error;
        }
        const payload: unknown = await response.json();
        try {
          return this.parse(payload);
        } catch (error) {
          throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
            permanent: true,
          });
        }
      } catch (error) {
        lastError = error;
        if (
          (error as { permanent?: boolean })?.permanent ||
          (error instanceof Error && /ecsc|utility domain|redirect/i.test(error.message))
        ) {
          throw error;
        }
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      }
    }
    throw lastError;
  }
}

// HIFLD Electric Retail Service Territories, EIA 5644 (returnExtentOnly, WGS84)
const EDISTO_BBOX: BBox = [32.714261, -81.6139, 33.524317, -80.241017];

export class EdistoElectricAdapter extends EcscUtilityCmsAdapter {
  constructor() {
    super({
      utility_id: 'us-sc-edisto',
      utility_name: 'Edisto Electric Cooperative',
      country: 'US',
      region: 'US-SC',
      baseUrl: 'https://outages.edistoelectric.com',
      bbox: EDISTO_BBOX,
      timezone: 'America/New_York',
      // These county centroids lie outside Edisto's HIFLD territory. Use a
      // representative point within both the county and Edisto's territory.
      countyLocations: {
        Berkeley: { lat: 33.141478, lng: -80.291077 },
        Colleton: { lat: 33.081134, lng: -80.805872 },
        Dorchester: { lat: 33.209093, lng: -80.516493 },
        Hampton: { lat: 32.807971, lng: -81.281499 },
        Orangeburg: { lat: 33.320834, lng: -80.807256 },
      },
    });
  }
}
