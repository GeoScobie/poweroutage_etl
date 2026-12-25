/**
 * Shared New Zealand Electricity Distribution Business (EDB) ETL Helpers
 *
 * - Pacific/Auckland (NZST UTC+12 / NZDT UTC+13) DST-aware timestamp parsing
 * - Strict NZ WGS84 bounds validation ([-47.5..-34.0, 166.0..179.0])
 * - NZ privacy-masked customer count parsing ("< 5", "1-10", "3 or less")
 * - NZ town/locality coordinate lookup (for non-spatial feeds like Network Tasman)
 * - Resilient HTTP fetch that parses JSON even when served as text/html
 */

import type { GeoPoint, GeoPolygon } from '../types.ts';
import { polygonCentroid } from './geo.ts';
import {
  fetchText,
  fetchViaCurl,
  getWarpProxyUrl,
  validateProxyUrl,
  type FetchOptions,
} from './http.ts';
import { cleanText, localDateTimeToIsoUtc, toIsoUtc } from './normalize.ts';

export const NZ_TIMEZONE = 'Pacific/Auckland';

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const NZ_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-NZ,en;q=0.9',
};

export function isValidNzPoint(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -47.5 &&
    lat <= -34.0 &&
    lng >= 166.0 &&
    lng <= 179.0
  );
}

export function makeNzPoint(rawLat: unknown, rawLng: unknown): GeoPoint | null {
  if (rawLat === null || rawLat === undefined || rawLng === null || rawLng === undefined) {
    return null;
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!isValidNzPoint(lat, lng)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

export function sanitizeNzPolygon(rawRings: unknown): GeoPolygon | null {
  if (!Array.isArray(rawRings) || rawRings.length === 0) return null;
  const cleanRings: number[][][] = [];

  for (const rawRing of rawRings) {
    if (!Array.isArray(rawRing) || rawRing.length < 3) continue;
    const ring: number[][] = [];
    for (const pt of rawRing) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lng = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!isValidNzPoint(lat, lng)) continue;
      ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
    }
    if (ring.length < 3) continue;
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
    if (ring.length >= 4) cleanRings.push(ring);
  }

  return cleanRings.length > 0 ? { type: 'Polygon', coordinates: cleanRings } : null;
}

export function nzPolygonCentroid(polygon: GeoPolygon | null): GeoPoint | null {
  if (!polygon) return null;
  const pt = polygonCentroid(polygon);
  if (!pt || !isValidNzPoint(pt.lat, pt.lng)) return null;
  return { lat: Number(pt.lat.toFixed(6)), lng: Number(pt.lng.toFixed(6)) };
}

export function extractNzGeometry(
  rawGeom: unknown,
  rawLat?: unknown,
  rawLng?: unknown
): { location: GeoPoint | null; polygon: GeoPolygon | null } {
  let polygon: GeoPolygon | null = null;
  let location: GeoPoint | null = null;

  if (rawGeom && typeof rawGeom === 'object') {
    if (Array.isArray(rawGeom) && rawGeom.length >= 3) {
      const ring = (rawGeom as Array<Record<string, unknown>>)
        .map((pt) => [Number(pt.lng ?? pt.lon ?? pt.longitude), Number(pt.lat ?? pt.latitude)])
        .filter(([lng, lat]) => isValidNzPoint(lat, lng));
      if (ring.length >= 3) {
        polygon = sanitizeNzPolygon([ring]);
        location = nzPolygonCentroid(polygon);
      }
    } else {
      const g = rawGeom as Record<string, unknown>;
      if (g.type === 'Point' && Array.isArray(g.coordinates) && g.coordinates.length >= 2) {
        location = makeNzPoint(g.coordinates[1], g.coordinates[0]);
      } else if (
        g.type === 'MultiPoint' &&
        Array.isArray(g.coordinates) &&
        Array.isArray(g.coordinates[0])
      ) {
        const pt = g.coordinates[0] as unknown[];
        location = makeNzPoint(pt[1], pt[0]);
      } else if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
        polygon = sanitizeNzPolygon(g.coordinates);
        location = nzPolygonCentroid(polygon);
      } else if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
        // Pick the polygon with the largest vertex count as primary outer polygon
        let best: GeoPolygon | null = null;
        let bestLen = 0;
        for (const polyCoords of g.coordinates as unknown[]) {
          const candidate = sanitizeNzPolygon(polyCoords);
          if (candidate && candidate.coordinates[0].length > bestLen) {
            best = candidate;
            bestLen = candidate.coordinates[0].length;
          }
        }
        polygon = best;
        location = nzPolygonCentroid(polygon);
      } else if (Array.isArray(g.rings) && g.rings.length > 0) {
        polygon = sanitizeNzPolygon(g.rings);
        location = nzPolygonCentroid(polygon);
      }
    }
  }

  if (!location) {
    location = makeNzPoint(rawLat, rawLng);
  }

  return { location, polygon };
}

export function getNzEgressProxyUrl(): string | null {
  const raw = process.env.NZ_EGRESS_PROXY_URL?.trim();
  if (!raw) return null;
  return validateProxyUrl(raw);
}

export async function fetchNzText(
  url: string,
  options: FetchOptions & { origin?: string; referer?: string; preferNzProxy?: boolean } = {}
): Promise<string | null> {
  const { origin, referer, preferNzProxy = false, headers = {}, ...rest } = options;
  const mergedHeaders: Record<string, string> = {
    ...NZ_BROWSER_HEADERS,
    ...(origin ? { Origin: origin, Referer: referer ?? `${origin.replace(/\/+$/, '')}/` } : referer ? { Referer: referer } : {}),
    ...headers,
  };

  const nzProxy = getNzEgressProxyUrl();
  if (preferNzProxy && nzProxy) {
    return fetchViaCurl(url, { ...rest, headers: mergedHeaders, proxyUrl: nzProxy });
  }

  try {
    return await fetchText(url, { ...rest, headers: mergedHeaders });
  } catch (primaryErr) {
    // 1) Direct libcurl first: its TLS fingerprint often passes WAF 403s that
    //    block Node's undici (e.g. Westpower / Network Tasman from OVH).
    try {
      const direct = await fetchViaCurl(url, {
        ...rest,
        headers: mergedHeaders,
        retries: 1,
      });
      if (direct !== null) return direct;
    } catch {
      // continue to proxy fallbacks
    }

    // 2) NZ egress proxy, if configured.
    if (nzProxy) {
      try {
        const viaNz = await fetchViaCurl(url, {
          ...rest,
          headers: mergedHeaders,
          retries: 1,
          proxyUrl: nzProxy,
        });
        if (viaNz !== null) return viaNz;
      } catch {
        // continue to WARP fallback
      }
    }

    // 3) Preserve the previous WARP fallback as a last resort.
    const warpProxy = getWarpProxyUrl();
    if (warpProxy && warpProxy !== nzProxy) {
      try {
        const viaWarp = await fetchViaCurl(url, {
          ...rest,
          headers: mergedHeaders,
          retries: 1,
          proxyUrl: warpProxy,
        });
        if (viaWarp !== null) return viaWarp;
      } catch {
        // fall through
      }
    }

    throw primaryErr;
  }
}

/**
 * Fetches text and parses as JSON regardless of Content-Type (several NZ EDBs
 * serve JSON payloads with Content-Type: text/html).
 */
export async function fetchNzJson<T = unknown>(
  url: string,
  options: FetchOptions & { origin?: string; referer?: string; preferNzProxy?: boolean } = {}
): Promise<T | null> {
  const text = await fetchNzText(url, {
    ...options,
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(options.headers ?? {}),
    },
  });
  if (text === null) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch (err) {
    throw new Error(
      `Invalid JSON from ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function to24Hour(hour: number, ampm?: string | null): number {
  if (!ampm) return hour;
  const upper = ampm.trim().toUpperCase();
  if (upper === 'PM' && hour < 12) return hour + 12;
  if (upper === 'AM' && hour === 12) return 0;
  return hour;
}

function currentNzYearMonth(): { year: number; month: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: NZ_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month) };
}

function inferNzYear(targetMonth: number): number {
  const { year, month } = currentNzYearMonth();
  if (month >= 11 && targetMonth <= 3) return year + 1;
  if (month === 1 && targetMonth === 12) return year - 1;
  return year;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Parses heterogeneous New Zealand utility timestamps into ISO-8601 UTC,
 * respecting NZST (+12) / NZDT (+13) via Pacific/Auckland.
 */
export function parseNzDateTime(
  raw: unknown,
  opts: { naiveIsUtc?: boolean } = {}
): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return toIsoUtc(raw);
  if (typeof raw !== 'string') return null;

  const s = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\b(NZDT|NZST)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^(none|n\/a|tbc|tbd|tba|unknown|pending|-)$/i.test(s)) return null;

  // 1. Explicit ISO with Z or timezone offset
  if (/^\d{4}-\d{2}-\d{2}T.*([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    return toIsoUtc(s);
  }

  // 2. ISO local without offset: "2026-12-25T14:30:00[.123]" or "2026-12-25 14:30"
  const isoLocal = s.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/
  );
  if (isoLocal) {
    const [, y, mo, d, h, mi, sec = '00'] = isoLocal;
    if (opts.naiveIsUtc) {
      return toIsoUtc(`${y}-${mo}-${d}T${pad2(Number(h))}:${mi}:${sec}Z`);
    }
    return localDateTimeToIsoUtc(
      `${y}-${mo}-${d} ${pad2(Number(h))}:${mi}:${sec}`,
      NZ_TIMEZONE
    );
  }

  // 3. Westpower dd/Mon/yy [HH:mm] or dd/Mon/yyyy [HH:mm] (e.g. "14/Jan/27 09:00", "15/Jan/27")
  const dMonY = s.match(
    /^(\d{1,2})\/([a-z]{3,9})\/(\d{2,4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (dMonY) {
    const [, dRaw, monStr, yRaw, hRaw = '0', mi = '00', sec = '00', ampm] = dMonY;
    const month = MONTHS[monStr.toLowerCase()];
    if (month) {
      const year = yRaw.length === 2 ? 2000 + Number(yRaw) : Number(yRaw);
      const h = to24Hour(Number(hRaw), ampm);
      return localDateTimeToIsoUtc(
        `${year}-${pad2(month)}-${pad2(Number(dRaw))} ${pad2(h)}:${mi}:${sec}`,
        NZ_TIMEZONE
      );
    }
  }

  // 4. NZ DD/MM/YYYY HH:mm [AM/PM] (e.g. MainPower "11/01/2027 08:30")
  const dmy = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (dmy) {
    const [, d, mo, y, hRaw = '0', mi = '00', sec = '00', ampm] = dmy;
    const first = Number(d);
    const second = Number(mo);
    const day = second > 12 && first <= 12 ? second : first;
    const month = second > 12 && first <= 12 ? first : second;
    const h = to24Hour(Number(hRaw), ampm);
    return localDateTimeToIsoUtc(
      `${y}-${pad2(month)}-${pad2(day)} ${pad2(h)}:${mi}:${sec}`,
      NZ_TIMEZONE
    );
  }

  // 5. CAP / FaultsAPI time-first: "2:00pm Tue 12 January [2027]" or "7:00 am Mon 11 Jan"
  const timeFirst = s.match(
    /^(\d{1,2}):(\d{2})\s*(am|pm)?[,\s]+(?:[a-z]{3,9}[,\s]+)?(\d{1,2})\s+([a-z]{3,9})(?:\s+(\d{4}))?$/i
  );
  if (timeFirst) {
    const [, hRaw, mi, ampm, dRaw, monStr, yRaw] = timeFirst;
    const month = MONTHS[monStr.toLowerCase()];
    if (month) {
      const year = yRaw ? Number(yRaw) : inferNzYear(month);
      const h = to24Hour(Number(hRaw), ampm);
      return localDateTimeToIsoUtc(
        `${year}-${pad2(month)}-${pad2(Number(dRaw))} ${pad2(h)}:${mi}:00`,
        NZ_TIMEZONE
      );
    }
  }

  // 6. Date-first: "26 Dec 12:29 AM" or "26 December 2026 14:30"
  const dateFirst = s.match(
    /^(?:[a-z]{3,9}[,\s]+)?(\d{1,2})\s+([a-z]{3,9})(?:[,\s]+(\d{4}))?[,\s]+(\d{1,2}):(\d{2})\s*(am|pm)?$/i
  );
  if (dateFirst) {
    const [, dRaw, monStr, yRaw, hRaw, mi, ampm] = dateFirst;
    const month = MONTHS[monStr.toLowerCase()];
    if (month) {
      const year = yRaw ? Number(yRaw) : inferNzYear(month);
      const h = to24Hour(Number(hRaw), ampm);
      return localDateTimeToIsoUtc(
        `${year}-${pad2(month)}-${pad2(Number(dRaw))} ${pad2(h)}:${mi}:00`,
        NZ_TIMEZONE
      );
    }
  }

  return toIsoUtc(s);
}

/**
 * Parses NZ customer/ICP counts including privacy masks ("< 5", "3 or less", "1-10").
 */
export function parseNzCustomerCount(raw: unknown): {
  count: number | null;
  masked: boolean;
} {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { count: Math.max(0, Math.round(raw)), masked: false };
  }
  if (typeof raw !== 'string') return { count: null, masked: false };
  const s = raw.replace(/,/g, '').trim();
  if (!s || /^(unknown|n\/a|tbc|tba|-)$/i.test(s)) return { count: null, masked: false };

  const lessMatch = s.match(
    /(?:<|less\s+than|fewer\s+than|under)\s*(\d+)|(\d+)\s+or\s+(?:less|fewer)/i
  );
  if (lessMatch) {
    const bound = Number(lessMatch[1] ?? lessMatch[2]);
    if (Number.isFinite(bound) && bound > 0) {
      return { count: Math.max(1, bound <= 3 ? bound : bound - 1), masked: true };
    }
  }

  const rangeMatch = s.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    const hi = Number(rangeMatch[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo) {
      return { count: Math.max(1, Math.round((lo + hi) / 2)), masked: true };
    }
  }

  const exact = s.match(/(\d+)/);
  if (exact) {
    return { count: Number(exact[1]), masked: false };
  }
  return { count: null, masked: false };
}

export function isNzInactiveStatus(
  statusRaw: string | null | undefined,
  descriptionRaw?: string | null
): boolean {
  const s = cleanText(statusRaw) ?? '';
  if (/^(complete|completed|restored|resolved|closed|cancelled|canceled)$/i.test(s)) {
    return true;
  }
  if (/\b(cancelled|canceled)\b/i.test(s)) {
    return true;
  }
  const desc = cleanText(descriptionRaw) ?? '';
  if (/^cancelled\b/i.test(desc)) return true;
  return false;
}

const NZ_LOCALITY_COORDS: Array<{ match: string; name: string; lat: number; lng: number }> = [
  // Northland
  { match: 'kaitaia', name: 'Kaitaia', lat: -35.1148, lng: 173.2637 },
  { match: 'kerikeri', name: 'Kerikeri', lat: -35.2283, lng: 173.9478 },
  { match: 'kaikohe', name: 'Kaikohe', lat: -35.4075, lng: 173.7997 },
  { match: 'whangarei', name: 'Whangārei', lat: -35.7275, lng: 174.3166 },
  { match: 'dargaville', name: 'Dargaville', lat: -35.9333, lng: 173.8667 },
  { match: 'waipu', name: 'Waipū', lat: -35.9833, lng: 174.45 },
  { match: 'mangapai', name: 'Mangapai', lat: -35.8256, lng: 174.2947 },
  // Auckland
  { match: 'warkworth', name: 'Warkworth', lat: -36.4, lng: 174.6667 },
  { match: 'albany', name: 'Auckland (North Shore)', lat: -36.7275, lng: 174.7061 },
  { match: 'auckland', name: 'Auckland', lat: -36.8485, lng: 174.7633 },
  { match: 'manukau', name: 'Manukau', lat: -36.9928, lng: 174.8799 },
  { match: 'papakura', name: 'Papakura', lat: -37.0654, lng: 174.9437 },
  // Waikato, Waipa & King Country
  { match: 'huntly', name: 'Huntly', lat: -37.5583, lng: 175.1583 },
  { match: 'ngaruawahia', name: 'Ngāruawāhia', lat: -37.6667, lng: 175.15 },
  { match: 'raglan', name: 'Raglan', lat: -37.8, lng: 174.8833 },
  { match: 'hamilton', name: 'Hamilton', lat: -37.787, lng: 175.2793 },
  { match: 'leamington', name: 'Leamington', lat: -37.9036, lng: 175.4658 },
  { match: 'cambridge', name: 'Cambridge', lat: -37.8894, lng: 175.4678 },
  { match: 'roto o rangi', name: 'Roto-o-rangi', lat: -37.9597, lng: 175.4578 },
  { match: 'te awamutu', name: 'Te Awamutu', lat: -38.0108, lng: 175.3242 },
  { match: 'kihikihi', name: 'Kihikihi', lat: -38.0358, lng: 175.3497 },
  { match: 'ohaupo', name: 'Ōhaupō', lat: -37.9167, lng: 175.3167 },
  { match: 'pirongia', name: 'Pirongia', lat: -37.9942, lng: 175.2019 },
  { match: 'honikiwi', name: 'Honikiwi', lat: -38.1333, lng: 175.1167 },
  { match: 'kawhia', name: 'Kāwhia', lat: -38.0667, lng: 174.8167 },
  { match: 'aotea', name: 'Aotea', lat: -38.0167, lng: 174.85 },
  { match: 'ngutunui', name: 'Ngutunui', lat: -38.0667, lng: 175.1167 },
  { match: 'otorohanga', name: 'Ōtorohanga', lat: -38.1833, lng: 175.2 },
  { match: 'te kuiti', name: 'Te Kūiti', lat: -38.335, lng: 175.1644 },
  { match: 'piopio', name: 'Piopio', lat: -38.4667, lng: 175.0167 },
  { match: 'mangakino', name: 'Mangakino', lat: -38.3667, lng: 175.7833 },
  { match: 'taumarunui', name: 'Taumarunui', lat: -38.8833, lng: 175.2667 },
  { match: 'turangi', name: 'Tūrangi', lat: -38.9897, lng: 175.8083 },
  { match: 'ohakune', name: 'Ohakune', lat: -39.4181, lng: 175.3986 },
  { match: 'raetihi', name: 'Raetihi', lat: -39.4272, lng: 175.2825 },
  // Hawke's Bay & Centralines
  { match: 'waipukurau', name: 'Waipukurau', lat: -39.995, lng: 176.5558 },
  { match: 'waipawa', name: 'Waipawa', lat: -39.9408, lng: 176.5889 },
  { match: 'takapau', name: 'Takapau', lat: -40.0256, lng: 176.3469 },
  { match: 'otane', name: 'Ōtāne', lat: -39.8878, lng: 176.6253 },
  { match: 'porangahau', name: 'Pōrangahau', lat: -40.2981, lng: 176.6119 },
  { match: 'wanstead', name: 'Wanstead', lat: -40.15, lng: 176.5667 },
  // Wellington
  { match: 'upper hutt', name: 'Upper Hutt', lat: -41.1244, lng: 175.0708 },
  { match: 'lower hutt', name: 'Lower Hutt', lat: -41.2092, lng: 174.9081 },
  { match: 'porirua', name: 'Porirua', lat: -41.1333, lng: 174.85 },
  { match: 'wellington', name: 'Wellington', lat: -41.2865, lng: 174.7762 },
  // Nelson, Tasman & Marlborough
  { match: 'collingwood', name: 'Collingwood', lat: -40.6775, lng: 172.6814 },
  { match: 'takaka', name: 'Tākaka', lat: -40.85, lng: 172.8 },
  { match: 'kaiteriteri', name: 'Kaiteriteri', lat: -41.0358, lng: 173.0167 },
  { match: 'riwaka', name: 'Riwaka', lat: -41.0786, lng: 172.9994 },
  { match: 'motueka', name: 'Motueka', lat: -41.1133, lng: 173.0117 },
  { match: 'upper moutere', name: 'Upper Moutere', lat: -41.2667, lng: 173.0 },
  { match: 'tasman', name: 'Tasman', lat: -41.1833, lng: 173.05 },
  { match: 'mapua', name: 'Māpua', lat: -41.2467, lng: 173.0956 },
  { match: 'appleby', name: 'Appleby', lat: -41.3017, lng: 173.1333 },
  { match: 'richmond', name: 'Richmond', lat: -41.3397, lng: 173.1842 },
  { match: 'hope', name: 'Hope', lat: -41.3578, lng: 173.1536 },
  { match: 'brightwater', name: 'Brightwater', lat: -41.3758, lng: 173.1119 },
  { match: 'wakefield', name: 'Wakefield', lat: -41.4044, lng: 173.0489 },
  { match: 'tapawera', name: 'Tapawera', lat: -41.3917, lng: 172.8167 },
  { match: 'st arnaud', name: 'St Arnaud', lat: -41.8031, lng: 172.8453 },
  { match: 'murchison', name: 'Murchison', lat: -41.8022, lng: 172.3264 },
  { match: 'stoke', name: 'Stoke', lat: -41.3144, lng: 173.2356 },
  { match: 'tahunanui', name: 'Tāhunanui', lat: -41.2878, lng: 173.2492 },
  { match: 'nelson', name: 'Nelson', lat: -41.2706, lng: 173.284 },
  { match: 'picton', name: 'Picton', lat: -41.2906, lng: 174.0061 },
  { match: 'blenheim', name: 'Blenheim', lat: -41.5134, lng: 173.9612 },
  // West Coast
  { match: 'greymouth', name: 'Greymouth', lat: -42.4504, lng: 171.2108 },
  { match: 'hokitika', name: 'Hokitika', lat: -42.7167, lng: 170.9667 },
  { match: 'arahura', name: 'Arahura Valley', lat: -42.6833, lng: 171.0333 },
  { match: 'franz josef', name: 'Franz Josef', lat: -43.3886, lng: 170.1819 },
  { match: 'fox glacier', name: 'Fox Glacier', lat: -43.4647, lng: 170.0178 },
  { match: 'haast', name: 'Haast', lat: -43.8811, lng: 169.0422 },
  { match: 'reefton', name: 'Reefton', lat: -42.1167, lng: 171.8667 },
  // Canterbury
  { match: 'kaikoura', name: 'Kaikōura', lat: -42.4008, lng: 173.6814 },
  { match: 'hanmer', name: 'Hanmer Springs', lat: -42.5219, lng: 172.8286 },
  { match: 'amberley', name: 'Amberley', lat: -43.1558, lng: 172.7311 },
  { match: 'rangiora', name: 'Rangiora', lat: -43.3036, lng: 172.5981 },
  { match: 'kaiapoi', name: 'Kaiapoi', lat: -43.3811, lng: 172.6556 },
  { match: 'oxford', name: 'Oxford', lat: -43.2975, lng: 172.1908 },
  { match: 'christchurch', name: 'Christchurch', lat: -43.5321, lng: 172.6362 },
  { match: 'rolleston', name: 'Rolleston', lat: -43.5947, lng: 172.3822 },
  { match: 'ashburton', name: 'Ashburton', lat: -43.9008, lng: 171.7492 },
  { match: 'methven', name: 'Methven', lat: -43.6331, lng: 171.6461 },
  { match: 'geraldine', name: 'Geraldine', lat: -44.0931, lng: 171.2442 },
  { match: 'temuka', name: 'Temuka', lat: -44.2456, lng: 171.2797 },
  { match: 'timaru', name: 'Timaru', lat: -44.397, lng: 171.2536 },
  { match: 'fairlie', name: 'Fairlie', lat: -44.1003, lng: 170.8294 },
  { match: 'waimate', name: 'Waimate', lat: -44.7336, lng: 171.0469 },
  { match: 'tekapo', name: 'Lake Tekapo', lat: -44.0047, lng: 170.4771 },
  { match: 'twizel', name: 'Twizel', lat: -44.2578, lng: 170.0989 },
  // North Otago
  { match: 'kurow', name: 'Kurow', lat: -44.7333, lng: 170.4667 },
  { match: 'omarama', name: 'Ōmārama', lat: -44.4917, lng: 169.9708 },
  { match: 'oamaru', name: 'Ōamaru', lat: -45.0975, lng: 170.9704 },
];

export function lookupNzLocalityGeo(
  text: string | null | undefined,
  fallback?: GeoPoint | null
): { location: GeoPoint | null; locality: string | null } {
  const norm = (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (norm) {
    for (const entry of NZ_LOCALITY_COORDS) {
      if (norm.includes(entry.match)) {
        return {
          location: { lat: entry.lat, lng: entry.lng },
          locality: entry.name,
        };
      }
    }
  }
  if (fallback && isValidNzPoint(fallback.lat, fallback.lng)) {
    return { location: fallback, locality: null };
  }
  return { location: null, locality: null };
}
