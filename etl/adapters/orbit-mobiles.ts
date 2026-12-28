/**
 * Shared Orbit Mobiles Utility Services Outage Map Adapter
 *
 * Powers municipal utilities and electric power associations (especially in the
 * TVA / Southeast region) using utilityservices.orbitmobiles.com/outage/<token>.
 *
 * Official public JSON endpoint (no auth):
 *   POST https://utilityservices.orbitmobiles.com/outage/<token>/post
 *
 * Returns { clippedAreas: [...], clippedPlannedAreas: [...] }, where each area
 * contains WGS84 polygon coordinates [{ latitude, longitude }], numberOfOutages,
 * startDateTime, and endDateTime.
 *
 * Always polls the utility's own Orbit Mobiles token directly. No aggregators.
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
import { stableHash, toIsoUtc } from '../utils/normalize.ts';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface OrbitMobilesConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Utility-specific Orbit Mobiles portal token from /outage/<token> */
  token: string;
  /** Use the exact bbox without the default 0.25 degree padding */
  enforceBbox?: boolean;
  /** Optional [minLat, minLng, maxLat, maxLng] WGS84 bounds guard */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface OrbitCoord {
  latitude?: number | null;
  longitude?: number | null;
}

interface OrbitArea {
  coordinates?: OrbitCoord[] | null;
  numberOfOutages?: number | null;
  startDateTime?: string | null;
  endDateTime?: string | null;
}

interface OrbitResponse {
  clippedAreas?: OrbitArea[] | null;
  clippedPlannedAreas?: OrbitArea[] | null;
}

export class OrbitMobilesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: OrbitMobilesConfig;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;

  constructor(cfg: OrbitMobilesConfig) {
    this.cfg = cfg;
    this.endpointUrl = `https://utilityservices.orbitmobiles.com/outage/${encodeURIComponent(cfg.token)}/post`;
    this.timeoutMs = cfg.timeoutMs ?? 12_000;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'orbit-mobiles',
      bbox: cfg.bbox,
    };
  }

  private inBounds(lat: number, lng: number): boolean {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
    if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) return false;
    if (!this.cfg.bbox) return true;
    const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
    const pad = this.cfg.enforceBbox ? 0 : 0.25;
    return lat >= minLat - pad && lat <= maxLat + pad && lng >= minLng - pad && lng <= maxLng + pad;
  }

  private pushAreas(
    areas: OrbitArea[] | null | undefined,
    outageType: OutageType,
    ingestedAt: string,
    out: NormalizedOutage[],
    seen: Set<string>,
  ): number {
    if (!Array.isArray(areas)) return 0;
    let addedCust = 0;

    for (const area of areas) {
      if (!area || !Array.isArray(area.coordinates) || area.coordinates.length < 3) continue;

      const ring: [number, number][] = [];
      for (const pt of area.coordinates) {
        const lat = Number(pt?.latitude);
        const lng = Number(pt?.longitude);
        if (this.inBounds(lat, lng)) {
          ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
        }
      }
      if (ring.length < 3) continue;

      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
      }

      const polygon: GeoPolygon = { type: 'Polygon', coordinates: [ring] };
      const centroid: GeoPoint | null = polygonCentroid(polygon);
      if (!centroid || !this.inBounds(centroid.lat, centroid.lng)) continue;

      const customers = Math.max(0, Math.round(Number(area.numberOfOutages ?? 1) || 0));
      addedCust += customers;

      const sourceOutageId = stableHash(
        `${this.cfg.utility_id}:${outageType}:${centroid.lat.toFixed(4)}:${centroid.lng.toFixed(4)}:${area.startDateTime ?? ''}`,
      );
      if (seen.has(sourceOutageId)) continue;
      seen.add(sourceOutageId);

      out.push({
        id: `${this.cfg.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: 'orbit-mobiles',
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: null,
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: toIsoUtc(area.startDateTime),
        etr: toIsoUtc(area.endDateTime),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: centroid,
        polygon,
      });
    }

    return addedCust;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const resp = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText} from ${this.endpointUrl}`);
    }
    const payload = (await resp.json()) as OrbitResponse;
    if (!payload || typeof payload !== 'object' || (!Array.isArray(payload.clippedAreas) && !Array.isArray(payload.clippedPlannedAreas))) {
      throw new Error(`Unexpected Orbit Mobiles payload from ${this.endpointUrl}`);
    }

    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();
    const unplannedCust = this.pushAreas(payload.clippedAreas, 'unplanned', ingestedAt, outages, seen);
    const plannedCust = this.pushAreas(payload.clippedPlannedAreas, 'planned', ingestedAt, outages, seen);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: unplannedCust + plannedCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
