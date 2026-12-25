/**
 * Caruna (Caruna Oy & Caruna Espoo Oy) Direct Outage Map Adapter
 *
 * Finland's largest DSO (~744k customers across Espoo, Uusimaa, Southwest Finland,
 * Satakunta, Ostrobothnia, Joensuu, and Koillismaa).
 * Direct public JSON feed: https://plus.caruna.fi/current-outages.json
 * Serves live WGS84 MultiPolygon/Polygon fault geometries, customer counts, and ETRs.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedCauseCategory,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, stableHash, toIsoUtc } from '../utils/normalize.ts';

interface CarunaLocalizedText {
  fi?: string | null;
  sv?: string | null;
  en?: string | null;
}

interface CarunaGeoJson {
  type?: 'Polygon' | 'MultiPolygon' | string;
  coordinates?: unknown;
}

interface CarunaOutageItem {
  id?: string | number | null;
  startTime?: string | null;
  estimatedEndTime?: string | null;
  type?: string | null;
  size?: number | null;
  description?: CarunaLocalizedText | null;
  area?: CarunaGeoJson | null;
  areaCircleCenters?: Array<{ lat?: number; lng?: number } | [number, number]> | null;
  municipality?: { name?: CarunaLocalizedText | null } | string | null;
  region?: { name?: CarunaLocalizedText | null } | string | null;
  outageEntirelyInRestrictedArea?: boolean | null;
}

interface CarunaResponse {
  lastUpdated?: string | null;
  outageHash?: string | null;
  mode?: string | null;
  outages?: CarunaOutageItem[] | null;
}

const CARUNA_OUTAGES_URL = 'https://plus.caruna.fi/current-outages.json';
const CARUNA_FALLBACK_CENTER: GeoPoint = { lat: 60.45, lng: 24.3 };

function isValidFinlandCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 59.5 &&
    lat <= 70.2 &&
    lng >= 19.0 &&
    lng <= 31.6
  );
}

function ringBoundsArea(ring: number[][]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const [lng, lat] = pt;
    if (lng < minX) minX = lng;
    if (lng > maxX) maxX = lng;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  }
  if (!Number.isFinite(minX)) return 0;
  return Math.max(0, (maxX - minX) * (maxY - minY));
}

function normalizeRing(rawRing: unknown): number[][] | null {
  if (!Array.isArray(rawRing) || rawRing.length < 3) return null;
  const pts: number[][] = [];
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!isValidFinlandCoord(lat, lng)) continue;
    pts.push([lng, lat]);
  }
  if (pts.length < 3) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    pts.push([first[0], first[1]]);
  }
  return pts.length >= 4 ? pts : null;
}

function extractPolygonAndCentroid(
  area: CarunaGeoJson | null | undefined,
  circleCenters: CarunaOutageItem['areaCircleCenters']
): { polygon: GeoPolygon | null; location: GeoPoint | null } {
  let bestRing: number[][] | null = null;
  let bestScore = -1;

  if (area && area.coordinates) {
    if (area.type === 'Polygon' && Array.isArray(area.coordinates)) {
      const ring = normalizeRing(area.coordinates[0]);
      if (ring) {
        bestRing = ring;
      }
    } else if (area.type === 'MultiPolygon' && Array.isArray(area.coordinates)) {
      for (const poly of area.coordinates) {
        if (!Array.isArray(poly) || poly.length === 0) continue;
        const ring = normalizeRing(poly[0]);
        if (!ring) continue;
        const score = ringBoundsArea(ring) + ring.length * 1e-9;
        if (score > bestScore) {
          bestScore = score;
          bestRing = ring;
        }
      }
    }
  }

  let location: GeoPoint | null = null;
  if (bestRing && bestRing.length >= 4) {
    let sumLat = 0;
    let sumLng = 0;
    const n = bestRing.length - 1;
    for (let i = 0; i < n; i++) {
      sumLng += bestRing[i][0];
      sumLat += bestRing[i][1];
    }
    const lat = Number((sumLat / n).toFixed(6));
    const lng = Number((sumLng / n).toFixed(6));
    if (isValidFinlandCoord(lat, lng)) {
      location = { lat, lng };
    }
  }

  if (!location && Array.isArray(circleCenters)) {
    for (const c of circleCenters) {
      if (Array.isArray(c) && c.length >= 2) {
        const lng = Number(c[0]);
        const lat = Number(c[1]);
        if (isValidFinlandCoord(lat, lng)) {
          location = { lat, lng };
          break;
        }
      } else if (c && typeof c === 'object' && 'lat' in c && 'lng' in c) {
        const lat = Number(c.lat);
        const lng = Number(c.lng);
        if (isValidFinlandCoord(lat, lng)) {
          location = { lat, lng };
          break;
        }
      }
    }
  }

  return {
    polygon: bestRing ? { type: 'Polygon', coordinates: [bestRing] } : null,
    location,
  };
}

function pickLocalized(
  val: { name?: CarunaLocalizedText | null } | CarunaLocalizedText | string | null | undefined
): string | null {
  if (!val) return null;
  if (typeof val === 'string') return cleanText(val);
  const obj = 'name' in val && val.name ? val.name : (val as CarunaLocalizedText);
  return cleanText(obj.en) ?? cleanText(obj.fi) ?? cleanText(obj.sv);
}

function mapCarunaCause(
  rawType: string | null | undefined,
  desc: string | null,
  outageType: OutageType
): NormalizedCauseCategory {
  if (outageType === 'planned') return 'planned_maintenance';
  if (desc) {
    const lower = desc.toLowerCase();
    if (/puu|oksa|tree|branch|vegetation/.test(lower)) return 'vegetation';
    if (/myrsky|tuuli|ukkonen|lumi|sää|storm|wind|snow|lightning/.test(lower)) return 'weather';
    if (/eläin|lintu|animal|bird/.test(lower)) return 'wildlife';
    if (/kaapeli|laite|muuntaja|equipment|cable|transformer/.test(lower)) return 'equipment';
    const mapped = normalizeCause(desc);
    if (mapped !== 'unknown') return mapped;
  }
  if (rawType === 'LOW_VOLTAGE_OUTAGE' || rawType === 'FAULT_OUTAGE') {
    return 'under_investigation';
  }
  return 'unknown';
}

export class FiCarunaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'fi-caruna',
    utility_name: 'Caruna',
    country: 'FI',
    region: 'FI-ALL',
    source_platform: 'caruna-json',
    bbox: [59.8, 21.0, 66.5, 30.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();
    const data = await fetchJson<CarunaResponse>(CARUNA_OUTAGES_URL, {
      timeoutMs: 20_000,
      retries: 2,
      headers: {
        Accept: 'application/json',
        Referer: 'https://plus.caruna.fi/hairiokartta',
      },
    });

    const sourceUpdatedAt = toIsoUtc(data?.lastUpdated ?? null) ?? ingestedAt;
    const rawOutages = Array.isArray(data?.outages) ? data.outages : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of rawOutages) {
      const rawType = cleanText(item.type)?.toUpperCase() ?? '';
      const isPlanned = rawType.includes('PLANNED');
      const startTime = toIsoUtc(item.startTime ?? null);

      // Skip future scheduled maintenance that has not started yet
      if (isPlanned && startTime) {
        const startMs = Date.parse(startTime);
        if (Number.isFinite(startMs) && startMs > nowMs + 5 * 60_000) {
          continue;
        }
      }

      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const customers =
        typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0
          ? Math.round(item.size)
          : null;
      if (customers !== null) totalCustomers += customers;

      const municipality = pickLocalized(item.municipality);
      const areaName = pickLocalized(item.region);
      const desc = pickLocalized(item.description);
      const etr = toIsoUtc(item.estimatedEndTime ?? null);

      const { polygon, location } = extractPolygonAndCentroid(
        item.area,
        item.areaCircleCenters
      );

      const sourceId =
        cleanText(item.id != null ? String(item.id) : null) ??
        stableHash(['fi-caruna', municipality ?? '', startTime ?? '', String(customers ?? '')].join('|'));

      outages.push({
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality,
        area: areaName,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: mapCarunaCause(rawType, desc, outageType),
        cause_raw: desc ?? (rawType ? rawType.replace(/_/g, ' ').toLowerCase() : null),
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: startTime,
        etr,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: location ?? CARUNA_FALLBACK_CENTER,
        polygon,
        metadata: {
          caruna_type: rawType || null,
          restricted_area: Boolean(item.outageEntirelyInRestrictedArea),
        },
      });
    }

    return {
      outages,
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
    };
  }
}
