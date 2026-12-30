/**
 * Vattenfall Eldistribution (Sweden — ~900,000+ customers across Norrbotten,
 * Stockholm/Mälardalen, Västra Götaland, and southern Sweden).
 *
 * Official Vattenfall outage map JSON feed loaded by
 * https://arkmap.vattenfalleldistribution.se/4.0.0/ (embedded on
 * https://www.vattenfalleldistribution.se/stromavbrott/pagaende-stromavbrott/):
 *   GET https://arkmap.vattenfalleldistribution.se/incidents.json
 *
 * Schema:
 *   { warnings: { lastUpdate: "YYYY-MM-DD HH:mm", warning: [{
 *       id, status, placenames, affectedAreas, description, affectedCustomers,
 *       polygon: [lat1, lng1, lat2, lng2, ...], freeText, startTime, completionTime
 *   }] } }
 *
 * Times are Sweden wall time (Europe/Stockholm).
 * Polygons are flat [lat, lng, ...] pairs in WGS84.
 * status === 7 (or description matching /planera/i) is planned maintenance;
 * other active incidents are unplanned faults.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, normalizeCause } from '../utils/normalize.ts';

const FEED_URL = 'https://arkmap.vattenfalleldistribution.se/incidents.json';
const TIMEZONE = 'Europe/Stockholm';
const BOUNDS = { minLat: 55.2, maxLat: 69.2, minLng: 10.8, maxLng: 24.3 };

export interface VattenfallWarning {
  id?: string | number | null;
  status?: number | string | null;
  placenames?: string | null;
  description?: string | null;
  affectedCustomers?: number | null;
  polygon?: number[] | null;
  freeText?: string | null;
  startTime?: string | null;
  completionTime?: string | null;
}

export interface VattenfallResponse {
  warnings?: {
    lastUpdate?: string | null;
    warning?: VattenfallWarning[] | null;
  } | null;
}

function parseStockholmTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return localDateTimeToIsoUtc(m[1] + 'T' + m[2] + ':' + (m[3] ?? '00'), TIMEZONE);
}

function parseFlatLatLngPolygon(flat: number[] | null | undefined): { centroid: GeoPoint; polygon: GeoPolygon | null } | null {
  if (!Array.isArray(flat) || flat.length < 2) return null;
  const pts: GeoPoint[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const lat = Number(flat[i]);
    const lng = Number(flat[i + 1]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= BOUNDS.minLat &&
      lat <= BOUNDS.maxLat &&
      lng >= BOUNDS.minLng &&
      lng <= BOUNDS.maxLng
    ) {
      pts.push({ lat, lng });
    }
  }
  if (pts.length === 0) return null;

  const avgLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const avgLng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
  const centroid: GeoPoint = {
    lat: Math.round(avgLat * 1e5) / 1e5,
    lng: Math.round(avgLng * 1e5) / 1e5,
  };

  let polygon: GeoPolygon | null = null;
  if (pts.length >= 3) {
    const ring = pts.map((p) => [Math.round(p.lng * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]);
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
    if (ring.length >= 4) {
      polygon = { type: 'Polygon', coordinates: [ring] };
    }
  }
  return { centroid, polygon };
}

export function normalizeVattenfallWarnings(
  response: VattenfallResponse | null,
  ingestedAt: string
): NormalizedOutage[] {
  const rows = Array.isArray(response?.warnings?.warning) ? response!.warnings!.warning! : [];
  const updatedAt = parseStockholmTime(response?.warnings?.lastUpdate) ?? ingestedAt;
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || row.id === null || row.id === undefined) continue;
    const sourceId = String(row.id).trim();
    if (!sourceId || seen.has(sourceId)) continue;
    seen.add(sourceId);

    const geom = parseFlatLatLngPolygon(row.polygon);
    if (!geom) continue;

    const desc = cleanText(row.description);
    const freeText = cleanText(row.freeText);
    const statusNum = Number(row.status);
    const isPlanned = statusNum === 7 || /planera/i.test(desc ?? '');

    const startTime = parseStockholmTime(row.startTime);
    const etr = parseStockholmTime(row.completionTime);
    const affected =
      typeof row.affectedCustomers === 'number' && Number.isFinite(row.affectedCustomers) && row.affectedCustomers >= 0
        ? Math.round(row.affectedCustomers)
        : null;

    const place = cleanText(row.placenames);

    outages.push({
      id: 'se-vattenfall:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'se-vattenfall',
      utility_name: 'Vattenfall Eldistribution',
      source_platform: 'vattenfall-se-arkmap',
      country: 'SE',
      region: 'SE-ALL',
      municipality: place,
      area: freeText ? freeText.slice(0, 240) : place,
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: affected,
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(desc ?? freeText),
      cause_raw: desc ?? freeText,
      crew_status: 'unknown',
      crew_status_raw: row.status != null ? String(row.status) : null,
      start_time: startTime,
      etr,
      source_updated_at: updatedAt,
      ingested_at: ingestedAt,
      location: geom.centroid,
      polygon: geom.polygon,
      metadata: {
        status_code: Number.isFinite(statusNum) ? statusNum : null,
        planned_start: isPlanned ? startTime : null,
        planned_end: isPlanned ? etr : null,
        location_precision: geom.polygon ? 'source_polygon' : 'source_point',
      },
    });
  }
  return outages;
}

export class SeVattenfallAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'se-vattenfall',
    utility_name: 'Vattenfall Eldistribution',
    country: 'SE',
    region: 'SE-ALL',
    source_platform: 'vattenfall-se-arkmap',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<VattenfallResponse>(FEED_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (!raw || typeof raw !== 'object' || !raw.warnings) {
      throw new Error('Vattenfall Eldistribution: invalid incidents.json response');
    }
    const outages = normalizeVattenfallWarnings(raw, ingestedAt);
    const updatedAt = parseStockholmTime(raw.warnings.lastUpdate) ?? ingestedAt;
    return {
      outages,
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
