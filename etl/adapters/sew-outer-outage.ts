/**
 * Reusable SEW SmartCustomerMobile "Outer Outage" map adapter
 *
 * Powers public outage maps served by SEW SmartCustomerMobile portals, e.g.
 * Imperial Irrigation District (https://myaccount.iid.com/portal/OuterOutage.aspx).
 *
 * Official public JSON (no auth):
 *   POST {baseUrl}{path}            default path "/portal/OuterOutage.aspx/loadLatLongOuterOutage"
 *   Content-Type: application/json; charset=utf-8
 *   Body: {"Zipcode":"","IsPlannedOutage":"C","timeOffsetMinutes":480}
 *
 *   Response: {"d": "<json string>"} -> JSON.parse(d) =
 *     {
 *       Table1: [ { Outageid, ZipCode, OutageLatitude, OutageLongitude, Title, Area, STATUS,
 *                   RestorationTime, OutageReportInfo, Outagedate, Restorationdate, Circuit,
 *                   CustomerAffected, CityID, CityName, ServiceTypeID } ],
 *       Table:  [ { Outageid, ZipCode, Circuit, OrderBy, Latitude, Longitude } ],  // polygon vertices
 *       Table2: [ { Status, Message } ],   // Status 0 + Message when a tab has no outages
 *       listTotalOutage: []
 *     }
 *
 * IsPlannedOutage is the viewer's tab key, not a 0/1 flag: "C" = Current, "P" = Planned
 * (see key="C" / key="P" on the Current / Planned tabs and outageType == 'C' in
 * outer-outage-google.js). Numeric 0/1 values are treated as "not current" and return the
 * planned tab, so both tabs are requested with the string keys.
 *
 * ServiceTypeID: 1 = Power/Electric, 2 = Water, 3 = Gas (per GetOutageIcon / GetPolygonColor).
 * Only electric (1) rows are kept; rows without a ServiceTypeID are kept.
 *
 * IMPORTANT: never send a session cookie. A stale ASP.NET session cookie makes the portal
 * answer "Session has expired". Node fetch / curl send no cookies unless asked, and this
 * adapter never sets a Cookie header.
 *
 * Table holds polygons for many historical Outageids; only rings whose Outageid is in
 * Table1 are attached. Rings are grouped by Outageid (+ Circuit when populated), sorted by
 * OrderBy, split when OrderBy restarts, closed, and kept only with >= 3 distinct valid
 * WGS84 vertices.
 *
 * Timestamps such as "12/28/26 09:00 AM" are naive local times in the configured timezone.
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
import { polygonCentroid } from '../utils/geo.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface SewOuterOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Portal origin, e.g. "https://myaccount.iid.com" */
  baseUrl: string;
  /** Endpoint path (default "/portal/OuterOutage.aspx/loadLatLongOuterOutage") */
  path?: string;
  /** IANA timezone for naive local timestamps such as "12/28/26 09:00 AM" */
  timezone?: string;
  /** timeOffsetMinutes sent in the request body (default 480) */
  timeOffsetMinutes?: number;
  /** Tab key for current outages (default "C") */
  currentKey?: string | number;
  /** Tab key for planned outages (default "P") */
  plannedKey?: string | number;
  /** Also request the planned tab (default true) */
  includePlanned?: boolean;
  /** ServiceTypeID values treated as electric (default [1]); rows lacking ServiceTypeID are kept */
  electricServiceTypeIds?: number[];
  /** Optional service-territory bounding box [minLat, minLng, maxLat, maxLng]; drops located outages outside it */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface SewOutageRow {
  Outageid?: string | number | null;
  ZipCode?: string | null;
  OutageLatitude?: number | string | null;
  OutageLongitude?: number | string | null;
  Title?: string | null;
  Area?: string | null;
  STATUS?: string | null;
  RestorationTime?: string | null;
  OutageReportInfo?: string | null;
  Outagedate?: string | null;
  Restorationdate?: string | null;
  Circuit?: string | null;
  CustomerAffected?: number | string | null;
  CityName?: string | null;
  ServiceTypeID?: number | string | null;
}

interface SewVertexRow {
  Outageid?: string | number | null;
  ZipCode?: string | null;
  Circuit?: string | null;
  OrderBy?: number | string | null;
  Latitude?: number | string | null;
  Longitude?: number | string | null;
}

interface SewInner {
  Table?: Array<SewVertexRow | null> | null;
  Table1?: Array<SewOutageRow | null> | null;
  Table2?: Array<{ Status?: number | string | null; Message?: string | null } | null> | null;
}

interface SewOuter {
  d?: string | SewInner | null;
}

interface Ring {
  circuit: string;
  pts: Array<{ order: number; lng: number; lat: number; seq: number }>;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function validLatLng(lat: number | null, lng: number | null): boolean {
  if (lat === null || lng === null) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
}

function idKey(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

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

/** Parses SEW local timestamps ("12/28/26 09:00 AM", "12/28/2026 9:00 AM", ISO) to ISO UTC. */
export function parseSewTime(value: unknown, timeZone: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).trim();
  if (!s || /^(null|undefined|n\/a|unknown|pending|tbd)$/i.test(s)) return null;
  if (/\b0001\b/.test(s)) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return toIsoUtc(s);

  let m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?$/
  );
  if (m) {
    const [, mo, d, yRaw, h = '0', mi = '00', se = '00', ap] = m;
    const y = yRaw.length === 2 ? 2000 + Number(yRaw) : Number(yRaw);
    const hh = to24h(Number(h), ap?.replace(/\./g, ''));
    return localDateTimeToIsoUtc(
      y + '-' + pad(Number(mo)) + '-' + pad(Number(d)) + ' ' + pad(hh) + ':' + mi + ':' + se,
      timeZone
    );
  }

  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/);
  if (m) {
    const [, y, mo, d, h = '0', mi = '00', se = '00', ap] = m;
    const hh = to24h(Number(h), ap);
    return localDateTimeToIsoUtc(y + '-' + mo + '-' + d + ' ' + pad(hh) + ':' + mi + ':' + se, timeZone);
  }

  return null;
}

function parseInner(outer: SewOuter | null, utilityId: string, tab: string): SewInner {
  if (!outer || typeof outer !== 'object' || outer.d === undefined || outer.d === null) {
    throw new Error('SEW OuterOutage response missing "d" for ' + utilityId + ' (' + tab + ')');
  }
  let inner: unknown = outer.d;
  if (typeof inner === 'string') {
    const dStr: string = inner;
    if (/session has expired/i.test(dStr)) {
      throw new Error('SEW OuterOutage session expired for ' + utilityId + ' (' + tab + ')');
    }
    try {
      inner = JSON.parse(inner);
    } catch {
      throw new Error(
        'SEW OuterOutage "d" is not JSON for ' + utilityId + ' (' + tab + '): ' + dStr.slice(0, 120)
      );
    }
  }
  if (!inner || typeof inner !== 'object') {
    throw new Error('SEW OuterOutage payload is not an object for ' + utilityId + ' (' + tab + ')');
  }
  return inner as SewInner;
}

function ringArea(ring: number[][]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}

function closeRing(coords: number[][]): number[][] | null {
  const distinct = new Set(coords.map((c) => c[0] + ',' + c[1]));
  if (distinct.size < 3) return null;
  const ring = coords.slice();
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  if (ring.length < 4) return null;
  return ring;
}

export class SewOuterOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly url: string;
  private readonly timezone: string;
  private readonly timeOffsetMinutes: number;
  private readonly currentKey: string | number;
  private readonly plannedKey: string | number;
  private readonly includePlanned: boolean;
  private readonly electricIds: Set<number>;
  private readonly bbox: [number, number, number, number] | null;
  private readonly timeoutMs: number;

  constructor(config: SewOuterOutageAdapterConfig) {
    const base = config.baseUrl.replace(/\/+$/, '');
    const path = config.path ?? '/portal/OuterOutage.aspx/loadLatLongOuterOutage';
    this.url = base + (path.startsWith('/') ? path : '/' + path);
    this.timezone = config.timezone ?? 'America/Los_Angeles';
    this.timeOffsetMinutes = config.timeOffsetMinutes ?? 480;
    this.currentKey = config.currentKey ?? 'C';
    this.plannedKey = config.plannedKey ?? 'P';
    this.includePlanned = config.includePlanned ?? true;
    this.electricIds = new Set(config.electricServiceTypeIds ?? [1]);
    this.bbox = config.bbox ?? null;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'sew-outer-outage',
    };
  }

  private async fetchTab(key: string | number, tab: string): Promise<SewInner> {
    const outer = await fetchJson<SewOuter>(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
      body: JSON.stringify({
        Zipcode: '',
        IsPlannedOutage: key,
        timeOffsetMinutes: this.timeOffsetMinutes,
      }),
      timeoutMs: this.timeoutMs,
    });
    return parseInner(outer, this.meta.utility_id, tab);
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const tabs: Array<{ inner: SewInner; planned: boolean }> = [];
    tabs.push({ inner: await this.fetchTab(this.currentKey, 'current'), planned: false });
    if (this.includePlanned) {
      tabs.push({ inner: await this.fetchTab(this.plannedKey, 'planned'), planned: true });
    }

    // Outageid -> rings (from whichever tab carried vertices for it)
    const ringsById = new Map<string, number[][][]>();
    for (const { inner } of tabs) {
      const grouped = this.groupVertices(inner.Table ?? []);
      for (const [id, rings] of grouped) {
        if (!ringsById.has(id)) ringsById.set(id, rings);
      }
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const { inner, planned } of tabs) {
      for (const row of inner.Table1 ?? []) {
        if (!row || typeof row !== 'object') continue;

        const svc = toNum(row.ServiceTypeID);
        if (svc !== null && !this.electricIds.has(svc)) continue;

        const lat = toNum(row.OutageLatitude);
        const lng = toNum(row.OutageLongitude);
        let location: GeoPoint | null = validLatLng(lat, lng)
          ? { lat: Number((lat as number).toFixed(6)), lng: Number((lng as number).toFixed(6)) }
          : null;

        const rings = (() => {
          const id = idKey(row.Outageid);
          return id ? ringsById.get(id) ?? null : null;
        })();
        let polygon: GeoPolygon | null = null;
        if (rings && rings.length > 0) {
          // NormalizedOutage.polygon is a GeoJSON Polygon; with several rings keep the largest.
          const best = rings.length === 1 ? rings[0] : rings.reduce((a, b) => (ringArea(b) > ringArea(a) ? b : a));
          polygon = { type: 'Polygon', coordinates: [best] };
        }
        if (!location && polygon) location = polygonCentroid(polygon);

        if (this.bbox && location) {
          const [minLat, minLng, maxLat, maxLng] = this.bbox;
          if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) {
            continue;
          }
        }

        const title = cleanText(row.Title);
        const report = cleanText(row.OutageReportInfo);
        const sourceOutageId =
          idKey(row.Outageid) ??
          stableHash([row.OutageLatitude, row.OutageLongitude, row.Outagedate, title].join('|'));
        if (dedup.has(sourceOutageId)) continue; // current tab wins over planned tab

        const outageType: OutageType =
          planned || /planned|scheduled/i.test((title ?? '') + ' ' + (report ?? '')) ? 'planned' : 'unplanned';

        const customers = toNum(row.CustomerAffected);
        const statusRaw = cleanText(row.STATUS);
        const causeRaw = title ?? report;
        const circuit = cleanText(row.Circuit);
        const areaText = cleanText(row.Area);
        const zip = cleanText(row.ZipCode);

        dedup.set(sourceOutageId, {
          id: this.meta.utility_id + ':' + sourceOutageId,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          country: this.meta.country,
          region: this.meta.region,
          municipality: cleanText(row.CityName),
          area: circuit ?? areaText ?? (zip ? 'ZIP ' + zip : null),
          outage_type: outageType,
          customers_affected: customers !== null ? Math.max(0, Math.round(customers)) : null,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: statusRaw && !planned ? normalizeCrewStatus(statusRaw) : 'unknown',
          crew_status_raw: statusRaw,
          start_time: parseSewTime(row.Outagedate, this.timezone),
          etr:
            parseSewTime(row.Restorationdate, this.timezone) ??
            parseSewTime(row.RestorationTime, this.timezone),
          source_updated_at: null,
          ingested_at: ingestedAt,
          location,
          polygon,
          source_platform: this.meta.source_platform,
        });
      }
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

  /** Groups Table vertices into closed rings keyed by Outageid. */
  private groupVertices(table: Array<SewVertexRow | null>): Map<string, number[][][]> {
    const byIdCircuit = new Map<string, Map<string, Ring>>();
    let seq = 0;
    for (const v of table) {
      seq++;
      if (!v || typeof v !== 'object') continue;
      const id = idKey(v.Outageid);
      if (!id) continue; // placeholder rows such as {"Outageid":null,...,"Message":"No Outage"}
      const lat = toNum(v.Latitude);
      const lng = toNum(v.Longitude);
      if (!validLatLng(lat, lng)) continue;
      const circuit = (v.Circuit ?? '').toString().trim();
      const order = toNum(v.OrderBy) ?? seq;
      let circuits = byIdCircuit.get(id);
      if (!circuits) {
        circuits = new Map();
        byIdCircuit.set(id, circuits);
      }
      let ring = circuits.get(circuit);
      if (!ring) {
        ring = { circuit, pts: [] };
        circuits.set(circuit, ring);
      }
      ring.pts.push({
        order,
        lng: Number((lng as number).toFixed(6)),
        lat: Number((lat as number).toFixed(6)),
        seq,
      });
    }

    const out = new Map<string, number[][][]>();
    for (const [id, circuits] of byIdCircuit) {
      const rings: number[][][] = [];
      for (const ring of circuits.values()) {
        const pts = ring.pts.slice().sort((a, b) => a.order - b.order || a.seq - b.seq);
        // Split into separate rings when OrderBy restarts (multiple rings sharing Outageid + Circuit).
        let current: number[][] = [];
        let prevOrder = -Infinity;
        const flush = () => {
          const closed = closeRing(current);
          if (closed) rings.push(closed);
          current = [];
        };
        for (const p of pts) {
          if (p.order <= prevOrder && current.length > 0) flush();
          current.push([p.lng, p.lat]);
          prevOrder = p.order;
        }
        flush();
      }
      if (rings.length > 0) out.set(id, rings);
    }
    return out;
  }
}
