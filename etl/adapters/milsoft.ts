/**
 * Reusable Milsoft DisSPatch "Web Outage Viewer" Adapter
 *
 * Powers electric cooperative and municipal outage maps served from Milsoft's
 * public static JSON endpoints (no auth):
 *   GET {baseUrl}/data/outages.json          -> active outage records
 *   GET {baseUrl}/data/plannedOutages.json   -> planned outage records (optional)
 *   GET {baseUrl}/data/outageSummary.json    -> totals (fallback: /data/outageSummary)
 *
 * Always poll the official utility source. No aggregators. powercut.io excluded.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface MilsoftOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Portal origin / base URL, e.g. "https://outagemap.bentonrea.org:8443" */
  baseUrl: string;
  bbox?: [number, number, number, number];
  timeoutMs?: number;
  /** Scoped opt-in for Milsoft hosts with incomplete TLS certificate chains */
  insecureTls?: boolean;
  /** Drop planned notices whose expiresOn timestamp is in the past */
  dropExpiredPlannedOutages?: boolean;
  /** Clear outage locations outside the configured service territory bbox */
  enforceBbox?: boolean;
  /** Ignore an unreliable live customersServed value and use the registry baseline */
  ignoreLiveCustomersServed?: boolean;
  /** Country exit, e.g. "US". Uses EGRESS_PROXY_<CC>; direct fetch if unset. */
  egress?: string;
}

interface MilsoftPoint {
  lat?: number | string | null;
  lng?: number | string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
}

interface MilsoftOutage {
  outageRecID?: string | number | null;
  outageRecId?: string | number | null;
  assessmentID?: string | number | null;
  id?: string | number | null;
  outagePoint?: MilsoftPoint | null;
  assessmentPoint?: MilsoftPoint | null;
  lat?: number | string | null;
  lng?: number | string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  customersOutNow?: number | null;
  customersAffected?: number | null;
  isPlanned?: boolean | null;
  expiresOn?: string | null;
  verified?: boolean | null;
  crewAssigned?: boolean | null;
  cause?: string | null;
  outageName?: string | null;
  outageStartTime?: string | null;
  outageModifiedTime?: string | null;
  estimatedTimeOfRestoral?: string | null;
}

interface MilsoftSummary {
  customersOutNow?: number | null;
  customersAffected?: number | null;
  customersServed?: number | null;
  updateTime?: string | null;
}

function pointOf(o: MilsoftOutage): GeoPoint | null {
  const pt = o.outagePoint ?? o.assessmentPoint;
  const rawLat = pt ? (pt.lat ?? pt.latitude) : (o.lat ?? o.latitude);
  const rawLng = pt ? (pt.lng ?? pt.longitude) : (o.lng ?? o.longitude);
  if (rawLat === null || rawLat === undefined || rawLng === null || rawLng === undefined) {
    return null;
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

export class MilsoftOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly dataBase: string;
  private readonly timeoutMs: number;
  private readonly insecureTls: boolean;
  private readonly ignoreLiveCustomersServed: boolean;
  private readonly dropExpiredPlannedOutages: boolean;
  private readonly enforceBbox: boolean;

  constructor(config: MilsoftOutageAdapterConfig) {
    const cleanBase = config.baseUrl.replace(/\/+$/, '').replace(/\/data$/i, '');
    this.dataBase = `${cleanBase}/data`;
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.insecureTls = config.insecureTls ?? false;
    this.ignoreLiveCustomersServed = config.ignoreLiveCustomersServed ?? false;
    this.dropExpiredPlannedOutages = config.dropExpiredPlannedOutages ?? false;
    this.enforceBbox = config.enforceBbox ?? false;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'milsoft',
      ...(config.bbox ? { bbox: config.bbox } : {}),
      ...(config.egress ? { egress: config.egress } : {}),
    };
  }

  private async fetchSummary(bust: string): Promise<MilsoftSummary | null> {
    const primary = await fetchJson<MilsoftSummary>(`${this.dataBase}/outageSummary.json${bust}`, {
      timeoutMs: this.timeoutMs,
      ...(this.insecureTls ? { insecureTls: true } : {}),
      allow404: true,
    }).catch(() => null);
    if (primary && typeof primary === 'object') return primary;

    const fallback = await fetchJson<MilsoftSummary>(`${this.dataBase}/outageSummary${bust}`, {
      timeoutMs: this.timeoutMs,
      ...(this.insecureTls ? { insecureTls: true } : {}),
      allow404: true,
    }).catch(() => null);
    return fallback && typeof fallback === 'object' ? fallback : null;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const bust = `?_=${Date.now()}`;

    const [outagesRaw, plannedRaw, summary] = await Promise.all([
      fetchJson<MilsoftOutage[]>(`${this.dataBase}/outages.json${bust}`, {
        timeoutMs: this.timeoutMs,
      ...(this.insecureTls ? { insecureTls: true } : {}),
      }),
      fetchJson<MilsoftOutage[]>(`${this.dataBase}/plannedOutages.json${bust}`, {
        timeoutMs: this.timeoutMs,
      ...(this.insecureTls ? { insecureTls: true } : {}),
        allow404: true,
      }).catch(() => null),
      this.fetchSummary(bust),
    ]);

    if (!Array.isArray(outagesRaw)) {
      throw new Error(`Milsoft outages.json for ${this.meta.utility_id} was not an array`);
    }

    const sourceUpdatedAt = toIsoUtc(summary?.updateTime) ?? ingestedAt;
    const dedup = new Map<string, NormalizedOutage>();

    const ingest = (records: MilsoftOutage[], plannedDefault: boolean) => {
      for (const o of records) {
        if (!o || typeof o !== 'object') continue;
        const customers =
          typeof o.customersOutNow === 'number' && Number.isFinite(o.customersOutNow)
            ? Math.round(o.customersOutNow)
            : typeof o.customersAffected === 'number' && Number.isFinite(o.customersAffected)
              ? Math.round(o.customersAffected)
              : null;
        if (plannedDefault && this.dropExpiredPlannedOutages && o.expiresOn) {
          const expires = toIsoUtc(o.expiresOn);
          if (expires && Date.parse(expires) <= Date.parse(ingestedAt)) continue;
        }
        // Restored records can linger in the viewer feed with nobody out.
        if (customers !== null && customers <= 0) continue;

        let location = pointOf(o);
        if (location && this.enforceBbox && this.meta.bbox) {
          const [south, west, north, east] = this.meta.bbox;
          if (location.lat < south || location.lat > north || location.lng < west || location.lng > east) {
            location = null;
          }
        }
        const rawId = o.outageRecID ?? o.outageRecId ?? o.assessmentID ?? o.id;
        const sourceOutageId =
          rawId !== null && rawId !== undefined && String(rawId).trim()
            ? `${plannedDefault ? 'planned-' : ''}${String(rawId).trim()}`
            : stableHash(JSON.stringify([location, o.outageStartTime, customers]));
        if (dedup.has(sourceOutageId)) continue;

        const isPlanned = typeof o.isPlanned === 'boolean' ? o.isPlanned : plannedDefault;
        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
        const causeRaw = cleanText(o.cause);
        const crewRaw = o.crewAssigned === true ? 'Crew assigned' : null;

        dedup.set(sourceOutageId, {
          id: `${this.meta.utility_id}:${sourceOutageId}`,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: null,
          area: cleanText(o.outageName),
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: crewRaw ? 'assigned' : 'unknown',
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(o.outageStartTime),
          etr: toIsoUtc(o.estimatedTimeOfRestoral),
          source_updated_at: toIsoUtc(o.outageModifiedTime) ?? sourceUpdatedAt,
          ingested_at: ingestedAt,
          location,
          polygon: null,
          metadata: { verified: o.verified ?? null },
        });
      }
    };

    ingest(outagesRaw, false);
    if (Array.isArray(plannedRaw)) ingest(plannedRaw, true);

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    const reportedCust =
      typeof summary?.customersOutNow === 'number' && Number.isFinite(summary.customersOutNow)
        ? Math.round(summary.customersOutNow)
        : extractedCust;
    const served =
      !this.ignoreLiveCustomersServed &&
      typeof summary?.customersServed === 'number' && summary.customersServed > 0
        ? Math.round(summary.customersServed)
        : null;

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: served,
      customers_affected_reported: reportedCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
