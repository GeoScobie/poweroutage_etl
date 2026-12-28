/**
 * Shared Hometown Grid public outage map adapter
 *
 * Hometown Grid (hometowngrid.com) hosts official outage maps for municipal
 * utilities and co-ops. Each utility's own map page
 *   https://www.hometowngrid.com/<company>
 * loads
 *   GET https://www.hometowngrid.com/ht-outage-map-public.php?company=<company>&map_data=1&type=power
 * which emits window.HG_MAP_DATA = { outages: [{ code, url, coordinates }], boundaries: [...] }.
 *
 * The public polygon feed does not disclose affected-customer counts, so those
 * remain null rather than being estimated. type=power restricts to electric outages.
 * Always polls the utility's own Hometown Grid company feed directly. No aggregators.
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

/**
 * Parse the data-only JavaScript literal emitted by the public map without
 * executing any remote code. Supports objects, arrays, quoted strings, numbers,
 * booleans, and null.
 */
export function parseHometownGridData(text: string): unknown {
  const m = /window\.HG_MAP_DATA\s*=\s*/.exec(text);
  if (!m) throw new Error('Hometown Grid response lacks window.HG_MAP_DATA');
  let i = m.index + m[0].length;

  const fail = (msg: string): never => {
    throw new Error('Invalid Hometown Grid data at offset ' + i + ': ' + msg);
  };
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };

  const parseString = (): string => {
    const quote = text[i++];
    let out = '';
    while (i < text.length) {
      const c = text[i++];
      if (c === quote) return out;
      if (c !== '\\') {
        out += c;
        continue;
      }
      if (i >= text.length) fail('unterminated escape');
      const e = text[i++];
      if (e === 'n') out += '\n';
      else if (e === 'r') out += '\r';
      else if (e === 't') out += '\t';
      else if (e === 'u' || e === 'x') {
        const len = e === 'u' ? 4 : 2;
        const hex = text.slice(i, i + len);
        if (!new RegExp('^[0-9a-fA-F]{' + len + '}$').test(hex)) fail('invalid escape');
        out += String.fromCharCode(parseInt(hex, 16));
        i += len;
      } else out += e;
    }
    return fail('unterminated string');
  };

  const parseValue = (depth = 0): unknown => {
    if (depth > 30) fail('nesting too deep');
    ws();
    const c = text[i];
    if (c === '"' || c === "'") return parseString();
    if (c === '[') {
      i++;
      const arr: unknown[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1));
        ws();
        if (text[i] === ',') {
          i++;
          ws();
          if (text[i] === ']') {
            i++;
            return arr;
          }
          continue;
        }
        if (text[i] === ']') {
          i++;
          return arr;
        }
        fail('expected array separator');
      }
    }
    if (c === '{') {
      i++;
      const obj: Record<string, unknown> = Object.create(null);
      ws();
      if (text[i] === '}') {
        i++;
        return obj;
      }
      while (true) {
        ws();
        let key: string;
        if (text[i] === '"' || text[i] === "'") key = parseString();
        else {
          const k = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(text.slice(i, i + 100));
          if (!k) return fail('expected object key');
          key = k[0];
          i += key.length;
        }
        ws();
        if (text[i++] !== ':') fail('expected colon');
        obj[key] = parseValue(depth + 1);
        ws();
        if (text[i] === ',') {
          i++;
          ws();
          if (text[i] === '}') {
            i++;
            return obj;
          }
          continue;
        }
        if (text[i] === '}') {
          i++;
          return obj;
        }
        fail('expected object separator');
      }
    }
    const rest = text.slice(i, i + 64);
    const num = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    for (const [word, value] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return value;
      }
    }
    return fail('unexpected token');
  };

  const value = parseValue();
  ws();
  if (text[i] === ';') i++;
  ws();
  if (i !== text.length) fail('unexpected trailing content');
  return value;
}


export function hometownGridUrl(company: string): string {
  return (
    'https://www.hometowngrid.com/ht-outage-map-public.php?company=' +
    encodeURIComponent(company) +
    '&map_data=1&type=power'
  );
}

export interface HometownGridConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Hometown Grid company slug, e.g. "loudon" for https://www.hometowngrid.com/loudon */
  company: string;
  /** [minLat, minLng, maxLat, maxLng] WGS84 service-territory bounds guard */
  bbox: [number, number, number, number];
  municipality?: string | null;
  area?: string | null;
  timeoutMs?: number;
}

interface HometownOutage {
  code: string;
  coordinates: number[][][];
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Parse a Hometown Grid payload into normalized polygon outages.
 * Behaviour matches the Georgetown / Trenton adapters: invalid or
 * out-of-bounds outages raise, duplicate codes are collapsed.
 */
export function parseHometownGridPayload(
  text: string,
  ingestedAt: string,
  meta: AdapterMetadata,
  opts: { bbox: [number, number, number, number]; municipality?: string | null; area?: string | null },
): AdapterExtractResult {
  const data = parseHometownGridData(text) as { outages?: unknown } | null;
  if (!data || !Array.isArray(data.outages)) {
    throw new Error(meta.utility_name + ' response lacks an outages array');
  }
  const [s, w, n, e] = opts.bbox;
  const inside = (pt: unknown): pt is [number, number] => {
    if (!Array.isArray(pt) || pt.length < 2) return false;
    const [lng, lat] = pt;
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
  };

  const dedup = new Map<string, NormalizedOutage>();
  for (const raw of data.outages as HometownOutage[]) {
    if (!raw || raw.code == null || !Array.isArray(raw.coordinates)) {
      throw new Error(meta.utility_name + ' returned an invalid outage');
    }
    const code = String(raw.code).trim();
    if (!code) throw new Error(meta.utility_name + ' returned an outage without an ID');
    const rings: number[][][] = [];
    for (const ring of raw.coordinates) {
      if (!Array.isArray(ring) || ring.length < 3 || !ring.every(inside)) {
        throw new Error(meta.utility_name + ' outage has invalid or out-of-bounds coordinates: ' + code);
      }
      const copy = ring.map((pt) => [pt[0], pt[1]]);
      const first = copy[0];
      const last = copy[copy.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) copy.push([...first]);
      rings.push(copy);
    }
    const polygon: GeoPolygon = { type: 'Polygon', coordinates: rings };
    const location = polygonCentroid(polygon);
    if (!location) throw new Error(meta.utility_name + ' outage has no location: ' + code);

    const id = meta.utility_id + ':' + code;
    if (dedup.has(id)) continue;
    dedup.set(id, {
      id,
      source_outage_id: code,
      utility_id: meta.utility_id,
      utility_name: meta.utility_name,
      source_platform: meta.source_platform,
      country: meta.country,
      region: meta.region,
      municipality: opts.municipality ?? null,
      area: opts.area ?? opts.municipality ?? null,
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

export class HometownGridAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  readonly url: string;
  private readonly cfg: HometownGridConfig;

  constructor(cfg: HometownGridConfig) {
    this.cfg = cfg;
    this.url = hometownGridUrl(cfg.company);
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'hometowngrid',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const text = await fetchText(this.url + '&t=' + Date.now(), {
      timeoutMs: this.cfg.timeoutMs ?? 15_000,
      headers: { 'User-Agent': USER_AGENT },
    });
    if (!text) throw new Error(this.cfg.utility_name + ' returned an empty response');
    return parseHometownGridPayload(text, ingestedAt, this.meta, {
      bbox: this.cfg.bbox,
      municipality: this.cfg.municipality,
      area: this.cfg.area,
    });
  }
}
