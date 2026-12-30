/**
 * Veitur Utilities (Iceland — Reykjavík capital area, Akranes, Borgarnes,
 * Stykkishólmur, Selfoss/Árborg).
 *
 * Official Veitur outage page: https://www.veitur.is/en/outages
 * Next.js __NEXT_DATA__ embeds props.pageProps.content.hits (most recent 48
 * notices sorted newest-first across electricity, hot water, cold water, and
 * wastewater — all active and upcoming notices sit at the top).
 *
 * Filtering & normalization:
 *   - Electricity only: classification === 'Rafmagn' (fallback /rafmagn/i on heading).
 *   - Active / upcoming only: drop outages_statusConnection status === 'finished'.
 *   - Geometry: parses &poly= ISN93 / EPSG:3057 (Lambert Conformal Conic)
 *     coordinates from map_window_url (or extra_maps), converts to WGS84 GeoJSON
 *     Polygon + centroid; falls back to Icelandic postal-code centroid when no
 *     polygon is attached.
 *   - Veitur publishes no affected customer counts, so customers_affected is null.
 *   - Timestamps in __NEXT_DATA__ are ISO-8601 UTC (Iceland is UTC year-round).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText } from '../utils/normalize.ts';

const PAGE_URL = 'https://www.veitur.is/en/outages';
const BOUNDS = { minLat: 63.2, maxLat: 66.7, minLng: -24.7, maxLng: -13.3 };

const ICELAND_ZIP_CENTROIDS: Record<string, [number, number]> = {
  '101': [64.1466, -21.9426],
  '102': [64.138, -21.94],
  '103': [64.129, -21.895],
  '104': [64.142, -21.878],
  '105': [64.141, -21.908],
  '107': [64.147, -21.964],
  '108': [64.126, -21.869],
  '109': [64.108, -21.835],
  '110': [64.121, -21.805],
  '111': [64.102, -21.825],
  '112': [64.145, -21.795],
  '113': [64.132, -21.755],
  '116': [64.236, -21.833],
  '162': [64.1466, -21.9426],
  '170': [64.153, -21.995],
  '200': [64.112, -21.905],
  '201': [64.101, -21.875],
  '203': [64.088, -21.82],
  '210': [64.089, -21.923],
  '220': [64.067, -21.95],
  '221': [64.054, -21.945],
  '225': [64.104, -22.012],
  '270': [64.167, -21.695],
  '271': [64.185, -21.64],
  '300': [64.321, -22.075],
  '301': [64.345, -21.95],
  '310': [64.538, -21.92],
  '340': [65.075, -22.73],
  '800': [63.933, -21.002],
  '805': [64.095, -21.045],
  '810': [64.001, -21.183],
};

export interface VeiturHit {
  system?: { uid?: string | null; created_at?: string | null } | null;
  heading?: string | null;
  short_description?: string | null;
  classification?: string | null;
  type?: string | null;
  zip?: string | null;
  url?: string | null;
  map_window_url?: string | null;
  extra_maps?: Array<string | { map_window_url?: string | null }> | null;
  implementation_date_from?: string | null;
  implementation_date_to?: string | null;
  outages_statusConnection?: {
    edges?: Array<{
      node?: {
        status?: string | null;
        title?: string | null;
        label?: string | null;
      } | null;
    }> | null;
  } | null;
}

export function isn93ToWgs84(easting: number, northing: number): GeoPoint {
  const a = 6378137.0;
  const f = 1 / 298.257222101;
  const e = Math.sqrt(2 * f - f * f);
  const rad = Math.PI / 180;
  const phi0 = 65 * rad;
  const lam0 = -19 * rad;
  const phi1 = 64.25 * rad;
  const phi2 = 65.75 * rad;
  const x0 = 500000;
  const y0 = 500000;

  const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - e * e * Math.sin(phi) ** 2);
  const t = (phi: number) =>
    Math.tan(Math.PI / 4 - phi / 2) /
    Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2);

  const m1 = m(phi1);
  const m2 = m(phi2);
  const t0 = t(phi0);
  const t1 = t(phi1);
  const t2 = t(phi2);
  const n = (Math.log(m1) - Math.log(m2)) / (Math.log(t1) - Math.log(t2));
  const F = m1 / (n * Math.pow(t1, n));
  const rho0 = a * F * Math.pow(t0, n);

  const dx = easting - x0;
  const dy = rho0 - (northing - y0);
  const rho = Math.sign(n) * Math.hypot(dx, dy);
  const theta = Math.atan2(dx, dy);
  const tVal = Math.pow(rho / (a * F), 1 / n);

  let phi = Math.PI / 2 - 2 * Math.atan(tVal);
  for (let i = 0; i < 8; i++) {
    phi =
      Math.PI / 2 -
      2 *
        Math.atan(
          tVal * Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2)
        );
  }
  const lam = lam0 + theta / n;
  return { lat: phi / rad, lng: lam / rad };
}

function parsePolyFromUrl(rawUrl: string | null | undefined): { centroid: GeoPoint; polygon: GeoPolygon | null } | null {
  if (!rawUrl) return null;
  const m = rawUrl.match(/[?&]poly=([^&]+)/i);
  if (!m) return null;
  let polyStr: string;
  try {
    polyStr = decodeURIComponent(m[1]);
  } catch {
    polyStr = m[1];
  }

  const pts: GeoPoint[] = [];
  for (const pair of polyStr.split(';')) {
    const parts = pair.split(',').map((p) => Number(p.trim()));
    if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) continue;
    const wgs = isn93ToWgs84(parts[0], parts[1]);
    if (
      wgs.lat >= BOUNDS.minLat &&
      wgs.lat <= BOUNDS.maxLat &&
      wgs.lng >= BOUNDS.minLng &&
      wgs.lng <= BOUNDS.maxLng
    ) {
      pts.push(wgs);
    }
  }
  if (pts.length === 0) return null;

  const avgLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const avgLng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
  const centroid: GeoPoint = {
    lat: Math.round(avgLat * 1e5) / 1e5,
    lng: Math.round(avgLng * 1e5) / 1e5,
  };

  let polygon: GeoPolygon | null = null;
  if (pts.length >= 3) {
    const ring = pts.map((p) => [Math.round(p.lng * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]);
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
    if (ring.length >= 4) {
      polygon = { type: 'Polygon', coordinates: [ring] };
    }
  }
  return { centroid, polygon };
}

function isElectricityHit(hit: VeiturHit): boolean {
  const cls = cleanText(hit.classification);
  if (cls) {
    return /^rafmagn$/i.test(cls) || /electric/i.test(cls);
  }
  return /rafmagn|electric/i.test(hit.heading ?? '');
}

export function normalizeVeiturHits(
  hits: VeiturHit[],
  ingestedAt: string,
  nowMs: number = Date.now()
): NormalizedOutage[] {
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const hit of hits) {
    if (!hit || !isElectricityHit(hit)) continue;
    const uid = cleanText(hit.system?.uid);
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);

    const statusNode = hit.outages_statusConnection?.edges?.[0]?.node;
    const statusRaw = (cleanText(statusNode?.status) ?? '').toLowerCase();
    if (statusRaw === 'finished') continue;

    const startTime = cleanText(hit.implementation_date_from);
    const endTime = cleanText(hit.implementation_date_to);
    if (endTime && statusRaw !== 'work-in-progress') {
      const endMs = Date.parse(endTime);
      if (Number.isFinite(endMs) && endMs < nowMs) continue;
    }

    let geom = parsePolyFromUrl(hit.map_window_url);
    if (!geom && Array.isArray(hit.extra_maps)) {
      for (const em of hit.extra_maps) {
        const u = typeof em === 'string' ? em : em?.map_window_url;
        geom = parsePolyFromUrl(u);
        if (geom) break;
      }
    }

    let location: GeoPoint | null = geom?.centroid ?? null;
    let polygon: GeoPolygon | null = geom?.polygon ?? null;
    let precision: 'source_polygon' | 'zip_centroid' = 'source_polygon';

    const zip = cleanText(hit.zip)?.replace(/\s+/g, '') ?? null;
    if (!location && zip && ICELAND_ZIP_CENTROIDS[zip]) {
      const [lat, lng] = ICELAND_ZIP_CENTROIDS[zip];
      location = { lat, lng };
      precision = 'zip_centroid';
    }
    if (!location) continue;

    const createdMs = hit.system?.created_at ? Date.parse(hit.system.created_at) : NaN;
    const startMs = startTime ? Date.parse(startTime) : NaN;
    const isPlanned =
      statusRaw === 'not-started' ||
      (Number.isFinite(startMs) && startMs > nowMs) ||
      (Number.isFinite(startMs) &&
        Number.isFinite(createdMs) &&
        startMs - createdMs > 30 * 60_000 &&
        Boolean(endTime));

    const heading = cleanText(hit.heading);
    const shortDesc = cleanText(hit.short_description);

    outages.push({
      id: 'is-veitur:' + uid,
      source_outage_id: uid,
      utility_id: 'is-veitur',
      utility_name: 'Veitur Utilities',
      source_platform: 'veitur-is-next-data',
      country: 'IS',
      region: 'IS-ALL',
      municipality: zip ? 'IS-' + zip : 'Reykjavík',
      area: heading ? heading.slice(0, 240) : null,
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : 'unknown',
      cause_raw: shortDesc ?? heading ?? 'Rafmagnslaust (electricity outage)',
      crew_status: statusRaw === 'work-in-progress' ? 'on_site' : 'unknown',
      crew_status_raw: cleanText(statusNode?.label) ?? (statusRaw || null),
      start_time: startTime,
      etr: endTime,
      source_updated_at: cleanText(hit.system?.created_at) ?? ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon,
      metadata: {
        zip,
        planned_start: isPlanned ? startTime : null,
        planned_end: isPlanned ? endTime : null,
        location_precision: precision,
        source_url: hit.url ? 'https://www.veitur.is' + hit.url : PAGE_URL,
      },
    });
  }

  return outages;
}

export class IsVeiturAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'is-veitur',
    utility_name: 'Veitur Utilities',
    country: 'IS',
    region: 'IS-ALL',
    source_platform: 'veitur-is-next-data',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const html = await fetchText(PAGE_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'text/html' },
    });
    if (!html) throw new Error('Veitur Iceland: empty HTML response');
    const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) {
      throw new Error('Veitur Iceland: __NEXT_DATA__ script tag not found');
    }
    const parsed = JSON.parse(m[1]) as {
      props?: { pageProps?: { content?: { hits?: VeiturHit[] } } };
    };
    const hits = parsed?.props?.pageProps?.content?.hits;
    if (!Array.isArray(hits)) {
      throw new Error('Veitur Iceland: __NEXT_DATA__ missing props.pageProps.content.hits');
    }
    const outages = normalizeVeiturHits(hits, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
