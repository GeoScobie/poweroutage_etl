/**
 * Göteborg Energi Elnät (Gothenburg and Partille, Sweden).
 *
 * Official Göteborg Energi electricity-only active outage KML feed loaded by
 * https://www.goteborgenergi.se/kundservice/avbrott/aktuella :
 *   GET https://www.goteborgenergi.se/GoteborgEnergi/Outages/FilteredOutagesKml.ashx?type=36857905&active=1
 *
 * type=36857905 restricts the feed strictly to Elnät (electricity; gas, district
 * heating, and cooling use other type IDs and are excluded).
 * active=1 restricts to currently active outages.
 *
 * Each <Placemark> provides:
 *   ExtendedData: outage_id, type (1 = planned, 2 = unplanned), status,
 *     current_affected_customers, occurred, planned_restored_time,
 *     simplified_cause, note_external
 *   Geometry: WGS84 <Polygon> or <Point> coordinates (lng,lat[,alt]).
 * Times are Sweden wall time (Europe/Stockholm).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, normalizeCause } from '../utils/normalize.ts';

const KML_URL =
  'https://www.goteborgenergi.se/GoteborgEnergi/Outages/FilteredOutagesKml.ashx?type=36857905&active=1';
const TIMEZONE = 'Europe/Stockholm';
const BOUNDS = { minLat: 57.4, maxLat: 58.0, minLng: 11.5, maxLng: 12.4 };

function parseStockholmTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return localDateTimeToIsoUtc(m[1] + 'T' + m[2] + ':' + (m[3] ?? '00'), TIMEZONE);
}

function parseKmlCoords(raw: string | undefined): GeoPoint[] {
  if (!raw) return [];
  const pts: GeoPoint[] = [];
  for (const token of raw.trim().split(/\s+/)) {
    const parts = token.split(',').map(Number);
    if (parts.length < 2) continue;
    const [lng, lat] = parts;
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
  return pts;
}

export function normalizeGoteborgKml(xml: string, ingestedAt: string): NormalizedOutage[] {
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();
  const placemarks = [...xml.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)];

  for (const pmMatch of placemarks) {
    const pm = pmMatch[1];
    const data: Record<string, string> = {};
    for (const dm of pm.matchAll(/<Data\s+name="([^"]+)">\s*<value>([\s\S]*?)<\/value>/g)) {
      data[dm[1]] = dm[2].trim();
    }

    const sourceId = cleanText(data.outage_id) ?? cleanText(data.outage_oid);
    if (!sourceId || seen.has(sourceId)) continue;
    seen.add(sourceId);

    const polyRaw = pm.match(/<Polygon\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/)?.[1];
    const ptRaw = pm.match(/<Point\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/)?.[1];

    const polyPts = parseKmlCoords(polyRaw);
    const ptPts = parseKmlCoords(ptRaw);
    const pts = polyPts.length > 0 ? polyPts : ptPts;
    if (pts.length === 0) continue;

    const avgLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
    const avgLng = pts.reduce((s, p) => s + p.lng, 0) / pts.length;
    const location: GeoPoint = {
      lat: Math.round(avgLat * 1e5) / 1e5,
      lng: Math.round(avgLng * 1e5) / 1e5,
    };

    let polygon: GeoPolygon | null = null;
    if (polyPts.length >= 3) {
      const ring = polyPts.map((p) => [Math.round(p.lng * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]);
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
      }
      if (ring.length >= 4) {
        polygon = { type: 'Polygon', coordinates: [ring] };
      }
    }

    const isPlanned = data.type === '1' || /planera/i.test(data.simplified_cause ?? '');
    const ccRaw = data.current_affected_customers ? Number(data.current_affected_customers) : NaN;
    const affected = Number.isFinite(ccRaw) && ccRaw >= 0 ? Math.round(ccRaw) : null;
    const causeRaw = cleanText(data.simplified_cause) ?? cleanText(data.note_external);
    const startTime = parseStockholmTime(data.occurred ?? data.reported);
    const etr = parseStockholmTime(data.planned_restored_time);

    outages.push({
      id: 'se-goteborg:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'se-goteborg',
      utility_name: 'Göteborg Energi Elnät',
      source_platform: 'goteborg-energi-kml',
      country: 'SE',
      region: 'SE-O',
      municipality: 'Göteborg',
      area: cleanText(data.note_external)?.slice(0, 240) ?? causeRaw,
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: affected,
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(causeRaw),
      cause_raw: causeRaw,
      crew_status: 'unknown',
      crew_status_raw: cleanText(data.status),
      start_time: startTime,
      etr,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon,
      metadata: {
        outage_oid: cleanText(data.outage_oid),
        planned_start: isPlanned ? startTime : null,
        planned_end: isPlanned ? etr : null,
        location_precision: polygon ? 'source_polygon' : 'source_point',
      },
    });
  }

  return outages;
}

export class SeGoteborgAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'se-goteborg',
    utility_name: 'Göteborg Energi Elnät',
    country: 'SE',
    region: 'SE-O',
    source_platform: 'goteborg-energi-kml',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await fetchText(KML_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/vnd.google-earth.kml+xml, application/xml, text/xml' },
    });
    if (!xml || !xml.includes('<kml')) {
      throw new Error('Göteborg Energi: invalid KML response');
    }
    const outages = normalizeGoteborgKml(xml, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
