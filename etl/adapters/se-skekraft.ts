/**
 * Skellefteå Kraft (Skellefteå, Västerbotten, Sweden) disturbance map.
 *
 * Official API used by https://driftinfo.skekraft.se :
 *   GET https://driftinfo3-api.skekraft.se/api/disturbances
 *   { total, count, results: [ ... ] }
 *
 * The site itself makes this one unpaginated call (only a cache-busting "_="
 * timestamp) and filters in the browser. limit/take/page/skip/from parameters
 * return the same window, so there is no further page to request. The window
 * holds recent records, including ones already fixed; the site treats a record
 * as current when Fixed === false:
 *   planned      Type == 1 && !Fixed   ("Planerat avbrott")
 *   disturbance  Type == 2 && !Fixed   ("Driftstörning")
 * Fixed records (StatusString "Åtgärdat") are history and are dropped here.
 *
 * The API has no service-type field. Every record observed is an electricity
 * outage (fault notes such as "Felsökning pågår", "linbrott"), and the map is
 * headed "Aktuella strömavbrott och driftstörningar". Records whose type text
 * names district heating, water or broadband are dropped if they ever appear.
 *
 * Location: PointLatLng when present, otherwise the centroid of the closed
 * CoordinatesLatLng ring, which is kept as the polygon.
 * StartDate / StopDate / PlannedStopDate are naive Europe/Stockholm wall times.
 * StartDateTicks / StopDateTicks are local-midnight day buckets, not event times.
 * AffectedCustomers is the affected customer count.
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
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const FEED_URL = 'https://driftinfo3-api.skekraft.se/api/disturbances';
const TIMEZONE = 'Europe/Stockholm';
const BOUNDS = { minLat: 63.0, maxLat: 66.5, minLng: 15.5, maxLng: 22.5 };
const NON_ELECTRIC = /fj[äa]rrv[äa]rme|district heating|bredband|broadband|vatten|water|stadsn[äa]t/i;

interface LatLng {
  lat?: number | null;
  lng?: number | null;
}

export interface SkekraftRecord {
  Id?: number | string | null;
  DisturbanceId?: number | string | null;
  AffectedCustomers?: number | null;
  Fixed?: boolean | null;
  Type?: number | null;
  TypeString?: string | null;
  Status?: number | null;
  StatusString?: string | null;
  StartDate?: string | null;
  StopDate?: string | null;
  PlannedStopDate?: string | null;
  PointLatLng?: LatLng | null;
  CoordinatesLatLng?: LatLng[] | null;
  Description?: string | null;
}

export interface SkekraftResponse {
  total?: number;
  count?: number;
  results?: SkekraftRecord[] | null;
}

function localIso(value: string | null | undefined): string | null {
  const s = cleanText(value);
  if (!s || s.startsWith('0001-01-01')) return null;
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) return null;
  return localDateTimeToIsoUtc(s.replace(' ', 'T'), TIMEZONE);
}

function inBounds(p: GeoPoint): boolean {
  return (
    p.lat >= BOUNDS.minLat && p.lat <= BOUNDS.maxLat && p.lng >= BOUNDS.minLng && p.lng <= BOUNDS.maxLng
  );
}

function ring(record: SkekraftRecord): Array<[number, number]> | null {
  const coords = record.CoordinatesLatLng;
  if (!Array.isArray(coords) || coords.length < 3) return null;
  const out: Array<[number, number]> = [];
  for (const c of coords) {
    if (!c || typeof c.lat !== 'number' || typeof c.lng !== 'number') return null;
    if (!inBounds({ lat: c.lat, lng: c.lng })) return null;
    out.push([c.lng, c.lat]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
  return out.length >= 4 ? out : null;
}

function geometry(record: SkekraftRecord): { location: GeoPoint; polygon: GeoPolygon | null } | null {
  const p = record.PointLatLng;
  if (p && typeof p.lat === 'number' && typeof p.lng === 'number' && inBounds({ lat: p.lat, lng: p.lng })) {
    return { location: { lat: p.lat, lng: p.lng }, polygon: null };
  }
  const r = ring(record);
  if (!r) return null;
  const vertices = r.slice(0, -1);
  const lng = vertices.reduce((s, v) => s + v[0], 0) / vertices.length;
  const lat = vertices.reduce((s, v) => s + v[1], 0) / vertices.length;
  return { location: { lat, lng }, polygon: { type: 'Polygon', coordinates: [r] } };
}

function stripHtml(value: string | null | undefined): string | null {
  const s = cleanText(value);
  if (!s) return null;
  return cleanText(s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '));
}

export function normalizeSkekraft(
  response: SkekraftResponse | null,
  ingestedAt: string
): NormalizedOutage[] {
  const results = Array.isArray(response?.results) ? response!.results! : [];
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const rec of results) {
    if (!rec || rec.Fixed !== false) continue;
    const typeText = cleanText(rec.TypeString) ?? '';
    const description = stripHtml(rec.Description);
    if (NON_ELECTRIC.test(typeText) || (description && NON_ELECTRIC.test(description))) continue;

    const idRaw = rec.DisturbanceId ?? rec.Id;
    if (idRaw === null || idRaw === undefined) continue;
    const sourceId = String(idRaw);
    if (seen.has(sourceId)) continue;

    const geo = geometry(rec);
    if (!geo) continue;
    seen.add(sourceId);

    const planned = rec.Type === 1 || /planerat/i.test(typeText);
    const startIso = localIso(rec.StartDate);
    const plannedStop = localIso(rec.PlannedStopDate);
    const stopIso = localIso(rec.StopDate);
    // Only PlannedStopDate is a scheduled end; StopDate on an unfixed record is not reliable.
    const plannedEnd = planned ? plannedStop : null;
    const customers =
      typeof rec.AffectedCustomers === 'number' && rec.AffectedCustomers >= 0
        ? rec.AffectedCustomers
        : null;

    outages.push({
      id: `se-skekraft:${sourceId}`,
      source_outage_id: sourceId,
      utility_id: 'se-skekraft',
      utility_name: 'Skellefteå Kraft',
      source_platform: 'skekraft-driftinfo',
      country: 'SE',
      region: 'SE-AC',
      municipality: null,
      area: null,
      outage_type: planned ? 'planned' : 'unplanned',
      customers_affected: customers,
      customers_affected_masked: false,
      cause_category: planned ? 'planned_maintenance' : 'unknown',
      cause_raw: description ?? (typeText || null),
      crew_status: 'unknown',
      crew_status_raw: cleanText(rec.StatusString),
      start_time: startIso,
      etr: planned ? plannedEnd : stopIso,
      source_updated_at: null,
      ingested_at: ingestedAt,
      location: geo.location,
      polygon: geo.polygon,
      metadata: {
        ...(planned ? { planned_start: startIso, planned_end: plannedEnd } : {}),
        type: rec.Type ?? null,
        type_text: typeText || null,
        status: rec.Status ?? null,
        record_id: rec.Id ?? null,
        location_precision: geo.polygon ? 'polygon_centroid' : 'point',
      },
    });
  }
  return outages;
}

export class SeSkekraftAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'se-skekraft',
    utility_name: 'Skellefteå Kraft',
    country: 'SE',
    region: 'SE-AC',
    source_platform: 'skekraft-driftinfo',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<SkekraftResponse>(FEED_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.results)) {
      throw new Error('Skellefteå Kraft feed did not return a results array');
    }
    const outages = normalizeSkekraft(raw, ingestedAt);
    return {
      outages,
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
