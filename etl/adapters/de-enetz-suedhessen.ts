/**
 * e-netz Südhessen (Darmstadt and southern Hesse, Germany).
 *
 * Official e-netz InfoMap JSON (no authentication), loaded by
 * https://enetzinfomap.e-netz-suedhessen.de/ :
 *   Active electricity supply interruptions ("Ausfälle", stakeholder 907 = e-netz Südhessen):
 *     GET https://enetzinfomap.e-netz-suedhessen.de/api/v1/gridFailures/?type=strom&stakeholder=907
 *   Construction sites ("Baustellen", all branches):
 *     GET https://enetzinfomap.e-netz-suedhessen.de/api/v1/breakupMapData/907
 *   Electricity service-area border:
 *     GET https://enetzinfomap.e-netz-suedhessen.de/api/v1/gridFailures/border/?type=strom
 *
 * Records: [{ id, address, description, start, end, mapData, webPublish, ... }]
 * mapData is a stringified GeoJSON FeatureCollection of WGS84 Points / LineStrings.
 * Dates are calendar days (Europe/Berlin).
 *
 * breakupMapData lists civil construction sites (Baustellen) for electricity, gas,
 * water, district heating and street lighting, often spanning months. They are not
 * announced supply interruptions, so only gridFailures (electricity) is published.
 * No customer counts are published.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, normalizeCause } from '../utils/normalize.ts';

const BASE = 'https://enetzinfomap.e-netz-suedhessen.de/api/v1';
export const ENETZ_FAILURES_URL = BASE + '/gridFailures/?type=strom&stakeholder=907';
const BOUNDS = { minLat: 49.2, maxLat: 50.2, minLng: 8.2, maxLng: 9.4 };
const TIMEZONE = 'Europe/Berlin';

interface EnetzRecord {
  id?: number | string | null;
  address?: string | null;
  description?: string | null;
  start?: string | null;
  end?: string | null;
  mapData?: string | null;
  branch?: string | null;
  failureClassification?: string | null;
}

function collectPoints(coords: unknown, out: GeoPoint[]): void {
  if (!Array.isArray(coords)) return;
  if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
    const [lng, lat] = coords as number[];
    if (
      lat >= BOUNDS.minLat && lat <= BOUNDS.maxLat &&
      lng >= BOUNDS.minLng && lng <= BOUNDS.maxLng
    ) {
      out.push({ lat, lng });
    }
    return;
  }
  for (const c of coords) collectPoints(c, out);
}

function geometryPoints(mapData: string | null | undefined): GeoPoint[] {
  if (!mapData) return [];
  try {
    const fc = JSON.parse(mapData) as { features?: Array<{ geometry?: { coordinates?: unknown } }> };
    const pts: GeoPoint[] = [];
    for (const f of fc.features ?? []) collectPoints(f.geometry?.coordinates, pts);
    return pts;
  } catch {
    return [];
  }
}

function dayStart(d: string | null | undefined): string | null {
  const s = cleanText(d);
  if (!s || s === 'null' || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  if (s.length > 10) return localDateTimeToIsoUtc(s.replace(' ', 'T').slice(0, 19), TIMEZONE);
  return localDateTimeToIsoUtc(s + 'T00:00:00', TIMEZONE);
}

export function normalizeEnetzFailures(raw: EnetzRecord[] | null, ingestedAt: string): NormalizedOutage[] {
  if (!Array.isArray(raw)) throw new Error('e-netz Südhessen gridFailures returned a non-array payload');
  const out: NormalizedOutage[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (r.id === null || r.id === undefined) continue;
    const sourceId = String(r.id);
    if (seen.has(sourceId)) continue;
    const pts = geometryPoints(r.mapData);
    if (pts.length === 0) continue;
    seen.add(sourceId);
    const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
    const lng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
    const address = cleanText(r.address);
    const desc = cleanText(r.description);
    const municipality = address ? cleanText(address.split(',')[0]?.split('/')[0]) : null;
    out.push({
      id: 'de-e-netz-sudhessen:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'de-e-netz-sudhessen',
      utility_name: 'e-netz Südhessen',
      source_platform: 'enetz-infomap-json',
      country: 'DE',
      region: 'DE-HE',
      municipality,
      area: address,
      outage_type: 'unplanned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: normalizeCause(desc),
      cause_raw: desc,
      crew_status: 'unknown',
      crew_status_raw: cleanText(r.failureClassification),
      start_time: dayStart(r.start),
      etr: null,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
      polygon: null,
      metadata: {
        end_date: cleanText(r.end),
        branch: cleanText(r.branch),
        location_precision: pts.length > 1 ? 'source_geometry_centroid' : 'source_point',
      },
    });
  }
  return out;
}

export class DeEnetzSuedhessenAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'de-e-netz-sudhessen',
    utility_name: 'e-netz Südhessen',
    country: 'DE',
    region: 'DE-HE',
    source_platform: 'enetz-infomap-json',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<EnetzRecord[]>(ENETZ_FAILURES_URL, {
      timeoutMs: 12_000,
      retries: 1,
      headers: { Accept: 'application/json' },
    });
    const outages = normalizeEnetzFailures(raw, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
