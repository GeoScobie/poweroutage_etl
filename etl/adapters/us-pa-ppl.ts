/**
 * PPL Electric Utilities — Pennsylvania (EIA-861 14715)
 *
 * Official map: https://omap.prod.pplweb.com/omap
 * Bulk pins: https://omap.prod.pplweb.com/OMAP/api/Omap/Outage/Pins
 * Optional bulk county summary: .../Outage/Tabular
 *
 * At most two bulk requests per cycle. No per-pin Infobox requests.
 * Timezone: America/New_York.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchViaCurl } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const BASE = 'https://omap.prod.pplweb.com/OMAP/api/Omap';
export const PPL_PINS_URL = BASE + '/Outage/Pins';
export const PPL_TABULAR_URL = BASE + '/Outage/Tabular';
export const PPL_SETTINGS_URL = BASE + '/Map/Settings';
const TIMEZONE = 'America/New_York';

// HIFLD Electric Retail Service Territories, EIA 14715 (returnExtentOnly, WGS84):
// [39.72127, -77.939658, 41.795458, -74.810143].
// Union with PPL Map/Settings bounds:
// [39.72047531, -77.93499582, 41.79798553, -74.79791238].
export const PPL_BBOX: [number, number, number, number] = [
  39.72047531, -77.939658, 41.79798553, -74.79791238,
];

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
};

type Obj = Record<string, unknown>;

function obj(v: unknown): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function count(v: unknown): number | null {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n >= 0 ? n : null;
}

function point(latValue: unknown, lngValue: unknown): GeoPoint | null {
  const lat = num(latValue);
  const lng = num(lngValue);
  const [s, w, n, e] = PPL_BBOX;
  if (lat === null || lng === null || lat < s || lat > n || lng < w || lng > e) return null;
  return { lat, lng };
}

function title(v: unknown): string | null {
  const s = cleanText(v);
  return s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null;
}

function county(v: unknown): string | null {
  const s = title(v);
  if (!s) return null;
  return /\bCounty$/i.test(s) ? s : s + ' County';
}

function tabularTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  return localDateTimeToIsoUtc(
    m[3] + '-' + m[1] + '-' + m[2] + ' ' + m[4] + ':' + m[5] + ':' + (m[6] ?? '00'),
    TIMEZONE,
  );
}

const META: AdapterMetadata = {
  utility_id: 'us-pa-ppl',
  utility_name: 'PPL Electric Utilities',
  country: 'US',
  region: 'US-PA',
  source_platform: 'ppl-omap',
  bbox: PPL_BBOX,
};

export function parsePplOutages(
  raw: unknown,
  tabular: unknown = null,
  ingestedAt = new Date().toISOString(),
): AdapterExtractResult {
  if (!Array.isArray(raw)) throw new Error('PPL Electric Utilities pins response was not an array');

  const summary = obj(tabular) && Array.isArray(tabular.data) ? tabular : null;
  const updated = (summary && tabularTime(summary.dt)) || ingestedAt;
  const dedup = new Map<string, NormalizedOutage>();
  let invalid = 0;

  for (const item of raw) {
    if (!obj(item)) throw new Error('PPL Electric Utilities returned an invalid pin');
    if (
      (typeof item.id !== 'string' && typeof item.id !== 'number') ||
      String(item.id).trim() === ''
    ) {
      throw new Error('PPL Electric Utilities pin is missing its id');
    }
    const sourceId = String(item.id).trim();
    if (dedup.has(sourceId)) continue;
    const customers = count(item.nc);
    if (customers === null) {
      throw new Error('PPL Electric Utilities pin has an invalid customer count: ' + sourceId);
    }
    if (customers === 0) continue;
    const location = point(item.a, item.o);
    if (!location) {
      invalid++;
      console.warn('[us-pa-ppl] Skipping pin with missing or out-of-bounds coordinates: ' + sourceId);
      continue;
    }
    const municipality = title(item.mun);
    const countyName = county(item.cty);
    const metadata: Record<string, unknown> = {};
    if (obj(item.sw) && obj(item.ne)) {
      const sw = point(item.sw.a, item.sw.o);
      const ne = point(item.ne.a, item.ne.o);
      if (sw && ne && sw.lat <= ne.lat && sw.lng <= ne.lng) {
        metadata.bounds = [sw.lat, sw.lng, ne.lat, ne.lng];
      }
    }
    if (typeof item.hp === 'boolean') metadata.has_polygon = item.hp;

    dedup.set(sourceId, {
      id: META.utility_id + ':' + sourceId,
      source_outage_id: sourceId,
      utility_id: META.utility_id,
      utility_name: META.utility_name,
      source_platform: META.source_platform,
      country: 'US',
      region: 'US-PA',
      municipality,
      area: [municipality, countyName].filter(Boolean).join(', ') || null,
      census_division: countyName,
      outage_type: 'unknown',
      customers_affected: customers,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: null,
      etr: null,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      ...(Object.keys(metadata).length ? { metadata } : {}),
    });
  }

  const outages = Array.from(dedup.values());
  if (invalid > 0 && outages.length === 0) {
    throw new Error('PPL Electric Utilities returned outages but none had valid coordinates');
  }

  const byCounty = new Map<string, number>();
  for (const o of outages) {
    if (o.census_division) byCounty.set(o.census_division, (byCounty.get(o.census_division) ?? 0) + 1);
  }

  const countyAreas: AdapterCountyArea[] = [];
  const seenCounties = new Set<string>();
  if (summary) {
    for (const c of summary.data as unknown[]) {
      if (!obj(c)) continue;
      const name = county(c.nm);
      const customers = count(c.nc);
      if (!name || customers === null || seenCounties.has(name)) continue;
      seenCounties.add(name);
      countyAreas.push({
        country: 'US',
        region: 'US-PA',
        name,
        area_type: 'county',
        outages_count: byCounty.get(name) ?? 0,
        customers_affected: customers,
        customers_served: count(c.tc),
        location: point(c.a, c.o),
      });
    }
  }

  // The tabular summary can lag behind the live pins and omits some counties.
  // Keep the utility total consistent with the published pin records.
  const total = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
  const tabularTotal = summary ? count(summary.nc) : null;
  if (tabularTotal !== null && tabularTotal !== total) {
    console.warn(
      '[us-pa-ppl] Pin total (' + total + ') differs from tabular summary (' + tabularTotal + ')',
    );
  }

  return {
    outages,
    // Tabular only lists counties with outages, so use the registry baseline.
    customers_served: null,
    customers_affected_reported: total,
    outages_reported: outages.length,
    source_updated_at: updated,
    ...(countyAreas.length ? { county_areas: countyAreas } : {}),
  };
}

export class PplElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = META;
  private preferCurl = false;

  private async getJson(url: string, nodeTimeoutMs: number, curlTimeoutMs: number): Promise<unknown> {
    let text: string | null = null;
    if (this.preferCurl) {
      try {
        text = await fetchViaCurl(url, { headers: HEADERS, timeoutMs: curlTimeoutMs, retries: 0 });
      } catch (err) {
        this.preferCurl = false;
        throw err;
      }
    } else {
      let networkError: unknown = null;
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: HEADERS,
          signal: AbortSignal.timeout(nodeTimeoutMs),
        });
        if (!res.ok) {
          await res.body?.cancel();
          if (res.status >= 500) {
            networkError = new Error('HTTP ' + res.status + ' for ' + url);
          } else {
            throw Object.assign(new Error('HTTP ' + res.status + ' for ' + url), { http: true });
          }
        } else {
          text = await res.text();
        }
      } catch (err) {
        if (err && typeof err === 'object' && (err as { http?: boolean }).http) throw err;
        networkError = err;
      }
      if (networkError) {
        try {
          text = await fetchViaCurl(url, { headers: HEADERS, timeoutMs: curlTimeoutMs, retries: 0 });
          this.preferCurl = true;
        } catch (curlErr) {
          const describe = (e: unknown): string => {
            if (!(e instanceof Error)) return String(e);
            const cause = (e as Error & { cause?: unknown }).cause;
            return cause instanceof Error ? e.message + ' (' + cause.message + ')' : e.message;
          };
          throw new Error(
            'PPL Electric Utilities fetch failed: ' + describe(networkError) + '; curl: ' + describe(curlErr),
          );
        }
      }
    }
    if (text === null) throw new Error('PPL Electric Utilities returned an empty response');
    try {
      return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
    } catch {
      throw new Error('Invalid JSON from ' + url);
    }
  }

  async fetch(): Promise<AdapterExtractResult> {
    // Worst case: 7s + 10s for pins, then at most 5s for the optional summary.
    const pins = await this.getJson(PPL_PINS_URL, 7_000, 10_000);
    if (!Array.isArray(pins)) {
      throw new Error('PPL Electric Utilities pins response was not an array');
    }
    let tabular: unknown = null;
    try {
      // The county summary is optional; use only the transport that returned the pins.
      let text: string | null;
      if (this.preferCurl) {
        text = await fetchViaCurl(PPL_TABULAR_URL, { headers: HEADERS, timeoutMs: 5_000, retries: 0 });
      } else {
        const res = await fetch(PPL_TABULAR_URL, {
          method: 'GET',
          headers: HEADERS,
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) {
          await res.body?.cancel();
          throw new Error('HTTP ' + res.status + ' for ' + PPL_TABULAR_URL);
        }
        text = await res.text();
      }
      if (text === null) throw new Error('PPL Electric Utilities returned an empty county summary');
      tabular = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
    } catch (err) {
      console.warn(
        '[us-pa-ppl] Optional county summary unavailable: ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    return parsePplOutages(pins, tabular);
  }
}
