/**
 * Shared Partner Software / Futura WebOutageViewer Adapter
 *
 * Powers electric cooperatives running the WebOutageViewer public portal
 * (e.g., Lake Country Power MN).
 *
 * Official public JSON endpoint:
 *   GET <baseUrl>/api/weboutageviewer/get_live_data
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

interface WebOutageViewerPoint {
  X?: number | null;
  Y?: number | null;
}

interface WebOutageViewerOutage {
  OutageRecID?: string | number | null;
  OutageName?: string | null;
  OutageLocation?: WebOutageViewerPoint | null;
  OutagePolygon?: WebOutageViewerPoint[] | null;
  OutageStartTime?: string | null;
  OutageEndTime?: string | null;
  EstimatedTime?: string | null;
  CustomersOutNow?: number | null;
  CustomersOutInitially?: number | null;
  CustomersServed?: number | null;
  CrewDispatched?: boolean | null;
  VerifiedCause?: string | null;
  SuspectedCause?: string | null;
  Status?: string | null;
  District?: string | null;
  MapLocation?: string | null;
}

interface WebOutageViewerResponse {
  Outages?: WebOutageViewerOutage[] | null;
}

export interface WebOutageViewerConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Base URL without trailing slash (e.g. "http://outage.lcp.coop") */
  baseUrl: string;
  /** Optional bounding box [minLat, minLng, maxLat, maxLng] to reject out-of-territory coords */
  bbox?: [number, number, number, number];
  /**
   * Optional full live-data URL, used verbatim instead of
   * `${baseUrl}/api/weboutageviewer/get_live_data`. For utilities that expose the
   * WebOutageViewer JSON through their own proxy, e.g. Pasadena Water & Power:
   * https://pwp.cityofpasadena.net/wp-content/themes/water_and_power/php/get.php?url=http://204.89.9.88/api/weboutageviewer/get_live_data/
   */
  liveDataUrl?: string;
  /** Optional extra request headers (e.g. a User-Agent override for hosts that reset some clients) */
  headers?: Record<string, string>;
}

export class WebOutageViewerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: WebOutageViewerConfig;
  private readonly endpointUrl: string;

  constructor(cfg: WebOutageViewerConfig) {
    this.cfg = cfg;
    this.endpointUrl =
      cfg.liveDataUrl?.trim() ||
      `${cfg.baseUrl.replace(/\/+$/, '')}/api/weboutageviewer/get_live_data`;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'weboutageviewer',
      bbox: cfg.bbox,
    };
  }

  private inBbox(lat: number, lng: number): boolean {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
    if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) return false;
    if (!this.cfg.bbox) return true;
    const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
    return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const payload = await fetchJson<WebOutageViewerResponse>(this.endpointUrl, {
      timeoutMs: 12000,
      ...(this.cfg.headers ? { headers: this.cfg.headers } : {}),
    });

    const rawOutages = Array.isArray(payload?.Outages) ? payload.Outages : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomersOut = 0;

    for (const item of rawOutages) {
      if (!item || item.OutageEndTime) continue;

      const customersAffected = Math.max(0, Math.round(Number(item.CustomersOutNow ?? 0)));
      totalCustomersOut += customersAffected;

      // Extract polygon if present and valid
      let polygon: GeoPolygon | null = null;
      if (Array.isArray(item.OutagePolygon) && item.OutagePolygon.length >= 3) {
        const ring: [number, number][] = [];
        for (const pt of item.OutagePolygon) {
          const lat = Number(pt?.Y);
          const lng = Number(pt?.X);
          if (this.inBbox(lat, lng)) {
            ring.push([lng, lat]);
          }
        }
        if (ring.length >= 3) {
          const first = ring[0];
          const last = ring[ring.length - 1];
          if (first[0] !== last[0] || first[1] !== last[1]) {
            ring.push([first[0], first[1]]);
          }
          polygon = { type: 'Polygon', coordinates: [ring] };
        }
      }

      // Extract point
      let location: GeoPoint | null = null;
      const lat = Number(item.OutageLocation?.Y);
      const lng = Number(item.OutageLocation?.X);
      if (this.inBbox(lat, lng)) {
        location = { lat, lng };
      } else if (polygon) {
        location = polygonCentroid(polygon);
      }

      if (!location && !polygon) {
        continue;
      }

      const sourceOutageId =
        cleanText(String(item.OutageRecID ?? item.OutageName ?? '')) ||
        stableHash(
          `${this.cfg.utility_id}:${location?.lat.toFixed(4)}:${location?.lng.toFixed(4)}:${item.OutageStartTime ?? ''}`,
        );

      const causeRaw = cleanText(item.VerifiedCause ?? item.SuspectedCause ?? '');
      const statusRaw = cleanText(item.Status ?? (item.CrewDispatched ? 'Crew Dispatched' : ''));
      const area = cleanText(item.District ?? item.MapLocation ?? '');

      outages.push({
        id: `${this.cfg.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: 'weboutageviewer',
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: area || null,
        area: area || null,
        outage_type: 'unplanned',
        customers_affected: customersAffected,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw || null,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw || null,
        start_time: toIsoUtc(item.OutageStartTime),
        etr: toIsoUtc(item.EstimatedTime),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomersOut,
      outages_reported: outages.length,
      outages,
    };
  }
}
