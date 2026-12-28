/**
 * Town of Bedford, Virginia — Bedford Electric
 *
 * Official map: https://www.bedfordpoweroutage.com/
 * embeds https://utilisocial.io/apps/#/events/map?group=Bedford&...
 * Public events:
 *   GET https://utilisocial.io/datacapable/v1/map/events/Bedford?inProgress=true
 *
 * The endpoint can still return old restored events, so mirror the viewer's
 * active-time filter and drop restored, hidden, and non-electric events.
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
  toIsoUtc,
} from '../utils/normalize.ts';

const BEDFORD_URL =
  'https://utilisocial.io/datacapable/v1/map/events/Bedford?inProgress=true';

// Union of HIFLD Electric Retail Service Territories, EIA 1456 (returnExtentOnly, WGS84):
// [37.315353, -79.629687, 37.363364, -79.487211], and the Town of Bedford's own
// TownElectricServiceBoundary layer published by its official outage map.
const BEDFORD_BBOX: [number, number, number, number] = [37.278343, -79.643595, 37.608730, -79.345640];

interface BedfordEvent {
  id?: number | string | null;
  type?: string | null;
  title?: string | null;
  description?: string | null;
  status?: string | null;
  cause?: string | null;
  numPeople?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  startDate?: string | null;
  displayStartDate?: string | null;
  endDate?: string | null;
  etrDate?: string | null;
  lastUpdated?: string | null;
  publicVisibility?: boolean | null;
  enabled?: boolean | null;
  polygons?: Array<{ points?: Array<{ latitude?: number; longitude?: number }> | null }> | null;
}

const NON_ELECTRIC_RE =
  /\b(water|wastewater|sewer|hydrant|natural\s*gas|gas\s*leak|fiber|internet|broadband|telecom|stormwater|sanitation)\b/i;
const ELECTRIC_RE =
  /\b(electric|electricity|power|substation|feeder|transformer|wire|pole|breaker|grid)\b/i;

function inside(lat: unknown, lng: unknown): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  const [s, w, n, e] = BEDFORD_BBOX;
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= s && lat <= n && lng >= w && lng <= e;
}

export function parseBedfordEvents(raw: unknown, ingestedAt = new Date().toISOString()): AdapterExtractResult {
  if (!Array.isArray(raw)) {
    throw new Error('Bedford Electric DataCapable response was not an array');
  }
  const now = Date.parse(ingestedAt);
  const dedup = new Map<string, NormalizedOutage>();

  for (const e of raw as BedfordEvent[]) {
    if (!e || typeof e !== 'object' || e.id == null) continue;
    if (e.publicVisibility === false || e.enabled === false) continue;

    const type = (cleanText(e.type) ?? '').toUpperCase();
    if (type !== 'OUTAGE' && type !== 'PLANNED_OUTAGE') continue;

    const status = cleanText(e.status);
    if (status && /\b(restored|resolved|closed|cancel+ed)\b/i.test(status)) continue;

    const end = toIsoUtc(e.endDate);
    if (end && Date.parse(end) <= now) continue;

    const start = toIsoUtc(e.startDate ?? e.displayStartDate);
    const planned = type === 'PLANNED_OUTAGE' || /planned/i.test(
      [e.title, e.cause, e.status].filter((v) => typeof v === 'string').join(' ')
    );
    const displayStart = toIsoUtc(e.displayStartDate ?? e.startDate);
    if (displayStart && Date.parse(displayStart) > now && !planned) continue;

    const text = [e.title, e.description, e.cause].filter((v) => typeof v === 'string').join(' ');
    if (NON_ELECTRIC_RE.test(text) && !ELECTRIC_RE.test(text)) continue;

    const customers =
      typeof e.numPeople === 'number' && Number.isFinite(e.numPeople)
        ? Math.round(e.numPeople)
        : null;
    if (customers !== null && customers <= 0) continue;

    let polygon: GeoPolygon | null = null;
    if (Array.isArray(e.polygons)) {
      for (const p of e.polygons) {
        if (!Array.isArray(p?.points)) continue;
        const ring: number[][] = [];
        let valid = true;
        for (const pt of p.points) {
          if (!inside(pt?.latitude, pt?.longitude)) {
            valid = false;
            break;
          }
          ring.push([pt.longitude as number, pt.latitude as number]);
        }
        if (!valid || ring.length < 3) continue;
        const first = ring[0];
        const last = ring[ring.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
        polygon = { type: 'Polygon', coordinates: [ring] };
        break;
      }
    }

    let location: GeoPoint | null = null;
    if (inside(e.latitude, e.longitude)) {
      location = {
        lat: Number((e.latitude as number).toFixed(6)),
        lng: Number((e.longitude as number).toFixed(6)),
      };
    } else if (polygon) {
      location = polygonCentroid(polygon);
    }
    if (!location) continue;

    const sourceId = String(e.id);
    const id = 'us-va-bedford:' + sourceId;
    if (dedup.has(id)) continue;
    const cause = cleanText(e.cause);
    const outageType = planned ? 'planned' : 'unplanned';

    dedup.set(id, {
      id,
      source_outage_id: sourceId,
      utility_id: 'us-va-bedford',
      utility_name: 'Bedford Electric (Town of Bedford, VA)',
      country: 'US',
      region: 'US-VA',
      source_platform: 'datacapable-v1',
      municipality: 'Bedford',
      area: cleanText(e.title),
      outage_type: outageType,
      customers_affected: customers,
      customers_affected_masked: false,
      cause_category: normalizeCause(cause, outageType),
      cause_raw: cause,
      crew_status: normalizeCrewStatus(status),
      crew_status_raw: status,
      start_time: start,
      etr: toIsoUtc(e.etrDate),
      source_updated_at: toIsoUtc(e.lastUpdated) ?? ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon,
    });
  }

  const outages = Array.from(dedup.values());
  return {
    outages,
    customers_served: null,
    customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
    outages_reported: outages.length,
    source_updated_at: ingestedAt,
  };
}

export class BedfordElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-va-bedford',
    utility_name: 'Bedford Electric (Town of Bedford, VA)',
    country: 'US',
    region: 'US-VA',
    source_platform: 'datacapable-v1',
    bbox: BEDFORD_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const raw = await fetchJson<unknown>(BEDFORD_URL, { timeoutMs: 15_000 });
    return parseBedfordEvents(raw);
  }
}
