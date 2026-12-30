/**
 * Areti (Rome and Formello, Italy) fault and planned interruption map.
 *
 * Official Areti map JSON, the same file the public map loads:
 *   GET https://www.areti.it/gestione-rete/interruzioni-di-energia-elettrica.mappaGuastiNew.json
 *   { result: 'OK', body: { lastUpdateBucket, Cabina: [ ... ] | { ... } } }
 *
 * Each Cabina row is one secondary substation (cabina):
 *   avviso                 notice id (stable per interruption)
 *   coordinataX / Y        WGS84 longitude / latitude (the site plots X as lng, Y as lat)
 *   numeroPod              affected points of delivery (POD), used as customers_affected
 *   inizioInterruzione     start, DD/MM/YYYY HH:mm, Europe/Rome wall time
 *   ripristinoPrevisto     expected restoration, same format (an estimate, may slip)
 *   infoAggiornateAl       row update time, same format
 *   tipoDisalimentazione   'Accidentale' (fault) or 'Programmata' (planned)
 *   comune, localita       municipality and locality
 *
 * Cabina is normally an array. A single object is accepted as a one-row list.
 * body.lastUpdateBucket has been observed months stale, so it is not used;
 * source_updated_at is the newest infoAggiornateAl.
 *
 * Planned rows carry metadata.planned_end so the pipeline-wide status
 * normalization can hold back future work and drop ended work. A fault whose
 * expected restoration has passed stays active while Areti still lists it,
 * because that time is only an estimate.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const FEED_URL =
  'https://www.areti.it/gestione-rete/interruzioni-di-energia-elettrica.mappaGuastiNew.json';
const TIMEZONE = 'Europe/Rome';

// Rome and Formello service area, with margin.
const BOUNDS = { minLat: 41.6, maxLat: 42.25, minLng: 12.0, maxLng: 12.95 };

export interface AretiCabina {
  avviso?: string | null;
  cabina?: string | number | null;
  inizioInterruzione?: string | null;
  ripristinoPrevisto?: string | null;
  infoAggiornateAl?: string | null;
  coordinataX?: string | number | null;
  coordinataY?: string | number | null;
  numeroPod?: string | number | null;
  comune?: string | null;
  localita?: string | null;
  tipoDisalimentazione?: string | null;
  notes?: string | null;
  source?: string | null;
}

export interface AretiResponse {
  result?: string | null;
  body?: {
    lastUpdateBucket?: string | null;
    Cabina?: AretiCabina[] | AretiCabina | null;
  } | null;
}

/** DD/MM/YYYY HH:mm (Europe/Rome) -> ISO UTC. */
export function aretiLocalToIso(value: string | null | undefined): string | null {
  const s = cleanText(value);
  if (!s) return null;
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss] = m;
  return localDateTimeToIsoUtc(
    `${yyyy}-${mm}-${dd}T${hh.padStart(2, '0')}:${mi}:${ss ?? '00'}`,
    TIMEZONE
  );
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Cabina may be a list or, for a single interruption, one object. */
export function aretiCabinaRows(response: AretiResponse | null): AretiCabina[] {
  const cabina = response?.body?.Cabina;
  if (cabina === null || cabina === undefined) return [];
  if (Array.isArray(cabina)) return cabina.filter((c) => c && typeof c === 'object');
  if (typeof cabina === 'object') return [cabina];
  return [];
}

function point(row: AretiCabina): GeoPoint | null {
  const lng = toNumber(row.coordinataX);
  const lat = toNumber(row.coordinataY);
  if (lat === null || lng === null) return null;
  if (lat < BOUNDS.minLat || lat > BOUNDS.maxLat || lng < BOUNDS.minLng || lng > BOUNDS.maxLng) {
    return null;
  }
  return { lat, lng };
}

export function normalizeAreti(
  response: AretiResponse | null,
  ingestedAt: string
): { outages: NormalizedOutage[]; sourceUpdatedAt: string | null } {
  const rows = aretiCabinaRows(response);
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();
  let latest: string | null = null;

  for (const row of rows) {
    const updated = aretiLocalToIso(row.infoAggiornateAl);
    if (updated && (!latest || updated > latest)) latest = updated;

    const location = point(row);
    if (!location) continue;

    const tipo = (cleanText(row.tipoDisalimentazione) ?? '').toLowerCase();
    const planned = tipo.startsWith('programmata');
    const startIso = aretiLocalToIso(row.inizioInterruzione);
    const endIso = aretiLocalToIso(row.ripristinoPrevisto);

    const avviso = cleanText(row.avviso);
    const cabina = row.cabina === null || row.cabina === undefined ? '' : String(row.cabina).trim();
    const sourceId = avviso ? `${avviso}-${cabina}` : `${cabina}-${row.inizioInterruzione ?? ''}`;
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    const pods = toNumber(row.numeroPod);
    const notes = cleanText(row.notes);

    outages.push({
      id: `it-areti:${sourceId}`,
      source_outage_id: sourceId,
      utility_id: 'it-areti',
      utility_name: 'Areti (Rome and Formello)',
      source_platform: 'areti-mappa-guasti',
      country: 'IT',
      region: 'IT-62',
      municipality: cleanText(row.comune),
      area: cleanText(row.localita),
      outage_type: planned ? 'planned' : 'unplanned',
      customers_affected: pods !== null && pods >= 0 ? Math.round(pods) : null,
      customers_affected_masked: false,
      cause_category: planned ? 'planned_maintenance' : 'unknown',
      cause_raw: cleanText(row.tipoDisalimentazione),
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: startIso,
      etr: endIso,
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: {
        ...(planned ? { planned_start: startIso, planned_end: endIso } : {}),
        cabina: cabina || null,
        avviso,
        count_unit: 'POD (punti di prelievo)',
        location_precision: 'substation_point',
        ...(notes && notes !== '-' ? { notes } : {}),
      },
    });
  }

  return { outages, sourceUpdatedAt: latest };
}

export class ItAretiAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'it-areti',
    utility_name: 'Areti (Rome and Formello)',
    country: 'IT',
    region: 'IT-62',
    source_platform: 'areti-mappa-guasti',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<AretiResponse>(FEED_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (!raw || typeof raw !== 'object') throw new Error('Areti feed returned no data');
    if ((raw.result ?? '').toUpperCase() !== 'OK') {
      throw new Error(`Areti feed result ${String(raw.result)}`);
    }
    const { outages, sourceUpdatedAt } = normalizeAreti(raw, ingestedAt);
    const affected = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
    return {
      outages,
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: affected,
      outages_reported: outages.length,
    };
  }
}
