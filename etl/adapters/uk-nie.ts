/**
 * Northern Ireland Electricity Networks (NIE Networks) Powercheck Adapter
 *
 * Covers all of Northern Ireland (~930k customers).
 * Endpoint: https://powercheck.nienetworks.co.uk/NIEPowerCheckerWebAPI/api/faults
 * Coordinates: Irish Grid (TM65 / EPSG:29902) -> converted to WGS84 (EPSG:4326).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

interface NieFault {
  outageId?: string | number | null;
  outageType?: string | null;
  point?: {
    coordinates?: string | null;
  } | null;
  startTime?: string | null;
  estRestoreTime?: string | null;
  estRestoreFullDateTime?: string | null;
  postCode?: string | null;
  fullPostCodes?: string | null;
  numCustAffected?: string | number | null;
  statusMessage?: string | null;
  causeMessage?: string | null;
  updatedTimeStamp?: string | null;
}

interface NieResponse {
  escalationInfo?: {
    escalated?: number;
    escalationMessage?: string;
  } | null;
  outageMessage?: NieFault[] | null;
}

const NIE_FAULTS_URL = 'https://powercheck.nienetworks.co.uk/NIEPowerCheckerWebAPI/api/faults';

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/**
 * Converts Irish Grid (TM65 / EPSG:29902, Airy Modified 1849) easting/northing
 * to WGS84 (EPSG:4326) latitude/longitude using the standard 7-parameter Helmert transform.
 */
export function irishGridToWgs84(
  easting: number,
  northing: number
): { lat: number; lng: number } | null {
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) return null;

  const a = 6377340.189;
  const b = 6356034.447;
  const F0 = 1.000035;
  const phi0 = (53.5 * Math.PI) / 180;
  const lam0 = (-8.0 * Math.PI) / 180;
  const N0 = 250000;
  const E0 = 200000;
  const e2 = 1 - (b * b) / (a * a);
  const n = (a - b) / (a + b);
  const n2 = n * n;
  const n3 = n2 * n;

  let phi = phi0;
  let M = 0;
  for (let i = 0; i < 10; i++) {
    phi = (northing - N0 - M) / (a * F0) + phi;
    const Ma = (1 + n + (5 / 4) * n2 + (5 / 4) * n3) * (phi - phi0);
    const Mb = (3 * n + 3 * n2 + (21 / 8) * n3) * Math.sin(phi - phi0) * Math.cos(phi + phi0);
    const Mc =
      ((15 / 8) * n2 + (15 / 8) * n3) * Math.sin(2 * (phi - phi0)) * Math.cos(2 * (phi + phi0));
    const Md = (35 / 24) * n3 * Math.sin(3 * (phi - phi0)) * Math.cos(3 * (phi + phi0));
    M = b * F0 * (Ma - Mb + Mc - Md);
    if (Math.abs(northing - N0 - M) < 1e-5) break;
  }

  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);
  const nu = (a * F0) / Math.sqrt(1 - e2 * sinPhi * sinPhi);
  const rho = (a * F0 * (1 - e2)) / Math.pow(1 - e2 * sinPhi * sinPhi, 1.5);
  const eta2 = nu / rho - 1;
  const secPhi = 1 / cosPhi;
  const tan2 = tanPhi * tanPhi;
  const tan4 = tan2 * tan2;
  const tan6 = tan4 * tan2;

  const VII = tanPhi / (2 * rho * nu);
  const VIII = (tanPhi / (24 * rho * Math.pow(nu, 3))) * (5 + 3 * tan2 + eta2 - 9 * tan2 * eta2);
  const IX = (tanPhi / (720 * rho * Math.pow(nu, 5))) * (61 + 90 * tan2 + 45 * tan4);
  const X = secPhi / nu;
  const XI = (secPhi / (6 * Math.pow(nu, 3))) * (nu / rho + 2 * tan2);
  const XII = (secPhi / (120 * Math.pow(nu, 5))) * (5 + 28 * tan2 + 24 * tan4);
  const XIIA = (secPhi / (5040 * Math.pow(nu, 7))) * (61 + 662 * tan2 + 1320 * tan4 + 720 * tan6);

  const dE = easting - E0;
  const phiTM = phi - VII * dE ** 2 + VIII * dE ** 4 - IX * dE ** 6;
  const lamTM = lam0 + X * dE - XI * dE ** 3 + XII * dE ** 5 - XIIA * dE ** 7;

  // Geodetic (Airy Modified 1849) -> Cartesian (ECEF)
  const sinP = Math.sin(phiTM);
  const cosP = Math.cos(phiTM);
  const v1 = a / Math.sqrt(1 - e2 * sinP * sinP);
  const x1 = v1 * cosP * Math.cos(lamTM);
  const y1 = v1 * cosP * Math.sin(lamTM);
  const z1 = (1 - e2) * v1 * sinP;

  // 7-parameter Helmert transform TM65 -> WGS84 (EPSG:29902 position vector convention)
  const tx = 482.5;
  const ty = -130.6;
  const tz = 564.6;
  const s = 1 + 8.15e-6;
  const arcsec = Math.PI / (180 * 3600);
  const rx = -1.042 * arcsec;
  const ry = -0.214 * arcsec;
  const rz = -0.631 * arcsec;

  const x2 = tx + s * (x1 - rz * y1 + ry * z1);
  const y2 = ty + s * (rz * x1 + y1 - rx * z1);
  const z2 = tz + s * (-ry * x1 + rx * y1 + z1);

  // Cartesian -> Geodetic (WGS84)
  const a2 = 6378137.0;
  const b2 = 6356752.314245;
  const e2w = 1 - (b2 * b2) / (a2 * a2);
  const p = Math.hypot(x2, y2);
  let phiW = Math.atan2(z2, p * (1 - e2w));
  for (let i = 0; i < 6; i++) {
    const sinW = Math.sin(phiW);
    const vW = a2 / Math.sqrt(1 - e2w * sinW * sinW);
    phiW = Math.atan2(z2 + e2w * vW * sinW, p);
  }
  const lamW = Math.atan2(y2, x2);

  const lat = (phiW * 180) / Math.PI;
  const lng = (lamW * 180) / Math.PI;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function parseNieCoordinates(raw: string | null | undefined): { lat: number; lng: number } | null {
  if (!raw || !raw.trim()) return null;
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return null;
  }
  const [x, y] = parts;
  // Already WGS84 lat,lng?
  if (x >= 53.5 && x <= 55.6 && y >= -8.5 && y <= -5.3) {
    return { lat: Number(x.toFixed(6)), lng: Number(y.toFixed(6)) };
  }
  // Irish Grid easting,northing (Northern Ireland spans roughly E 180000..370000, N 300000..460000)
  if (x > 100000 && y > 100000) {
    return irishGridToWgs84(x, y);
  }
  return null;
}

/**
 * Parses NIE UK timestamps like "11:24 AM, 25 Dec" or "6:35 PM, 25 Dec"
 * using rollover-safe year inference in Europe/London.
 */
function parseNieUkDateTime(raw: string | null | undefined, nowMs: number): string | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();
  if (/not available|update to follow|tbc|tbd|unknown/i.test(s)) return null;

  const m = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM),?\s+(\d{1,2})\s+([A-Za-z]{3})(?:\s+(\d{4}))?$/i);
  if (m) {
    const [, hStr, minStr, ampm, dayStr, monStr, yearStr] = m;
    const month = MONTHS[monStr.toLowerCase()];
    if (!month) return null;
    let hour = Number(hStr);
    if (ampm.toUpperCase() === 'PM' && hour < 12) hour += 12;
    if (ampm.toUpperCase() === 'AM' && hour === 12) hour = 0;

    const currentYear = new Date(nowMs).getUTCFullYear();
    const candidateYears = yearStr
      ? [Number(yearStr)]
      : [currentYear - 1, currentYear, currentYear + 1];

    let bestIso: string | null = null;
    let bestDiff = Infinity;
    for (const yr of candidateYears) {
      const localStr = `${yr}-${String(month).padStart(2, '0')}-${dayStr.padStart(2, '0')}T${String(hour).padStart(2, '0')}:${minStr}:00`;
      const iso = localDateTimeToIsoUtc(localStr, 'Europe/London');
      if (!iso) continue;
      const diff = Math.abs(Date.parse(iso) - nowMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIso = iso;
      }
    }
    return bestIso;
  }

  // Fallback for "DD/MM/YYYY HH:mm" in UK local time
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (dmy) {
    const [, dd, mm, yyyy, hh, mi, ss = '00'] = dmy;
    return localDateTimeToIsoUtc(
      `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi}:${ss}`,
      'Europe/London'
    );
  }

  return toIsoUtc(s);
}

export class UkNieAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-nie',
    utility_name: 'NIE Networks',
    country: 'GB',
    region: 'GB-NIR',
    source_platform: 'nie-powercheck',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();

    const resp = await fetchJson<NieResponse>(NIE_FAULTS_URL, {
      headers: {
        Accept: 'application/json',
        Referer: 'https://powercheck.nienetworks.co.uk/',
      },
      timeoutMs: 15_000,
    });

    const records = Array.isArray(resp?.outageMessage) ? resp.outageMessage : [];
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const rec of records) {
      const ref =
        rec.outageId !== null && rec.outageId !== undefined && String(rec.outageId).trim()
          ? String(rec.outageId).trim()
          : stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const rawType = cleanText(rec.outageType);
      const outageType: OutageType =
        rawType && /planned|psi|scheduled/i.test(rawType) ? 'planned' : 'unplanned';

      const parsedCust =
        typeof rec.numCustAffected === 'number'
          ? rec.numCustAffected
          : typeof rec.numCustAffected === 'string' && rec.numCustAffected.trim()
            ? Number(rec.numCustAffected.replace(/[^\d]/g, ''))
            : NaN;
      const customers = Number.isFinite(parsedCust) && parsedCust >= 0 ? parsedCust : null;

      const location = parseNieCoordinates(rec.point?.coordinates);
      const startTime = parseNieUkDateTime(rec.startTime, nowMs);
      const etr =
        parseNieUkDateTime(rec.estRestoreFullDateTime, nowMs) ??
        parseNieUkDateTime(rec.estRestoreTime, nowMs);
      const updatedAt = parseNieUkDateTime(rec.updatedTimeStamp, nowMs) ?? startTime ?? ingestedAt;

      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
      }

      const postcodes = cleanText(rec.fullPostCodes) ?? cleanText(rec.postCode);
      const causeRaw = cleanText(rec.causeMessage);
      const crewRaw = cleanText(rec.statusMessage);

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(rec.postCode),
        area: postcodes,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: customers === null,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: updatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: 930_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
