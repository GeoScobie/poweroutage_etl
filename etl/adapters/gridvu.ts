/**
 * Reusable ACS / CamHydro GridVu (2.1.x) Public Outage Map Adapter
 *
 * Powers utility outage maps built on GridVu, e.g. Lansing Board of Water & Light
 * (https://outages.lbwl.com/gridvu/).
 *
 * Official public JSON (no auth):
 *   GET {baseUrl}/GridVuServer/Public/getAllOutages
 *       -> { outageLst: [ { id, lat, lon, custAffected, planned, crewFlag, etr, date,
 *                           reason, location, area, streets, regions, substID } | null ] }
 *       With no active outages the server returns { "outageLst": [null] }; null items are skipped.
 *   GET {baseUrl}/GridVuServer/Public/getAllOutageDetails
 *       -> { outageLst: [ { id, plgnPts: { cnt, pts } } ] }  (optional; affected-area polygons)
 *
 * plgnPts.pts is a Google encoded polyline (precision 1e-5), decoded by the viewer's
 * GMap.decodeLine. Polygons with fewer than 3 vertices are ignored (same as the viewer).
 *
 * Coordinates are WGS84 lat/lon as used by the Google Maps viewer.
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { decodePolyline, latLngPairsToPolygon } from '../utils/geo.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface GridVuAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** GridVu origin, e.g. "https://outages.lbwl.com" (a trailing "/gridvu" path is tolerated) */
  baseUrl: string;
  /** IANA timezone for naive local timestamps such as "12/25/2026 3:04 PM" */
  timezone?: string;
  /** Optional service-territory bounding box [minLat, minLng, maxLat, maxLng]; drops located outages outside it */
  bbox?: [number, number, number, number];
  /** Fetch getAllOutageDetails for affected-area polygons (default true) */
  fetchDetails?: boolean;
  timeoutMs?: number;
  /** Scoped opt-in for GridVu hosts with an incomplete TLS certificate chain (e.g. Lubbock) */
  insecureTls?: boolean;
  /**
   * Mirror the public viewer's isOutageVisible(): drop records with excludeFlag=true and
   * records whose custAffected is <= 0. Needed for tenants such as Lubbock Power & Light,
   * whose getAllOutages returns historical restored/closed/excluded tickets alongside
   * active ones. Default false (Lansing BWL behaviour unchanged).
   */
  publicVisibilityFilter?: boolean;
  /**
   * Optional electric-only guard for multi-service municipal tenants: keep only records
   * whose subdiv equals this value (case-insensitive), e.g. "LPL Electric".
   */
  subdivisionFilter?: string;
}

interface GridVuOutage {
  id?: string | number | null;
  idf?: string | number | null;
  lat?: number | string | null;
  lon?: number | string | null;
  lng?: number | string | null;
  custAffected?: number | string | null;
  planned?: boolean | string | null;
  crewFlag?: boolean | string | null;
  etr?: string | number | null;
  date?: string | number | null;
  reason?: string | null;
  location?: string | null;
  area?: string | null;
  streets?: unknown;
  regions?: unknown;
  substID?: string | number | null;
  plgnPts?: unknown;
  excludeFlag?: boolean | string | null;
  subdiv?: string | null;
  status?: string | null;
}

interface GridVuListResponse {
  outageLst?: Array<GridVuOutage | null> | null;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return /^(true|yes|y|1)$/i.test(v.trim());
  return false;
}

function validPoint(lat: number | null, lng: number | null): GeoPoint | null {
  if (lat === null || lng === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  // GridVu uses 0 / -1 sentinels for ungeocoded outages.
  if (lat === 0 || lat === -1 || lng === 0 || lng === -1) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function to24h(h: number, ampm: string | undefined): number {
  if (!ampm) return h;
  const pm = /pm/i.test(ampm);
  if (pm && h < 12) return h + 12;
  if (!pm && h === 12) return 0;
  return h;
}

/**
 * Parses GridVu timestamps. Numeric epochs and ISO strings with offsets go through toIsoUtc;
 * naive US-style local strings ("MM/DD/YYYY h:mm AM", "YYYY-MM-DD HH:mm", "Mon DD, YYYY h:mm PM")
 * are interpreted in the configured timezone.
 */
export function parseGridVuTime(value: unknown, timeZone: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return toIsoUtc(value);
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s || /^(null|undefined|n\/a|unknown|pending|tbd)$/i.test(s)) return null;
  // Sentinel dates such as "September 10, 0001 12:00 AM EST".
  if (/\b0001\b/.test(s)) return null;

  if (/^\d{9,13}$/.test(s)) return toIsoUtc(Number(s));
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return toIsoUtc(s);

  let m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?(?:\s+[A-Z]{2,4})?$/
  );
  if (m) {
    const [, mo, d, y, h = '0', mi = '00', se = '00', ap] = m;
    const hh = to24h(Number(h), ap?.replace(/\./g, ''));
    return localDateTimeToIsoUtc(`${y}-${pad(Number(mo))}-${pad(Number(d))} ${pad(hh)}:${mi}:${se}`, timeZone);
  }

  m = s.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/
  );
  if (m) {
    const [, y, mo, d, h = '0', mi = '00', se = '00', ap] = m;
    const hh = to24h(Number(h), ap);
    return localDateTimeToIsoUtc(`${y}-${mo}-${d} ${pad(hh)}:${mi}:${se}`, timeZone);
  }

  m = s.match(
    /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?(?:\s+[A-Z]{2,4})?$/
  );
  if (m) {
    const [, mon, d, y, h = '0', mi = '00', se = '00', ap] = m;
    const mo = MONTHS[mon.slice(0, 3).toLowerCase()];
    if (!mo) return null;
    const hh = to24h(Number(h), ap?.replace(/\./g, ''));
    return localDateTimeToIsoUtc(`${y}-${pad(mo)}-${pad(Number(d))} ${pad(hh)}:${mi}:${se}`, timeZone);
  }

  return toIsoUtc(s);
}

function pointFromUnknown(p: unknown): [number, number] | null {
  let lat: number | null = null;
  let lng: number | null = null;
  if (Array.isArray(p) && p.length >= 2) {
    lat = toNum(p[0]);
    lng = toNum(p[1]);
  } else if (p && typeof p === 'object') {
    const o = p as Record<string, unknown>;
    lat = toNum(o.lat ?? o.latitude);
    lng = toNum(o.lon ?? o.lng ?? o.longitude);
  }
  const v = validPoint(lat, lng);
  return v ? [v.lat, v.lng] : null;
}

/** Builds a GeoJSON polygon from GridVu plgnPts ({cnt, pts} encoded polyline, or point arrays). */
export function gridVuPolygon(plgnPts: unknown): GeoPolygon | null {
  if (plgnPts === null || plgnPts === undefined) return null;
  let pairs: Array<[number, number]> = [];

  if (typeof plgnPts === 'string') {
    pairs = decodePolyline(plgnPts);
  } else if (Array.isArray(plgnPts)) {
    for (const p of plgnPts) {
      const pt = pointFromUnknown(p);
      if (pt) pairs.push(pt);
    }
  } else if (typeof plgnPts === 'object') {
    const o = plgnPts as Record<string, unknown>;
    if (typeof o.pts === 'string') {
      pairs = decodePolyline(o.pts);
    } else if (Array.isArray(o.pts)) {
      for (const p of o.pts) {
        const pt = pointFromUnknown(p);
        if (pt) pairs.push(pt);
      }
    }
  }

  const valid = pairs.filter(
    ([lat, lng]) =>
      Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  );
  // Drop a closing vertex before counting distinct vertices.
  const distinct = new Set(valid.map(([lat, lng]) => `${lat},${lng}`));
  if (distinct.size < 3) return null;
  return latLngPairsToPolygon(valid);
}

function streetsText(v: unknown): string | null {
  if (typeof v === 'string') return cleanText(v);
  if (Array.isArray(v)) {
    const parts = v
      .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? (x as Record<string, unknown>).name : null))
      .map((x) => cleanText(x))
      .filter((x): x is string => x !== null);
    return parts.length ? parts.join(', ') : null;
  }
  return null;
}

export class GridVuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly outagesUrl: string;
  private readonly detailsUrl: string;
  private readonly timezone: string;
  private readonly bbox: [number, number, number, number] | null;
  private readonly fetchDetails: boolean;
  private readonly timeoutMs: number;
  private readonly insecureTls: boolean;
  private readonly publicVisibilityFilter: boolean;
  private readonly subdivisionFilter: string | null;

  constructor(config: GridVuAdapterConfig) {
    const base = config.baseUrl.replace(/\/+$/, '').replace(/\/gridvu$/i, '');
    this.outagesUrl = `${base}/GridVuServer/Public/getAllOutages`;
    this.detailsUrl = `${base}/GridVuServer/Public/getAllOutageDetails`;
    this.timezone = config.timezone ?? 'UTC';
    this.bbox = config.bbox ?? null;
    this.fetchDetails = config.fetchDetails ?? true;
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.insecureTls = config.insecureTls ?? false;
    this.publicVisibilityFilter = config.publicVisibilityFilter ?? false;
    this.subdivisionFilter = config.subdivisionFilter?.trim().toLowerCase() || null;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'gridvu',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<GridVuListResponse>(this.outagesUrl, {
      timeoutMs: this.timeoutMs,
      insecureTls: this.insecureTls,
    });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`GridVu getAllOutages returned an unexpected payload for ${this.meta.utility_id}`);
    }
    if (raw.outageLst !== undefined && raw.outageLst !== null && !Array.isArray(raw.outageLst)) {
      throw new Error(`GridVu outageLst is not an array for ${this.meta.utility_id}`);
    }
    const items = (Array.isArray(raw.outageLst) ? raw.outageLst : []).filter(
      (o): o is GridVuOutage => o !== null && typeof o === 'object'
    );

    // Polygons are optional enrichment; a details failure must not drop point outages.
    const polygons = new Map<string, GeoPolygon>();
    if (this.fetchDetails && items.length > 0) {
      try {
        const details = await fetchJson<GridVuListResponse>(this.detailsUrl, {
          timeoutMs: this.timeoutMs,
          insecureTls: this.insecureTls,
        });
        const list = Array.isArray(details?.outageLst) ? details!.outageLst! : [];
        for (const d of list) {
          if (!d || typeof d !== 'object') continue;
          const id = d.id ?? d.idf;
          if (id === null || id === undefined) continue;
          const poly = gridVuPolygon(d.plgnPts);
          if (poly) polygons.set(String(id).trim(), poly);
        }
      } catch {
        // ignore: polygons are best-effort
      }
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const o of items) {
      if (this.publicVisibilityFilter) {
        // Same rule as GridVu Public.prototype.isOutageVisible.
        if (toBool(o.excludeFlag)) continue;
        const c = toNum(o.custAffected);
        if (c === null || c <= 0) continue;
      }
      if (this.subdivisionFilter) {
        const subdiv = typeof o.subdiv === 'string' ? o.subdiv.trim().toLowerCase() : '';
        if (subdiv !== this.subdivisionFilter) continue;
      }
      const lat = toNum(o.lat);
      const lng = toNum(o.lon ?? o.lng);
      const location = validPoint(lat, lng);

      if (this.bbox && location) {
        const [minLat, minLng, maxLat, maxLng] = this.bbox;
        if (
          location.lat < minLat ||
          location.lat > maxLat ||
          location.lng < minLng ||
          location.lng > maxLng
        ) {
          continue;
        }
      }

      const custRaw = toNum(o.custAffected);
      const customers = custRaw !== null ? Math.max(0, Math.round(custRaw)) : null;

      const idRaw = o.id ?? o.idf;
      const sourceOutageId =
        idRaw !== null && idRaw !== undefined && String(idRaw).trim()
          ? String(idRaw).trim()
          : stableHash(`${lat}|${lng}|${String(o.date ?? '')}|${customers}`);
      if (dedup.has(sourceOutageId)) continue;

      const outageType: OutageType = toBool(o.planned) ? 'planned' : 'unplanned';
      const reason = cleanText(o.reason);
      const causeRaw = reason && /^(n\/a|null|unknown)$/i.test(reason) ? null : reason;
      const crewAssigned = toBool(o.crewFlag);
      const crewRaw = crewAssigned ? 'Crew assigned' : null;

      const polygon =
        polygons.get(sourceOutageId) ?? (o.plgnPts !== undefined ? gridVuPolygon(o.plgnPts) : null);

      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: cleanText(o.area) ?? streetsText(o.streets) ?? cleanText(o.location),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: crewRaw ? normalizeCrewStatus(crewRaw) : 'unknown',
        crew_status_raw: crewRaw,
        start_time: parseGridVuTime(o.date, this.timezone),
        etr: parseGridVuTime(o.etr, this.timezone),
        source_updated_at: null,
        ingested_at: ingestedAt,
        location,
        polygon: polygon ?? null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
