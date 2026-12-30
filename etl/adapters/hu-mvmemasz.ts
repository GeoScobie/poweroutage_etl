/**
 * MVM Émász (northern Hungary) outage map.
 *
 * Public JSON loaded by the operator's planned-outage map
 * https://mvmemaszhalozat.hu/ugyfeleinknek/hasznos-informaciok/tervezett-aramszunetek :
 *   GET https://mvmemaszhalozat.hu/elmu/ZavartatasTerkep/GetZavartatasok?vallalat=EMASZ
 *   { status, lastFetch, zavartatasok: [ ... ] }
 *
 * Each row is one transformer (Trafo) with Latitude / Longitude, Tervezett
 * (planned), Telepulesek (settlements), ErintettCimek (affected address count),
 * and Cimek[].Datumok [{ From, To }] as ASP.NET "/Date(ms)/" UTC milliseconds.
 * The row-level Datumok can list only the first window, so windows are collected
 * from the address rows and merged with the row-level list.
 *
 * One record per transformer per distinct window. ErintettCimek counts addresses,
 * not customers, so customers_affected is null and the address count is metadata.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

const FEED_URL =
  'https://mvmemaszhalozat.hu/elmu/ZavartatasTerkep/GetZavartatasok?vallalat=EMASZ';
const BOUNDS = { minLat: 45.6, maxLat: 48.7, minLng: 16.0, maxLng: 23.0 };

interface EmaszInterval {
  From?: string | null;
  To?: string | null;
}

export interface EmaszRow {
  Trafo?: string | null;
  Tervezett?: boolean | null;
  Latitude?: number | null;
  Longitude?: number | null;
  ErintettCimek?: number | null;
  Telepulesek?: string[] | null;
  Cimek?: Array<{ Telepules?: string | null; Cim?: string | null; Datumok?: EmaszInterval[] | null }> | null;
  Datumok?: EmaszInterval[] | null;
}

export interface EmaszResponse {
  status?: number | string | null;
  lastFetch?: string | null;
  zavartatasok?: EmaszRow[] | null;
}

/** "/Date(1799222400000)/" -> ISO UTC. */
export function emaszDate(value: string | null | undefined): string | null {
  const m = (value ?? '').match(/\/Date\((-?\d+)(?:[+-]\d{4})?\)\//);
  if (!m) return null;
  const ms = Number(m[1]);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function normalizeEmasz(response: EmaszResponse | null, ingestedAt: string): NormalizedOutage[] {
  const rows = Array.isArray(response?.zavartatasok) ? response!.zavartatasok! : [];
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row) continue;
    const lat = row.Latitude;
    const lng = row.Longitude;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    if (lat < BOUNDS.minLat || lat > BOUNDS.maxLat || lng < BOUNDS.minLng || lng > BOUNDS.maxLng) continue;

    const windows = new Map<string, { start: string | null; end: string | null }>();
    const add = (list: EmaszInterval[] | null | undefined) => {
      for (const iv of list ?? []) {
        const start = emaszDate(iv?.From);
        const end = emaszDate(iv?.To);
        if (!start) continue;
        windows.set(`${start}|${end ?? ''}`, { start, end });
      }
    };
    add(row.Datumok);
    for (const c of row.Cimek ?? []) add(c?.Datumok);
    if (windows.size === 0) windows.set('|', { start: null, end: null });

    const trafo = cleanText(row.Trafo) ?? '';
    const towns = Array.from(new Set((row.Telepulesek ?? []).map((t) => cleanText(t)).filter((t): t is string => Boolean(t))));
    const streets = Array.from(
      new Set((row.Cimek ?? []).map((c) => cleanText(c?.Cim)).filter((s): s is string => Boolean(s)))
    );
    const planned = row.Tervezett !== false;

    for (const w of windows.values()) {
      const sourceId = stableHash([trafo, w.start ?? '', w.end ?? ''].join('|'));
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);
      outages.push({
        id: `hu-mvmemasz:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: 'hu-mvmemasz',
        utility_name: 'MVM Émász',
        source_platform: 'mvm-zavartatas-terkep',
        country: 'HU',
        region: 'HU-ALL',
        municipality: towns[0] ?? null,
        area: streets.length ? streets.slice(0, 5).join(', ') : null,
        outage_type: planned ? 'planned' : 'unplanned',
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: planned ? 'planned_maintenance' : 'unknown',
        cause_raw: planned ? 'Tervezett karbantartás (planned maintenance)' : 'Üzemzavar (fault)',
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: w.start,
        etr: w.end,
        source_updated_at: null,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
        metadata: {
          ...(planned ? { planned_start: w.start, planned_end: w.end } : {}),
          transformer: trafo || null,
          affected_addresses:
            typeof row.ErintettCimek === 'number' ? row.ErintettCimek : null,
          municipalities: towns,
          location_precision: 'transformer_point',
        },
      });
    }
  }
  return outages;
}

export class HuMvmEmaszAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'hu-mvmemasz',
    utility_name: 'MVM Émász',
    country: 'HU',
    region: 'HU-ALL',
    source_platform: 'mvm-zavartatas-terkep',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<EmaszResponse>(FEED_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.zavartatasok)) {
      throw new Error('MVM Émász feed did not return a zavartatasok array');
    }
    const outages = normalizeEmasz(raw, ingestedAt);
    return {
      outages,
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
