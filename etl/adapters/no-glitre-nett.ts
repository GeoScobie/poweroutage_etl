/**
 * Glitre Nett (Norway — Agder and the former Glitre/Buskerud area, including Norgesnett).
 *
 * Official Glitre Nett "Strømstanskart" GeoJSON (no authentication), loaded by
 * https://stromstans.glitrenett.no/ :
 *   Active:  GET https://stromstans.glitrenett.no/api/utfall/pagaende
 *   Planned: GET https://stromstans.glitrenett.no/api/utfall/kommende
 *
 * Both are GeoJSON FeatureCollections of WGS84 Points ([lng, lat]).
 * The map splits /pagaende the same way (see its bundle):
 *   _kind === 'fault'                       -> reported fault ("Innmeldt feil", TYPE 'melding')
 *   _kind !== 'fault' && TYPE_TXT 'Utkobling' -> ongoing planned disconnection
 *   otherwise                               -> ongoing unplanned outage ("Driftsforstyrrelse")
 * /kommende lists upcoming planned disconnections.
 *
 * Fault properties: EVENTID, GRIDLEVEL_TXT, MESSAGETIME, LASTUPDATED, REASON_TXT,
 *   RELATEDOUTAGEID, TYPE, _region, _kind, lat, lng.
 * Planned properties: EVENTID, STATE_TXT, STARTTIME, TIMELIMIT, TIMELIMIT2, TYPE_TXT,
 *   MUNICIPAL_TXT, NUM_AB, CUSTOMER_WEB_TEXT, _region, _kind, lat, lng.
 * NUM_AB is "Berørte kunder" (affected customers). Times are epoch milliseconds (UTC).
 * _region is Glitre's own area label (Sør, Øst, NN).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause } from '../utils/normalize.ts';

const BASE = 'https://stromstans.glitrenett.no/api/utfall';
export const GLITRE_ACTIVE_URL = BASE + '/pagaende';
export const GLITRE_PLANNED_URL = BASE + '/kommende';
const BOUNDS = { minLat: 57.8, maxLat: 62.5, minLng: 4.0, maxLng: 12.5 };

interface GlitreProps {
  EVENTID?: number | string | null;
  GRIDLEVEL_TXT?: string | null;
  MESSAGETIME?: number | null;
  LASTUPDATED?: number | null;
  REASON_TXT?: string | null;
  RELATEDOUTAGEID?: number | string | null;
  TYPE?: string | null;
  TYPE_TXT?: string | null;
  STATE_TXT?: string | null;
  STARTTIME?: number | null;
  TIMELIMIT?: number | null;
  TIMELIMIT2?: number | null;
  MUNICIPAL_TXT?: string | null;
  NUM_AB?: number | string | null;
  CUSTOMER_WEB_TEXT?: string | null;
  _region?: string | null;
  _kind?: string | null;
  lat?: number | null;
  lng?: number | null;
}

interface GlitreFeature {
  id?: number | string | null;
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: GlitreProps | null;
}

interface GlitreCollection {
  type?: string;
  features?: GlitreFeature[] | null;
}

function msToIso(v: unknown): string | null {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 1_000_000_000_000) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function pointOf(f: GlitreFeature): GeoPoint | null {
  const p = f.properties ?? {};
  let lat = typeof p.lat === 'number' ? p.lat : NaN;
  let lng = typeof p.lng === 'number' ? p.lng : NaN;
  const c = f.geometry?.coordinates;
  if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && Array.isArray(c) && f.geometry?.type === 'Point') {
    lng = Number(c[0]);
    lat = Number(c[1]);
  }
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < BOUNDS.minLat ||
    lat > BOUNDS.maxLat ||
    lng < BOUNDS.minLng ||
    lng > BOUNDS.maxLng
  ) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function customersOf(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function featuresOf(raw: GlitreCollection | null, label: string): GlitreFeature[] {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.features)) {
    throw new Error('Glitre Nett ' + label + ' returned no GeoJSON FeatureCollection');
  }
  return raw.features;
}

export function normalizeGlitre(
  active: GlitreCollection | null,
  planned: GlitreCollection | null,
  ingestedAt: string
): NormalizedOutage[] {
  const out: NormalizedOutage[] = [];
  const seen = new Set<string>();

  const push = (f: GlitreFeature, plannedFeed: boolean) => {
    const p = f.properties ?? {};
    const rawId = p.EVENTID ?? f.id;
    if (rawId === null || rawId === undefined || String(rawId).trim() === '') return;
    const location = pointOf(f);
    if (!location) return;

    const kind = cleanText(p._kind);
    const typeTxt = cleanText(p.TYPE_TXT);
    const isReportedFault = kind === 'fault';
    const isPlanned = plannedFeed || (!isReportedFault && /^utkobling$/i.test(typeTxt ?? ''));
    const sourceId = (isPlanned ? 'planned-' : 'fault-') + String(rawId).trim();
    if (seen.has(sourceId)) return;
    seen.add(sourceId);

    const municipality = cleanText(p.MUNICIPAL_TXT);
    const reason = cleanText(p.REASON_TXT) ?? cleanText(p.CUSTOMER_WEB_TEXT);
    const start = isPlanned ? msToIso(p.STARTTIME) : msToIso(p.MESSAGETIME);
    const end = isPlanned ? msToIso(p.TIMELIMIT2 ?? p.TIMELIMIT) : null;
    const updated = msToIso(p.LASTUPDATED) ?? ingestedAt;

    out.push({
      id: 'no-glitre-nett:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'no-glitre-nett',
      utility_name: 'Glitre Nett',
      source_platform: 'glitre-nett-geojson',
      country: 'NO',
      region: 'NO-ALL',
      municipality,
      area: municipality ?? cleanText(p._region),
      outage_type: isPlanned ? 'planned' : 'unplanned',
      customers_affected: customersOf(p.NUM_AB),
      customers_affected_masked: false,
      cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(reason),
      cause_raw: reason ?? (isReportedFault ? 'Innmeldt feil' : typeTxt),
      crew_status: 'unknown',
      crew_status_raw: cleanText(p.STATE_TXT),
      start_time: start,
      etr: end,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: {
        glitre_region: cleanText(p._region),
        kind,
        type: typeTxt ?? cleanText(p.TYPE),
        grid_level: cleanText(p.GRIDLEVEL_TXT),
        reported_fault: isReportedFault,
        related_outage_id: p.RELATEDOUTAGEID ?? null,
        planned_start: isPlanned ? start : null,
        planned_end: isPlanned ? end : null,
        location_precision: 'source_point',
      },
    });
  };

  for (const f of featuresOf(active, 'pagaende')) push(f, false);
  for (const f of featuresOf(planned, 'kommende')) push(f, true);
  return out;
}

export class NoGlitreNettAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'no-glitre-nett',
    utility_name: 'Glitre Nett',
    country: 'NO',
    region: 'NO-ALL',
    source_platform: 'glitre-nett-geojson',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const opts = { timeoutMs: 12_000, retries: 1, headers: { Accept: 'application/json' } };
    const [active, planned] = await Promise.all([
      fetchJson<GlitreCollection>(GLITRE_ACTIVE_URL, opts),
      fetchJson<GlitreCollection>(GLITRE_PLANNED_URL, opts),
    ]);
    const outages = normalizeGlitre(active, planned, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
