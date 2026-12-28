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

const PVE_URL =
  'https://www.hometowngrid.com/ht-outage-map-public.php?company=pve&map_data=1&type=power';

// HIFLD Electric Retail Service Territories, EIA 15293 (returnExtentOnly, WGS84)
const PVE_BBOX: [number, number, number, number] = [36.272388, -83.986512, 36.890858, -82.758904];

interface HometownOutage {
  code: string;
  coordinates: number[][][];
}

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
