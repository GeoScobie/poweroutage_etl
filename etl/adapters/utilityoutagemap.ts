/**
 * Reusable Utility Outage Map (utilityoutagemap.com) Adapter
 *
 * Public, zero-auth JSON used by each utility's own hosted outage map, e.g.
 *   GET https://utilityoutagemap.com/api/outages/{orgId}?showProposed=false
 *   -> { outageEvents: [...], proposedOutageEvents: [...] }
 *
 * Event fields (from the platform's site.js): outageId, outageStart,
 * numImpactedMeters (currently out), numOriginalImpactedMeters, planned, cause,
 * crewsDispatched, estimatedRestoration, estimatedStart, averageLatitude,
 * averageLongitude, boundaryLocations [{ x: lng, y: lat }], isProposed.
 * outageStart "0001-01-01T00:00:00" is the platform's "unknown" sentinel.
 * Zoneless timestamps are utility-local wall time (config.timezone).
 *
 * Always poll the official utility source. No aggregators. powercut.io excluded.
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
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface UtilityOutageMapAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Platform organization id, e.g. 1125 for Kirkwood Electric */
  orgId: number;
  /** IANA timezone for zoneless timestamps, e.g. "America/Chicago" */
  timezone: string;
  bbox?: [number, number, number, number];
  /** Include proposedOutageEvents (maps that set showProposed=true) */
  includeProposed?: boolean;
  /** Drop outage locations outside the configured service territory bbox */
  enforceBbox?: boolean;
  timeoutMs?: number;
  baseUrl?: string;
}

interface BoundaryPoint {
  x?: number | string | null;
  y?: number | string | null;
}

export interface UtilityOutageMapEvent {
  outageId?: number | string | null;
  outageStart?: string | null;
  numImpactedMeters?: number | null;
  numOriginalImpactedMeters?: number | null;
  planned?: boolean | null;
  cause?: string | null;
  crewsDispatched?: boolean | null;
  estimatedRestoration?: string | null;
  estimatedStart?: string | null;
  averageLatitude?: number | string | null;
  averageLongitude?: number | string | null;
  boundaryLocations?: BoundaryPoint[] | null;
  isProposed?: boolean | null;
}

export interface UtilityOutageMapPayload {
  outageEvents?: UtilityOutageMapEvent[] | null;
  proposedOutageEvents?: UtilityOutageMapEvent[] | null;
}

export function utilityOutageMapUrl(orgId: number, includeProposed = false, baseUrl = 'https://utilityoutagemap.com'): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/outages/${orgId}?showProposed=${includeProposed ? 'true' : 'false'}`;
}

/** Platform timestamps: sentinel dates -> null; zoneless -> utility-local. */
export function utilityOutageMapTime(value: unknown, timezone: string): string | null {
  if (typeof value !== 'string') return typeof value === 'number' ? toIsoUtc(value) : null;
  const trimmed = value.trim();
  if (!trimmed || /^0{3}1-01-01/.test(trimmed) || /^1900-01-01/.test(trimmed)) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) return toIsoUtc(trimmed);
  return localDateTimeToIsoUtc(trimmed, timezone);
}

function validPoint(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

function boundaryPolygon(points: BoundaryPoint[] | null | undefined): GeoPolygon | null {
  if (!Array.isArray(points) || points.length < 3) return null;
  const ring: number[][] = [];
  for (const p of points) {
    const lng = Number(p?.x);
    const lat = Number(p?.y);
    if (p?.x === null || p?.x === undefined || p?.y === null || p?.y === undefined) return null;
    if (!validPoint(lat, lng)) return null;
    ring.push([lng, lat]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
  if (ring.length < 4) return null;
  return { type: 'Polygon', coordinates: [ring] };
}

function inBbox(pt: GeoPoint, bbox: [number, number, number, number]): boolean {
  const [s, w, n, e] = bbox;
  return pt.lat >= s && pt.lat <= n && pt.lng >= w && pt.lng <= e;
}

function intOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

export function parseUtilityOutageMapPayload(
  payload: UtilityOutageMapPayload,
  meta: AdapterMetadata,
  opts: { timezone: string; includeProposed?: boolean; enforceBbox?: boolean; ingestedAt: string },
): AdapterExtractResult {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.outageEvents)) {
    throw new Error(`Utility Outage Map response for ${meta.utility_id} lacks an outageEvents array`);
  }
  const events: Array<{ ev: UtilityOutageMapEvent; proposed: boolean }> = payload.outageEvents.map((ev) => ({ ev, proposed: false }));
  if (opts.includeProposed && Array.isArray(payload.proposedOutageEvents)) {
    for (const ev of payload.proposedOutageEvents) events.push({ ev, proposed: true });
  }

  const dedup = new Map<string, NormalizedOutage>();
  for (const { ev, proposed } of events) {
    if (!ev || typeof ev !== 'object') continue;
    if (!opts.includeProposed && ev.isProposed === true) continue;
    const current = intOrNull(ev.numImpactedMeters);
    const original = intOrNull(ev.numOriginalImpactedMeters);
    const customers = current ?? original;
    // Restored events can linger with nobody still out.
    if (current !== null && current <= 0) continue;

    const polygon = boundaryPolygon(ev.boundaryLocations);
    let location: GeoPoint | null = null;
    const lat = Number(ev.averageLatitude);
    const lng = Number(ev.averageLongitude);
    if (ev.averageLatitude != null && ev.averageLongitude != null && validPoint(lat, lng)) {
      location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    } else if (polygon) {
      location = polygonCentroid(polygon);
    }
    if (location && opts.enforceBbox && meta.bbox && !inBbox(location, meta.bbox)) location = null;

    const rawId = ev.outageId;
    const sourceOutageId =
      rawId !== null && rawId !== undefined && String(rawId).trim()
        ? String(rawId).trim()
        : stableHash(JSON.stringify([location, ev.outageStart, customers]));
    if (dedup.has(sourceOutageId)) continue;

    const outageType: OutageType = ev.planned === true ? 'planned' : 'unplanned';
    const causeRaw = cleanText(ev.cause);
    const crew = ev.crewsDispatched === true;

    dedup.set(sourceOutageId, {
      id: `${meta.utility_id}:${sourceOutageId}`,
      source_outage_id: sourceOutageId,
      utility_id: meta.utility_id,
      utility_name: meta.utility_name,
      source_platform: meta.source_platform,
      country: meta.country,
      region: meta.region,
      municipality: null,
      area: null,
      outage_type: outageType,
      customers_affected: customers,
      customers_affected_masked: false,
      cause_category: normalizeCause(causeRaw, outageType),
      cause_raw: causeRaw,
      crew_status: crew ? 'assigned' : 'unknown',
      crew_status_raw: crew ? 'Crews dispatched' : null,
      start_time: utilityOutageMapTime(ev.outageStart, opts.timezone) ?? (outageType === 'planned' ? utilityOutageMapTime(ev.estimatedStart, opts.timezone) : null),
      etr: utilityOutageMapTime(ev.estimatedRestoration, opts.timezone),
      source_updated_at: opts.ingestedAt,
      ingested_at: opts.ingestedAt,
      location,
      polygon,
      metadata: { proposed: proposed || ev.isProposed === true, customers_original: original },
    });
  }

  const outages = Array.from(dedup.values());
  const reported = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
  return {
    source_updated_at: opts.ingestedAt,
    customers_served: null,
    customers_affected_reported: reported,
    outages_reported: outages.length,
    outages,
  };
}

export class UtilityOutageMapAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly url: string;
  private readonly timezone: string;
  private readonly includeProposed: boolean;
  private readonly enforceBbox: boolean;
  private readonly timeoutMs: number;

  constructor(config: UtilityOutageMapAdapterConfig) {
    this.includeProposed = config.includeProposed ?? false;
    this.enforceBbox = config.enforceBbox ?? false;
    this.timezone = config.timezone;
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.url = utilityOutageMapUrl(config.orgId, this.includeProposed, config.baseUrl);
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'utilityoutagemap',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const payload = await fetchJson<UtilityOutageMapPayload>(this.url, {
      timeoutMs: this.timeoutMs,
      headers: { Accept: 'application/json' },
    });
    if (!payload) throw new Error(`Utility Outage Map returned an empty response for ${this.meta.utility_id}`);
    return parseUtilityOutageMapPayload(payload, this.meta, {
      timezone: this.timezone,
      includeProposed: this.includeProposed,
      enforceBbox: this.enforceBbox,
      ingestedAt,
    });
  }
}
