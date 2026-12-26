/**
 * El Paso Electric (EPE) — official outage map adapter (Texas + New Mexico)
 *
 * Official public map: https://outagemap.epelectric.com/ (Angular SPA).
 * Data endpoint used by the map (no login/cookies):
 *   POST https://starlit.epelectric.com/OmsApi/GetOutages
 *   Content-Type: application/json, body {}, header "x-api-key: <public frontend key>"
 *   (without the header the API answers 401).
 *
 * The response is an AES-256-GCM envelope: { "data": "<hex>", "iv": "<hex>" }.
 * Mirroring the SPA's decryption service:
 *   - key = UTF-8 bytes of the public frontend encryptionKey, padEnd(32, "0").substring(0, 32)
 *   - iv  = hex-decoded iv (12 bytes)
 *   - data = hex-decoded ciphertext with the 16-byte GCM auth tag appended (WebCrypto layout)
 *
 * Decrypted payload:
 *   {
 *     "lastUpdated": "12/26/2026 9:28:26 AM",          // America/Denver wall clock
 *     "outages": [ { "outageNo": 484025, "timeStamp": "12/26/2026 8:17:03 AM",
 *                    "customersAffected": 1, "latitude": 31.5866, "longitude": -106.1994,
 *                    "zipcode": "79836", "status": "ASSESSING",
 *                    "etr": "12/26/2026 10:30:00 AM" } ],
 *     "isStormSeason": false,
 *     "totalOutageCount": 2,
 *     "totalCustAffected": 2,
 *     "customersAffectedPerZipcode": [ { "zipcode": "79836", "customersAffected": 1 } ],
 *     "totalActiveCustomers": 468986
 *   }
 *
 * Bundle field usage: markers use outageNo / latitude / longitude / customersAffected;
 * the detail card shows customersAffected, status (ASSESSING, ASSIGNED, ENROUTE,
 * ARRIVED, COMPLETE), etr (estimated restoration) and timeStamp (outage start);
 * the ZIP search groups outages by zipcode. There is no per-outage polygon, cause,
 * planned flag, or city field (the only polygon is the static service-area outline).
 *
 * customers_served = live totalActiveCustomers; customers_affected_reported =
 * totalCustAffected; outages_reported = totalOutageCount.
 *
 * Always poll the official utility source. No aggregators.
 */

import { createDecipheriv } from 'node:crypto';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, normalizeCrewStatus } from '../utils/normalize.ts';

export interface EpeOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Endpoint URL (default EPE GetOutages) */
  url?: string;
  /** IANA timezone for naive local timestamps (default America/Denver) */
  timezone?: string;
  /** Optional service-territory bounding box [minLat, minLng, maxLat, maxLng] */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

export const EPE_OUTAGES_URL = 'https://starlit.epelectric.com/OmsApi/GetOutages';
// Public frontend configuration shipped to every browser by outagemap.epelectric.com.
const EPE_PUBLIC_API_KEY = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const EPE_PUBLIC_ENCRYPTION_KEY = "0u7@geM@p43ped0n3bYS7e3leC0n5u17";

const SOURCE_PLATFORM = 'epe-oms-aesgcm';

interface EpeOutage {
  outageNo?: unknown;
  timeStamp?: unknown;
  customersAffected?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  zipcode?: unknown;
  status?: unknown;
  etr?: unknown;
  [k: string]: unknown;
}

interface EpePayload {
  lastUpdated?: unknown;
  outages?: EpeOutage[] | null;
  isStormSeason?: unknown;
  totalOutageCount?: unknown;
  totalCustAffected?: unknown;
  customersAffectedPerZipcode?: unknown;
  totalActiveCustomers?: unknown;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(typeof v === 'string' ? v.replace(/,/g, '') : v);
  return Number.isFinite(n) ? n : null;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Parses EPE "M/D/YYYY h:mm[:ss] AM/PM" Mountain wall-clock strings to ISO UTC. */
export function parseEpeTime(value: unknown, timeZone = 'America/Denver'): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]\.?)?$/
  );
  if (!m) return null;
  const [, mo, d, y, h, mi = '00', se = '00', ap] = m;
  let hh = h === undefined ? 0 : Number(h);
  if (ap) {
    const pm = /p/i.test(ap);
    if (pm && hh < 12) hh += 12;
    if (!pm && hh === 12) hh = 0;
  }
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hh > 23) return null;
  return localDateTimeToIsoUtc(
    y + '-' + pad(month) + '-' + pad(day) + ' ' + pad(hh) + ':' + mi + ':' + se,
    timeZone
  );
}

function isHex(s: string): boolean {
  return s.length > 0 && s.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(s);
}

/** Decrypts an EPE { data, iv } AES-256-GCM envelope into its JSON text. */
export function decryptEpeEnvelope(
  envelope: { data: string; iv: string },
  encryptionKey: string = EPE_PUBLIC_ENCRYPTION_KEY
): string {
  if (!isHex(envelope.data) || !isHex(envelope.iv)) {
    throw new Error('EPE envelope has non-hex data/iv');
  }
  const key = Buffer.from(encryptionKey.padEnd(32, '0').substring(0, 32), 'utf8');
  const blob = Buffer.from(envelope.data, 'hex');
  if (blob.length <= 16) throw new Error('EPE envelope ciphertext too short');
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(0, blob.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'hex'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** Accepts the raw HTTP body (encrypted envelope or plain JSON) and returns the payload. */
export function decodeEpeBody(body: string): EpePayload {
  const t = body.trim().replace(/^\uFEFF/, '');
  if (!t) throw new Error('EPE returned an empty body');
  let parsed: unknown = JSON.parse(t);
  if (
    parsed &&
    typeof parsed === 'object' &&
    typeof (parsed as Record<string, unknown>).data === 'string' &&
    typeof (parsed as Record<string, unknown>).iv === 'string'
  ) {
    parsed = JSON.parse(decryptEpeEnvelope(parsed as { data: string; iv: string }));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EPE returned an unexpected payload');
  }
  return parsed as EpePayload;
}

export interface EpeParseStats {
  raw: number;
  skipped_null: number;
  skipped_duplicate: number;
  skipped_bad_coords: number;
  skipped_oob: number;
  lastUpdated: string | null;
  totalActiveCustomers: number | null;
  totalOutageCount: number | null;
  totalCustAffected: number | null;
}

export function parseEpePayload(
  payload: EpePayload,
  cfg: EpeOutageAdapterConfig,
  ingestedAt: string = new Date().toISOString()
): { outages: NormalizedOutage[]; stats: EpeParseStats; sourceUpdatedAt: string | null } {
  const stats: EpeParseStats = {
    raw: 0,
    skipped_null: 0,
    skipped_duplicate: 0,
    skipped_bad_coords: 0,
    skipped_oob: 0,
    lastUpdated: typeof payload.lastUpdated === 'string' ? payload.lastUpdated : null,
    totalActiveCustomers: num(payload.totalActiveCustomers),
    totalOutageCount: num(payload.totalOutageCount),
    totalCustAffected: num(payload.totalCustAffected),
  };
  if (payload.outages !== undefined && payload.outages !== null && !Array.isArray(payload.outages)) {
    throw new Error('EPE outages is not an array for ' + cfg.utility_id);
  }
  const list = Array.isArray(payload.outages) ? payload.outages : [];
  stats.raw = list.length;
  const tz = cfg.timezone ?? 'America/Denver';
  const sourceUpdatedAt = parseEpeTime(payload.lastUpdated, tz);

  const seen = new Set<string>();
  const outages: NormalizedOutage[] = [];
  for (const o of list) {
    if (!o || typeof o !== 'object') {
      stats.skipped_null++;
      continue;
    }
    const rawId = o.outageNo;
    if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
      stats.skipped_null++;
      continue;
    }
    const id = String(rawId).trim();
    if (seen.has(id)) {
      stats.skipped_duplicate++;
      continue;
    }

    let lat = num(o.latitude);
    let lng = num(o.longitude);
    if (lat === null || lng === null) {
      stats.skipped_bad_coords++;
      continue;
    }
    // Guard against swapped ordering (EPE territory is ~31.8N, ~106.4W).
    if (lat < 0 && lng > 0 && lng <= 90) [lat, lng] = [lng, lat];
    if (
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180 ||
      (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001)
    ) {
      stats.skipped_bad_coords++;
      continue;
    }
    if (cfg.bbox) {
      const [minLat, minLng, maxLat, maxLng] = cfg.bbox;
      if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) {
        stats.skipped_oob++;
        continue;
      }
    }
    seen.add(id);

    const statusRaw = cleanText(o.status);
    const zip = cleanText(o.zipcode);
    const cust = num(o.customersAffected);
    const location: GeoPoint = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };

    outages.push({
      id: cfg.utility_id + ':' + id,
      source_outage_id: id,
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      source_platform: SOURCE_PLATFORM,
      country: cfg.country,
      region: cfg.region,
      municipality: null,
      area: zip ? 'ZIP ' + zip : null,
      outage_type: 'unplanned',
      customers_affected: cust !== null && cust >= 0 ? Math.round(cust) : null,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: normalizeCrewStatus(statusRaw),
      crew_status_raw: statusRaw || null,
      start_time: parseEpeTime(o.timeStamp, tz),
      etr: parseEpeTime(o.etr, tz),
      source_updated_at: sourceUpdatedAt,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: zip ? { zipcode: zip } : undefined,
    });
  }
  return { outages, stats, sourceUpdatedAt };
}

export class EpeOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: EpeOutageAdapterConfig;
  private readonly url: string;

  constructor(cfg: EpeOutageAdapterConfig) {
    this.cfg = cfg;
    this.url = cfg.url ?? EPE_OUTAGES_URL;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: SOURCE_PLATFORM,
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const body = await fetchText(this.url, {
      method: 'POST',
      body: '{}',
      timeoutMs: this.cfg.timeoutMs ?? 20000,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'x-api-key': EPE_PUBLIC_API_KEY,
        Origin: 'https://outagemap.epelectric.com',
        Referer: 'https://outagemap.epelectric.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (body === null) throw new Error('EPE returned no body for ' + this.cfg.utility_id);
    const payload = decodeEpeBody(body);
    const { outages, stats, sourceUpdatedAt } = parseEpePayload(payload, this.cfg, ingestedAt);
    const extracted = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: sourceUpdatedAt,
      customers_served:
        stats.totalActiveCustomers !== null && stats.totalActiveCustomers > 0
          ? Math.round(stats.totalActiveCustomers)
          : null,
      customers_affected_reported:
        stats.totalCustAffected !== null ? Math.round(stats.totalCustAffected) : extracted,
      outages_reported:
        stats.totalOutageCount !== null ? Math.round(stats.totalOutageCount) : outages.length,
      outages,
    };
  }
}
