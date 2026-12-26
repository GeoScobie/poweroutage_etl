/**
 * Shared OSI Public Outage Portal (POP) Adapter
 *
 * Powers municipal utilities running OSI/AspenTech Public Outage Portal
 * (e.g. Burbank Water and Power, Redding Electric Utility).
 *
 * Endpoint: GET <baseUrl>/POP/model/PopOutage?ServiceType=Electric
 * Always requests ServiceType=Electric so combined Water & Power utilities
 * strictly return Electric outages only.
 * Always poll the official utility source. No aggregators.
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
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface OsiPopAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Portal origin URL, e.g. "https://pop.burbankwaterandpower.com" */
  baseUrl: string;
  /** ServiceType query param (always "Electric" for electric-only filtering) */
  serviceType?: string;
  /** Optional default municipality name */
  defaultMunicipality?: string;
  /** Optional state/service bounding box [minLat, maxLat, minLng, maxLng] */
  bbox?: [number, number, number, number];
  /** Scoped opt-in for OSI POP hosts with incomplete TLS certificate chains */
  insecureTls?: boolean;
}

interface PopOutageItem {
  id?: string | number | null;
  lon?: number | null;
  lat?: number | null;
  currentAffected?: number | null;
  planned?: boolean | null;
  serviceType?: string | null;
  fieldValues?: Record<string, unknown> | null;
}

export class OsiPublicOutagePortalAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly url: string;
  private readonly defaultMunicipality: string | null;
  private readonly bbox: [number, number, number, number] | null;
  private readonly insecureTls: boolean;

  constructor(config: OsiPopAdapterConfig) {
    const base = config.baseUrl.replace(/\/+$/, '');
    const serviceType = config.serviceType ?? 'Electric';
    this.url = base + '/POP/model/PopOutage?ServiceType=' + encodeURIComponent(serviceType);
    this.defaultMunicipality = config.defaultMunicipality ?? null;
    this.bbox = config.bbox ?? null;
    this.insecureTls = config.insecureTls ?? false;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'osi-pop',
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<PopOutageItem[]>(this.url, {
      timeoutMs: 15_000,
      ...(this.insecureTls ? { insecureTls: true } : {}),
    });
    if (!Array.isArray(raw)) {
      throw new Error('OSI POP payload is not an array for ' + this.meta.utility_id);
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      if (item.serviceType && !/electric|power/i.test(item.serviceType)) continue;

      const customers =
        typeof item.currentAffected === 'number' && Number.isFinite(item.currentAffected)
          ? Math.max(0, Math.round(item.currentAffected))
          : null;

      let location: GeoPoint | null = null;
      if (
        typeof item.lat === 'number' &&
        typeof item.lon === 'number' &&
        Number.isFinite(item.lat) &&
        Number.isFinite(item.lon) &&
        Math.abs(item.lat) <= 90 &&
        Math.abs(item.lon) <= 180 &&
        !(item.lat === 0 && item.lon === 0)
      ) {
        location = { lat: Number(item.lat.toFixed(6)), lng: Number(item.lon.toFixed(6)) };
      }

      if (this.bbox) {
        if (!location) continue;
        const [minLat, maxLat, minLng, maxLng] = this.bbox;
        if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) {
          continue;
        }
      }

      const fv = item.fieldValues ?? {};
      const startRaw = fv.outageStepOffTime ?? fv.startTime ?? fv.timeOff ?? null;
      const etrRaw = fv.publishedEtr ?? fv.etr ?? fv.estimatedRestoration ?? null;
      const statusRaw = cleanText(fv.energizationStatus ?? fv.crewStatus ?? fv.status);
      const causeRaw = cleanText(fv.cause ?? fv.outageCause ?? fv.reason);

      const sourceOutageId =
        item.id !== null && item.id !== undefined && String(item.id).trim()
          ? String(item.id).trim()
          : stableHash([item.lat, item.lon, startRaw, customers].join('|'));
      if (dedup.has(sourceOutageId)) continue;

      const outageType: OutageType =
        item.planned === true || /planned|scheduled/i.test(String(fv.outageType ?? ''))
          ? 'planned'
          : 'unplanned';

      dedup.set(sourceOutageId, {
        id: this.meta.utility_id + ':' + sourceOutageId,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        country: this.meta.country,
        region: this.meta.region,
        municipality: this.defaultMunicipality,
        area: cleanText(fv.area ?? fv.substation ?? fv.feeder),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        location,
        polygon: null,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: statusRaw ? normalizeCrewStatus(statusRaw) : 'unknown',
        crew_status_raw: statusRaw,
        start_time: toIsoUtc(startRaw),
        etr: toIsoUtc(etrRaw),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        source_platform: this.meta.source_platform,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      outages,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      source_updated_at: ingestedAt,
    };
  }
}
