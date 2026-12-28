/**
 * UGI Utilities — northeastern Pennsylvania (EIA-861 19390)
 *
 * Live HTML: https://www.ugi.com/outages/
 * Static municipality boundaries are embedded in UGI's public outages.min.js.
 * Boundaries are parsed as data (never executed) and cached across daemon cycles.
 * Timezone: America/New_York.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoMultiPolygon,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';

export const UGI_OUTAGES_URL = 'https://www.ugi.com/outages/';
export const UGI_BOUNDARIES_URL =
  'https://www.ugi.com/wp-content/plugins/ugi-outages-map/public/js/outages.min.js';

// HIFLD Electric Retail Service Territories, EIA 19390 (returnExtentOnly, WGS84):
// [41.068755, -76.32018, 41.465814, -75.813897].
// Northern edge extended to include UGI's own published municipality boundaries.
export const UGI_BBOX: [number, number, number, number] = [
  41.068755, -76.32018, 41.4736, -75.813897,
];

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/javascript,application/json,*/*',
};

type Ring = number[][];

export interface UgiMunicipality {
  id: string;
  name: string;
  geometry: GeoPolygon | GeoMultiPolygon;
  polygon: GeoPolygon;
  centroid: GeoPoint;
}

const META: AdapterMetadata = {
  utility_id: 'us-pa-ugi',
  utility_name: 'UGI Utilities',
  country: 'US',
  region: 'US-PA',
  source_platform: 'ugi-outages-html',
  bbox: UGI_BBOX,
};

function decode(s: string): string {
  return s
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, code: string) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function text(s: string): string {
  return decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function normalizeName(s: string): string {
  return s
    .toUpperCase()
    .replace(/['’]/g, '')
    .replace(/\bTWP\b\.?/g, 'TOWNSHIP')
    .replace(/\bBORO\b\.?/g, 'BOROUGH')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function parseCount(s: string): number {
  const v = s.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(v)) {
    throw new Error('UGI Utilities returned an invalid customer count: ' + v);
  }
  return Number(v.replace(/,/g, ''));
}

/** Read a balanced literal, respecting quoted strings. */
function balanced(s: string, start: number): string {
  const open = s[start];
  if (open !== '[' && open !== '{') {
    throw new Error('UGI Utilities data literal has an unexpected start');
  }
  const stack: string[] = [];
  let quote = '';
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '[' || c === '{') {
      stack.push(c === '[' ? ']' : '}');
    } else if (c === ']' || c === '}') {
      if (stack.pop() !== c) throw new Error('UGI Utilities data literal is malformed');
      if (stack.length === 0) return s.slice(start, i + 1);
    }
  }
  throw new Error('UGI Utilities data literal is unterminated');
}

function inside(lng: number, lat: number): boolean {
  const [s, w, n, e] = UGI_BBOX;
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= s &&
    lat <= n &&
    lng >= w &&
    lng <= e
  );
}

function same(a: number[], b: number[]): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function moments(r: Ring): { area: number; x: number; y: number } {
  // Translate to a local origin to reduce floating-point cancellation.
  const ox = r[0][0];
  const oy = r[0][1];
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < r.length - 1; i++) {
    const x1 = r[i][0] - ox, y1 = r[i][1] - oy;
    const x2 = r[i + 1][0] - ox, y2 = r[i + 1][1] - oy;
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    x += (x1 + x2) * cross;
    y += (y1 + y2) * cross;
  }
  if (a === 0) return { area: 0, x: ox, y: oy };
  return { area: a / 2, x: ox + x / (3 * a), y: oy + y / (3 * a) };
}

function inRing(lng: number, lat: number, r: Ring): boolean {
  let result = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      result = !result;
    }
  }
  return result;
}

function makeRing(raw: unknown, id: string): Ring {
  if (!Array.isArray(raw) || raw.length < 3) {
    throw new Error('UGI Utilities municipality has an invalid boundary: ' + id);
  }
  const ring: Ring = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') {
      throw new Error('UGI Utilities municipality has an invalid coordinate: ' + id);
    }
    const { lat, lng } = p as { lat?: unknown; lng?: unknown };
    if (typeof lat !== 'number' || typeof lng !== 'number' || !inside(lng, lat)) {
      throw new Error('UGI Utilities municipality has an out-of-bounds coordinate: ' + id);
    }
    const pt = [lng, lat];
    if (!ring.length || !same(ring[ring.length - 1], pt)) ring.push(pt);
  }
  if (ring.length && !same(ring[0], ring[ring.length - 1])) ring.push([...ring[0]]);
  if (ring.length < 4 || moments(ring).area === 0) {
    throw new Error('UGI Utilities municipality has a degenerate boundary: ' + id);
  }
  return ring;
}

function orient(r: Ring, counterclockwise: boolean): Ring {
  return (moments(r).area > 0) === counterclockwise ? r : [...r].reverse();
}

function buildMunicipality(id: string, name: string, raw: unknown): UgiMunicipality {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('UGI Utilities municipality has no boundary: ' + id);
  }
  const rings = (Array.isArray(raw[0]) ? raw : [raw]).map((r) => makeRing(r, id));
  const areas = rings.map((r) => Math.abs(moments(r).area));

  // Classify nested rings by containment: even depth = outer ring, odd = hole.
  const parents: number[] = rings.map((r, i) => {
    let parent = -1;
    for (let j = 0; j < rings.length; j++) {
      if (i === j || areas[j] <= areas[i]) continue;
      if (inRing(r[0][0], r[0][1], rings[j]) && (parent === -1 || areas[j] < areas[parent])) {
        parent = j;
      }
    }
    return parent;
  });
  const depth = (i: number): number => {
    let d = 0;
    for (let p = parents[i]; p !== -1; p = parents[p]) d++;
    return d;
  };

  const polygons: Ring[][] = [];
  const indexByRing = new Map<number, number>();
  for (let i = 0; i < rings.length; i++) {
    if (depth(i) % 2 === 0) {
      indexByRing.set(i, polygons.length);
      polygons.push([orient(rings[i], true)]);
    }
  }
  for (let i = 0; i < rings.length; i++) {
    if (depth(i) % 2 === 1) {
      polygons[indexByRing.get(parents[i])!].push(orient(rings[i], false));
    }
  }

  let totalArea = 0, x = 0, y = 0;
  let largest = polygons[0];
  let largestArea = -1;
  for (const p of polygons) {
    let polygonArea = 0;
    p.forEach((r, i) => {
      const m = moments(r);
      const a = Math.abs(m.area) * (i === 0 ? 1 : -1);
      totalArea += a;
      polygonArea += a;
      x += m.x * a;
      y += m.y * a;
    });
    if (polygonArea > largestArea) {
      largestArea = polygonArea;
      largest = p;
    }
  }
  if (totalArea <= 0) throw new Error('UGI Utilities municipality has no area: ' + id);
  const centroid: GeoPoint = {
    lat: Number((y / totalArea).toFixed(6)),
    lng: Number((x / totalArea).toFixed(6)),
  };
  if (!inside(centroid.lng, centroid.lat)) {
    throw new Error('UGI Utilities municipality centroid is out of bounds: ' + id);
  }
  const polygon: GeoPolygon = { type: 'Polygon', coordinates: largest };
  return {
    id,
    name,
    polygon,
    geometry: polygons.length === 1 ? polygon : { type: 'MultiPolygon', coordinates: polygons },
    centroid,
  };
}

export function parseUgiBoundaries(js: string): Map<string, UgiMunicipality> {
  const result = new Map<string, UgiMunicipality>();
  const re = /municipalities\[\s*['"]?(\d+)['"]?\s*\]\s*=\s*new\s+com\.ugi\.Municipality\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(js)) !== null) {
    const start = re.lastIndex - 1;
    const literal = balanced(js, start);
    re.lastIndex = start + literal.length;
    const id = m[1];
    const nameMatch = literal.match(/\bname\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/);
    const idMatch = literal.match(/\bmunicipalityId\s*:\s*['"]?(\d+)/);
    const boundaryMatch = /\bboundary\s*:\s*\[/.exec(literal);
    if (!nameMatch || !idMatch || !boundaryMatch || idMatch[1] !== id) {
      throw new Error('UGI Utilities boundary entry is malformed: ' + id);
    }
    const boundary = balanced(literal, boundaryMatch.index + boundaryMatch[0].length - 1);
    const json = boundary.replace(
      /([{,]\s*)(lat|lng)\s*:/g,
      (_all, prefix: string, key: string) => prefix + '"' + key + '":',
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new Error('UGI Utilities boundary is not valid coordinate data: ' + id);
    }
    const name = decode(nameMatch[1].slice(1, -1).replace(/\\(['"\\])/g, '$1'));
    if (!result.has(id)) result.set(id, buildMunicipality(id, name, parsed));
  }
  if (result.size === 0) throw new Error('UGI Utilities boundary script contained no municipalities');
  return result;
}

interface UgiOutage {
  id: string;
  count: number;
  name: string;
}

interface UgiPage {
  total: number;
  outages: Map<string, UgiOutage>;
  counties: Map<string, string>;
}

function parseField(body: string, field: string): string | null {
  const pattern =
    "(?:^|[,{])\\s*['\"]?" +
    field +
    "['\"]?\\s*:\\s*(\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|[^,}]+)";
  const m = body.match(new RegExp(pattern));
  if (!m) return null;
  const v = m[1].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return decode(v.slice(1, -1).replace(/\\(['"\\])/g, '$1'));
  }
  return v;
}

export function parseUgiPage(html: string): UgiPage {
  const totalMatch = html.match(/Total\s+Customers\s+Out\s*:?\s*(?:<\/?[^>]+>\s*)*([\d,]+)/i);
  if (!totalMatch) {
    throw new Error('UGI Utilities page is missing Total Customers Out');
  }
  const total = parseCount(totalMatch[1]);
  const outages = new Map<string, UgiOutage>();
  const re = /com\.ugi\.OutageMunicipality\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const start = re.lastIndex - 1;
    const literal = balanced(html, start);
    re.lastIndex = start + literal.length;
    const id = parseField(literal, 'municipalityId');
    const c = parseField(literal, 'count');
    const name = parseField(literal, 'name');
    if (!id || !/^\d+$/.test(id) || c === null || !name) {
      throw new Error('UGI Utilities page contains a malformed municipality outage');
    }
    const entry = { id, count: parseCount(c), name };
    const previous = outages.get(id);
    if (previous) {
      if (previous.count !== entry.count) {
        throw new Error('UGI Utilities page contains conflicting counts for municipality ' + id);
      }
      continue;
    }
    outages.set(id, entry);
  }

  const counties = new Map<string, string>();
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = Array.from(row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)).map((c) => text(c[1]));
    if (cells.length === 3 && cells[0] && cells[1] && /^[\d,]+$/.test(cells[2])) {
      const county = cells[1].toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
      counties.set(normalizeName(cells[0]), /\bCounty$/i.test(county) ? county : county + ' County');
    }
  }

  if (total > 0 && outages.size === 0) {
    throw new Error('UGI Utilities reports customers out but no municipality outages could be parsed');
  }
  return { total, outages, counties };
}

export function buildUgiResult(
  page: UgiPage,
  boundaries: Map<string, UgiMunicipality> | null,
  ingestedAt = new Date().toISOString(),
): AdapterExtractResult {
  const outages: NormalizedOutage[] = [];
  if (page.total > 0) {
    for (const entry of page.outages.values()) {
      if (entry.count === 0) continue;
      const boundary = boundaries?.get(entry.id);
      if (!boundary) {
        throw new Error('UGI Utilities has no boundary for municipality ' + entry.id + ' (' + entry.name + ')');
      }
      const county =
        page.counties.get(normalizeName(entry.name)) ??
        page.counties.get(normalizeName(boundary.name)) ??
        null;
      outages.push({
        id: META.utility_id + ':' + entry.id,
        source_outage_id: entry.id,
        utility_id: META.utility_id,
        utility_name: META.utility_name,
        source_platform: META.source_platform,
        country: 'US',
        region: 'US-PA',
        municipality: boundary.name,
        area: county ? boundary.name + ', ' + county : boundary.name,
        census_division: county,
        outage_type: 'unknown',
        customers_affected: entry.count,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { ...boundary.centroid },
        polygon: boundary.polygon,
        ...(boundary.geometry.type === 'MultiPolygon'
          ? { metadata: { multipolygon: boundary.geometry } }
          : {}),
      });
    }
  }
  return {
    outages,
    customers_served: null,
    customers_affected_reported: page.total,
    outages_reported: outages.length,
    source_updated_at: ingestedAt,
  };
}

// Module-level cache survives across daemon cycles and adapter instances.
let boundaryCache: Map<string, UgiMunicipality> | null = null;
let boundaryRequest: Promise<Map<string, UgiMunicipality>> | null = null;
let lastBoundaryRefresh = 0;

async function getBoundaries(refresh = false): Promise<Map<string, UgiMunicipality>> {
  if (boundaryCache && !refresh) return boundaryCache;
  if (boundaryRequest) return boundaryRequest;
  boundaryRequest = (async () => {
    try {
      const js = await fetchText(UGI_BOUNDARIES_URL, {
        headers: HEADERS,
        timeoutMs: 15_000,
        retries: 1,
      });
      if (!js) throw new Error('UGI Utilities returned an empty boundary script');
      const parsed = parseUgiBoundaries(js);
      boundaryCache = parsed;
      lastBoundaryRefresh = Date.now();
      return parsed;
    } finally {
      boundaryRequest = null;
    }
  })();
  return boundaryRequest;
}

export class UgiUtilitiesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = META;

  async fetch(): Promise<AdapterExtractResult> {
    const html = await fetchText(UGI_OUTAGES_URL, {
      headers: HEADERS,
      timeoutMs: 15_000,
      retries: 1,
    });
    if (!html) throw new Error('UGI Utilities returned an empty outage page');
    const page = parseUgiPage(html);
    if (page.total === 0) return buildUgiResult(page, null);

    let boundaries = await getBoundaries();
    const missing = Array.from(page.outages.values()).some(
      (o) => o.count > 0 && !boundaries.has(o.id),
    );
    // Refresh only if UGI adds a municipality, at most once per day.
    if (missing && Date.now() - lastBoundaryRefresh > 24 * 60 * 60 * 1000) {
      boundaries = await getBoundaries(true);
    }
    return buildUgiResult(page, boundaries);
  }
}
