/**
 * Milsoft-style combined outage data adapter.
 *
 * Some utility-run viewers publish ONE combined static JSON instead of the
 * classic Milsoft DisSPatch files (/data/outages.json + /data/outageSummary.json):
 *   GET {baseUrl}/data/outagedata.json
 *   -> { generatedAt, summary: { customersServed, customersOutNow, updateTime, ... },
 *        outages: [...], outagePolygons: [...], plannedOutages: [...],
 *        plannedOutagePolygons: [...], boundaries: [...] }
 *
 * Outage records use the Milsoft field names (outageRecID, outagePoint {lat,lng},
 * customersOutNow, outageStartTime, estimatedTimeOfRestoral, outageModifiedTime,
 * cause, crewAssigned, isPlanned, outageEndTime).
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
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface MilsoftCombinedDataAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  baseUrl: string;
  /** Path of the combined file relative to baseUrl (default /data/outagedata.json) */
  dataPath?: string;
  bbox?: [number, number, number, number];
  enforceBbox?: boolean;
  timeoutMs?: number;
  /** Treat the feed as failed when generatedAt is older than this many minutes */
  maxGeneratedAgeMinutes?: number;
}

interface CombinedPoint {
  lat?: number | string | null;
  lng?: number | string | null;
}

export interface CombinedOutage {
  outageRecID?: string | number | null;
  outageRecId?: string | number | null;
  assessmentID?: string | number | null;
  id?: string | number | null;
  outagePoint?: CombinedPoint | null;
  customersOutNow?: number | null;
  customersOutInitially?: number | null;
  customersAffected?: number | null;
  isPlanned?: boolean | null;
  verified?: boolean | null;
  crewAssigned?: boolean | null;
  cause?: string | null;
  outageName?: string | null;
  outageStartTime?: string | null;
  outageModifiedTime?: string | null;
  outageEndTime?: string | null;
  estimatedTimeOfRestoral?: string | null;
}

interface CombinedPolygon {
  points?: { type?: string; coordinates?: unknown } | null;
  outageRecID?: string | number | null;
}

export interface CombinedOutageData {
  generatedAt?: string | null;
  summary?: {
    customersOutNow?: number | null;
    customersAffected?: number | null;
    customersServed?: number | null;
    updateTime?: string | null;
  } | null;
  outages?: CombinedOutage[] | null;
  outagePolygons?: CombinedPolygon[] | null;
  plannedOutages?: CombinedOutage[] | null;
  plannedOutagePolygons?: CombinedPolygon[] | null;
}

function pointOf(o: CombinedOutage): GeoPoint | null {
  const pt = o.outagePoint;
  if (!pt || pt.lat === null || pt.lat === undefined || pt.lng === null || pt.lng === undefined) return null;
  const lat = Number(pt.lat);
  const lng = Number(pt.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function closeRing(ring: unknown): number[][] | null {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const out: number[][] = [];
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    out.push([lng, lat]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([...first]);
  return out.length >= 4 ? out : null;
}

/** First polygon of a GeoJSON Polygon/MultiPolygon, as a GeoJSON Polygon. */
function toPolygon(geom: { type?: string; coordinates?: unknown } | null | undefined): GeoPolygon | null {
  if (!geom || !Array.isArray(geom.coordinates)) return null;
  let ringsRaw: unknown;
  if (geom.type === 'Polygon') ringsRaw = geom.coordinates;
  else if (geom.type === 'MultiPolygon') ringsRaw = (geom.coordinates as unknown[])[0];
  else return null;
  if (!Array.isArray(ringsRaw)) return null;
  const rings: number[][][] = [];
  for (const r of ringsRaw) {
    const closed = closeRing(r);
    if (closed) rings.push(closed);
  }
  return rings.length ? { type: 'Polygon', coordinates: rings } : null;
}

function intOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

export function parseCombinedOutageData(
  data: CombinedOutageData,
  meta: AdapterMetadata,
  opts: { ingestedAt: string; enforceBbox?: boolean; maxGeneratedAgeMinutes?: number },
): AdapterExtractResult {
  if (!data || typeof data !== 'object' || !Array.isArray(data.outages)) {
    throw new Error(`Combined outage data for ${meta.utility_id} lacks an outages array`);
  }
  const generated = toIsoUtc(data.generatedAt);
  if (opts.maxGeneratedAgeMinutes && generated) {
    const ageMin = (Date.parse(opts.ingestedAt) - Date.parse(generated)) / 60_000;
    if (ageMin > opts.maxGeneratedAgeMinutes) {
      throw new Error(`Combined outage data for ${meta.utility_id} is stale (generatedAt ${generated})`);
    }
  }
  const summary = data.summary ?? null;
  const sourceUpdatedAt = toIsoUtc(summary?.updateTime) ?? generated ?? opts.ingestedAt;

  const dedup = new Map<string, NormalizedOutage>();
  const ingest = (records: CombinedOutage[] | null | undefined, plannedDefault: boolean, polygons: CombinedPolygon[] | null | undefined) => {
    if (!Array.isArray(records)) return;
    records.forEach((o, idx) => {
      if (!o || typeof o !== 'object') return;
      if (o.outageEndTime) return; // restored
      const current = intOrNull(o.customersOutNow);
      const customers = current ?? intOrNull(o.customersAffected) ?? intOrNull(o.customersOutInitially);
      if (customers !== null && customers <= 0) return;

      let polygon: GeoPolygon | null = null;
      let location = pointOf(o);
      if (Array.isArray(polygons)) {
        const rawId = o.outageRecID ?? o.outageRecId ?? o.id;
        const match =
          rawId != null
            ? polygons.find((p) => p && p.outageRecID != null && String(p.outageRecID) === String(rawId))
            : undefined;
        const chosen = match ?? (polygons.length === records.length ? polygons[idx] : undefined);
        polygon = toPolygon(chosen?.points);
      }
      if (!location && polygon) location = polygonCentroid(polygon);
      if (location && opts.enforceBbox && meta.bbox) {
        const [s, w, n, e] = meta.bbox;
        if (location.lat < s || location.lat > n || location.lng < w || location.lng > e) location = null;
      }

      const rawId = o.outageRecID ?? o.outageRecId ?? o.assessmentID ?? o.id;
      const sourceOutageId =
        rawId !== null && rawId !== undefined && String(rawId).trim()
          ? `${plannedDefault ? 'planned-' : ''}${String(rawId).trim()}`
          : stableHash(JSON.stringify([location, o.outageStartTime, customers]));
      if (dedup.has(sourceOutageId)) return;

      const isPlanned = typeof o.isPlanned === 'boolean' ? o.isPlanned : plannedDefault;
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeRaw = cleanText(o.cause);
      const crew = o.crewAssigned === true;

      dedup.set(sourceOutageId, {
        id: `${meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: meta.utility_id,
        utility_name: meta.utility_name,
        source_platform: meta.source_platform,
        country: meta.country,
        region: meta.region,
        municipality: null,
        area: cleanText(o.outageName),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: crew ? 'assigned' : 'unknown',
        crew_status_raw: crew ? 'Crew assigned' : null,
        start_time: toIsoUtc(o.outageStartTime),
        etr: toIsoUtc(o.estimatedTimeOfRestoral),
        source_updated_at: toIsoUtc(o.outageModifiedTime) ?? sourceUpdatedAt,
        ingested_at: opts.ingestedAt,
        location,
        polygon,
        metadata: { verified: o.verified ?? null },
      });
    });
  };

  ingest(data.outages, false, data.outagePolygons);
  ingest(data.plannedOutages, true, data.plannedOutagePolygons);

  const outages = Array.from(dedup.values());
  const extracted = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
  const reported = intOrNull(summary?.customersOutNow) ?? extracted;
  const servedRaw = intOrNull(summary?.customersServed);
  return {
    source_updated_at: sourceUpdatedAt,
    customers_served: servedRaw !== null && servedRaw > 0 ? servedRaw : null,
    customers_affected_reported: reported,
    outages_reported: outages.length,
    outages,
  };
}

export class MilsoftCombinedDataAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly enforceBbox: boolean;
  private readonly maxGeneratedAgeMinutes?: number;

  constructor(config: MilsoftCombinedDataAdapterConfig) {
    const base = config.baseUrl.replace(/\/+$/, '');
    const path = config.dataPath ?? '/data/outagedata.json';
    this.url = base + (path.startsWith('/') ? path : '/' + path);
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.enforceBbox = config.enforceBbox ?? false;
    this.maxGeneratedAgeMinutes = config.maxGeneratedAgeMinutes;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'milsoft-combined',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<CombinedOutageData>(`${this.url}?_=${Date.now()}`, { timeoutMs: this.timeoutMs });
    if (!data) throw new Error(`Combined outage data for ${this.meta.utility_id} returned an empty response`);
    return parseCombinedOutageData(data, this.meta, {
      ingestedAt,
      enforceBbox: this.enforceBbox,
      maxGeneratedAgeMinutes: this.maxGeneratedAgeMinutes,
    });
  }
}
