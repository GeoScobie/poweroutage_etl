/**
 * French Broad EMC — North Carolina and eastern Tennessee (EIA-861 6784)
 *
 * Official map: https://www.frenchbroademc.com/index.php/projects/outage-info/
 * Direct XML: https://www.frenchbroademc.com/outagefile1.xml?rnd=<ms>
 *
 * Each marker is an affected meter, rounded by the utility to ~100 m.
 * The marker's id attribute is its county, not a unique incident ID.
 * Timezone: America/New_York (Cocke and Unicoi are in eastern Tennessee).
 */
import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchViaCurl } from '../utils/http.ts';
import { localDateTimeToIsoUtc, stableHash, toIsoUtc } from '../utils/normalize.ts';

export const FRENCH_BROAD_URL = 'https://www.frenchbroademc.com/outagefile1.xml';
const TIMEZONE = 'America/New_York';

// HIFLD Electric Retail Service Territories, EIA 6784 (returnExtentOnly, WGS84).
export const FRENCH_BROAD_BBOX: [number, number, number, number] = [
  35.416449, -83.316828, 36.260365, -81.824121,
];

const COUNTIES: Readonly<Record<string, { name: string; region: string }>> = {
  MADISON: { name: 'Madison County', region: 'US-NC' },
  MITCHELL: { name: 'Mitchell County', region: 'US-NC' },
  YANCEY: { name: 'Yancey County', region: 'US-NC' },
  BUNCOMBE: { name: 'Buncombe County', region: 'US-NC' },
  COCKE: { name: 'Cocke County', region: 'US-TN' },
  UNICOI: { name: 'Unicoi County', region: 'US-TN' },
};

const META: AdapterMetadata = {
  utility_id: 'us-nc-frenchbroad',
  utility_name: 'French Broad EMC',
  country: 'US',
  region: 'US-NC',
  source_platform: 'frenchbroad-xml',
  bbox: FRENCH_BROAD_BBOX,
};

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (entity in named) return named[entity];
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) return String.fromCodePoint(code);
    }
    return whole;
  });
}

function coordinate(value: string | undefined): number | null {
  if (value === undefined || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function frenchBroadTime(value: string | undefined): string | null {
  if (!value) return null;
  const m = value.trim().match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i,
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00'] = m;
  let hour = Number(h);
  const meridiem = m[7]?.toUpperCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'PM' ? 12 : 0);
  }
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (
    date.getUTCFullYear() !== Number(y) ||
    date.getUTCMonth() !== Number(mo) - 1 ||
    date.getUTCDate() !== Number(d) ||
    hour > 23 || Number(mi) > 59 || Number(s) > 59
  ) return null;
  return localDateTimeToIsoUtc(
    `${y}-${mo}-${d} ${String(hour).padStart(2, '0')}:${mi}:${s}`,
    TIMEZONE,
  );
}

export function parseFrenchBroadXml(
  raw: string,
  ingestedAt = new Date().toISOString(),
  lastModified: string | null = null,
): AdapterExtractResult {
  const xml = raw.replace(/^﻿/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const root = xml.match(/^(?:<\?xml[^?]*\?>\s*)?<markers\s*(?:\/>|>([\s\S]*)<\/markers\s*>)$/);
  if (!root) {
    throw new Error('French Broad EMC returned an invalid outage XML document');
  }
  const body = root[1] ?? '';
  const markerPattern = /<marker\b((?:[^>"']|"[^"]*"|'[^']*')*?)(?:\/>|>\s*<\/marker\s*>)/g;
  const attributePattern = /\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;

  const modified = lastModified ? toIsoUtc(lastModified) : null;
  const updated = modified ?? ingestedAt;
  const outages: NormalizedOutage[] = [];
  const occurrences = new Map<string, number>();
  const counties = new Map<string, AdapterCountyArea>();
  let invalid = 0;
  let consumed = 0;

  for (const match of body.matchAll(markerPattern)) {
    if (body.slice(consumed, match.index).trim()) {
      throw new Error('French Broad EMC outage XML contains unexpected content');
    }
    consumed = match.index! + match[0].length;
    const attrs: Record<string, string> = Object.create(null);
    const text = match[1];
    attributePattern.lastIndex = 0;
    let end = 0;
    let attr: RegExpExecArray | null;
    while ((attr = attributePattern.exec(text)) !== null) {
      if (attr[1] in attrs) throw new Error('French Broad EMC marker has a duplicate attribute');
      attrs[attr[1]] = decodeXml(attr[2] ?? attr[3] ?? '');
      end = attributePattern.lastIndex;
    }
    if (text.slice(end).trim()) throw new Error('French Broad EMC marker has invalid attributes');

    const lat = coordinate(attrs.lat);
    const lng = coordinate(attrs.lng);
    const [south, west, north, east] = FRENCH_BROAD_BBOX;
    if (lat === null || lng === null || lat < south || lat > north || lng < west || lng > east) {
      invalid++;
      continue;
    }

    const countyKey = (attrs.id ?? '').trim().toUpperCase();
    const county = COUNTIES[countyKey];
    const region = county?.region ?? META.region;
    const startRaw = (attrs.outagestart ?? '').trim();
    const hash = stableHash(JSON.stringify([countyKey, lat, lng, startRaw]));
    const occurrence = (occurrences.get(hash) ?? 0) + 1;
    occurrences.set(hash, occurrence);
    // Rounding can place several distinct meters at identical coordinates.
    // Preserve every meter, as the official map counts each marker.
    const sourceId = occurrence === 1 ? hash : `${hash}-${occurrence}`;
    const location = { lat, lng };

    outages.push({
      id: `${META.utility_id}:${sourceId}`,
      source_outage_id: sourceId,
      utility_id: META.utility_id,
      utility_name: META.utility_name,
      source_platform: META.source_platform,
      country: 'US',
      region,
      municipality: null,
      area: county?.name ?? (countyKey || null),
      ...(county ? { census_division: county.name } : {}),
      outage_type: 'unknown',
      customers_affected: 1,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: frenchBroadTime(startRaw),
      etr: null,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location,
      polygon: null,
    });

    if (county) {
      const area = counties.get(countyKey);
      if (area) {
        area.outages_count++;
        area.customers_affected++;
      } else {
        counties.set(countyKey, {
          country: 'US',
          region,
          name: county.name,
          area_type: 'county',
          outages_count: 1,
          customers_affected: 1,
          customers_served: null,
          location,
        });
      }
    }
  }
  if (body.slice(consumed).trim()) {
    throw new Error('French Broad EMC outage XML contains unexpected or truncated content');
  }
  if (invalid > 0) {
    // Do not silently under-report; let the pipeline use ODIN fallback.
    throw new Error(`French Broad EMC returned ${invalid} marker(s) with missing or out-of-bounds coordinates`);
  }

  return {
    source_updated_at: updated,
    customers_served: null,
    customers_affected_reported: outages.length,
    outages_reported: outages.length,
    outages,
    county_areas: Array.from(counties.values()),
  };
}

export class FrenchBroadAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = META;

  async fetch(): Promise<AdapterExtractResult> {
    const url = FRENCH_BROAD_URL + '?rnd=' + Date.now();
    const headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; GlobalPowerOutageETL/1.0)',
      Accept: 'application/xml, text/xml, */*',
    };
    let text: string | null = null;
    let lastModified: string | null = null;
    let networkError: unknown = null;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw Object.assign(new Error('HTTP ' + response.status + ' for ' + FRENCH_BROAD_URL), { http: true });
      }
      text = await response.text();
      lastModified = response.headers.get('last-modified');
    } catch (err) {
      if (err && typeof err === 'object' && (err as { http?: boolean }).http) throw err;
      networkError = err;
    }
    if (networkError) {
      try {
        text = await fetchViaCurl(url, { headers, timeoutMs: 10_000, retries: 0 });
      } catch (err) {
        throw new Error(
          'French Broad EMC fetch failed: ' +
          (networkError instanceof Error ? networkError.message : String(networkError)) +
          '; curl: ' + (err instanceof Error ? err.message : String(err)),
        );
      }
    }
    if (text === null) throw new Error('French Broad EMC returned an empty response');
    return parseFrenchBroadXml(text, new Date().toISOString(), lastModified);
  }
}
