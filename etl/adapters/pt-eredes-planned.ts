/**
 * E-REDES (mainland Portugal) scheduled maintenance adapter.
 *
 * Official E-REDES open data (CC BY 4.0), OpenDataSoft Explore API:
 *   GET https://e-redes.opendatasoft.com/api/explore/v2.1/catalog/datasets/network-scheduling-work/exports/json
 *       One row per 7-digit postal code affected by a scheduled intervention.
 *       Fields: zipcode, municipality, parish, startdatetime, enddatetime,
 *       durationallocation, interrupcao_programada, updatedatetime, data.
 *       The export endpoint is used because /records caps limit at 100.
 *
 * Only rows with interrupcao_programada = 1 (a scheduled supply interruption) are used.
 * Rows are grouped into one planned outage per (start, end, parish).
 *
 * The dataset has no coordinates, and its municipality / parish labels are sometimes
 * wrong (e.g. a Loures postal code labelled "Gafanha da Encarnacao"). Location is
 * resolved from a precomputed lookup (etl/data/pt-eredes-geo.json):
 *   1. the postal code gives the municipality (GeoNames PT postal codes, CC BY 4.0);
 *   2. if the row's parish exists in that municipality, use that parish centroid
 *      (civil-parishes-portugal-v2, public domain);
 *   3. otherwise the row joins the parish that holds most of the same
 *      interruption's postal codes in that municipality;
 *   4. otherwise the municipality centroid.
 * Rows that cannot be placed in a mainland municipality are dropped rather than guessed.
 *
 * E-REDES publishes no customer counts here, so customers_affected is null.
 * Times are mainland Portugal wall time (Europe/Lisbon). Every row is emitted as
 * planned with start_time and metadata.planned_end; the pipeline-wide status
 * normalization decides future / active / ended.
 */

import { readFileSync } from 'node:fs';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc, stableHash } from '../utils/normalize.ts';

const EXPORT_URL =
  'https://e-redes.opendatasoft.com/api/explore/v2.1/catalog/datasets/network-scheduling-work/exports/json';
const TIMEZONE = 'Europe/Lisbon';

interface GeoLookup {
  municipalities: Record<string, [number, number, string]>;
  parishes: Array<[string, string[], number, number, string, string]>;
  cp4_municipality: Record<string, string>;
  cp7_exceptions: Record<string, string>;
}

interface SchedulingRow {
  zipcode?: string | null;
  municipality?: string | null;
  parish?: string | null;
  startdatetime?: string | null;
  enddatetime?: string | null;
  interrupcao_programada?: number | string | null;
  updatedatetime?: string | null;
}

export function normalizePlaceName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

const lookup = JSON.parse(
  readFileSync(new URL('../data/pt-eredes-geo.json', import.meta.url), 'utf8')
) as GeoLookup;

const parishIndex = new Map<string, { point: GeoPoint; municipality: string; parish: string }>();
for (const [muni, names, lat, lng, muniLabel, parishLabel] of lookup.parishes) {
  for (const name of names) {
    const key = muni + '|' + name;
    if (!parishIndex.has(key)) {
      parishIndex.set(key, {
        point: { lat, lng },
        municipality: muniLabel,
        parish: parishLabel,
      });
    }
  }
}

function zipMunicipality(zip: string | null | undefined): string | null {
  const z = (zip ?? '').trim();
  if (!/^\d{4}-\d{3}$/.test(z)) return null;
  return lookup.cp7_exceptions[z] ?? lookup.cp4_municipality[z.slice(0, 4)] ?? null;
}

interface PlacedRow {
  row: SchedulingRow;
  municipalityKey: string;
  parishKey: string | null; // null = parish not resolved yet
}

/** Place one row in a mainland municipality and, when possible, a parish. */
export function placeRow(row: SchedulingRow): PlacedRow | null {
  const zipMuni = zipMunicipality(row.zipcode);
  const labelMuni = normalizePlaceName(row.municipality);
  const parish = normalizePlaceName(row.parish);

  if (zipMuni && lookup.municipalities[zipMuni]) {
    if (parish && parishIndex.has(zipMuni + '|' + parish)) {
      return { row, municipalityKey: zipMuni, parishKey: parish };
    }
    return { row, municipalityKey: zipMuni, parishKey: null };
  }
  // Postal code unknown: trust the labels only when they agree with each other.
  if (labelMuni && lookup.municipalities[labelMuni]) {
    if (parish && parishIndex.has(labelMuni + '|' + parish)) {
      return { row, municipalityKey: labelMuni, parishKey: parish };
    }
    return { row, municipalityKey: labelMuni, parishKey: null };
  }
  return null;
}

function isScheduledInterruption(row: SchedulingRow): boolean {
  const v = row.interrupcao_programada;
  return v === 1 || v === '1';
}

export class PtEredesPlannedAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'pt-eredes-planned',
    utility_name: 'E-REDES (mainland Portugal, planned interruptions)',
    country: 'PT',
    region: 'PT-ALL',
    source_platform: 'opendatasoft-e-redes',
    bbox: [36.9, -9.6, 42.2, -6.1],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<SchedulingRow[] | string>(EXPORT_URL, {
      timeoutMs: 30_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (raw === null || raw === undefined) throw new Error('E-REDES export returned no data');
    const rows: SchedulingRow[] =
      typeof raw === 'string' ? (JSON.parse(raw) as SchedulingRow[]) : raw;
    if (!Array.isArray(rows)) throw new Error('E-REDES export did not return a JSON array');

    const interruptions = rows.filter((r) => r && isScheduledInterruption(r));

    const windows = new Map<string, PlacedRow[]>();
    for (const row of interruptions) {
      if (!row.startdatetime || !row.enddatetime) continue;
      const placed = placeRow(row);
      if (!placed) continue; // cannot be placed honestly: drop rather than guess
      const key = row.startdatetime + '|' + row.enddatetime;
      const list = windows.get(key) ?? [];
      list.push(placed);
      windows.set(key, list);
    }

    const outages: NormalizedOutage[] = [];
    let latestUpdate: string | null = null;

    for (const [windowKey, placedRows] of windows) {
      const [startLocal, endLocal] = windowKey.split('|');
      const startIso = localDateTimeToIsoUtc(startLocal, TIMEZONE);
      const endIso = localDateTimeToIsoUtc(endLocal, TIMEZONE);

      const dominant = new Map<string, Map<string, number>>();
      for (const p of placedRows) {
        if (!p.parishKey) continue;
        const m = dominant.get(p.municipalityKey) ?? new Map<string, number>();
        m.set(p.parishKey, (m.get(p.parishKey) ?? 0) + 1);
        dominant.set(p.municipalityKey, m);
      }

      const groups = new Map<
        string,
        { municipalityKey: string; parishKey: string | null; rows: SchedulingRow[]; viaSibling: number }
      >();
      for (const p of placedRows) {
        let parishKey = p.parishKey;
        let sibling = 0;
        if (!parishKey) {
          const m = dominant.get(p.municipalityKey);
          if (m && m.size > 0) {
            parishKey = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
            sibling = 1;
          }
        }
        const gkey = p.municipalityKey + '|' + (parishKey ?? '');
        const g = groups.get(gkey) ?? {
          municipalityKey: p.municipalityKey,
          parishKey,
          rows: [],
          viaSibling: 0,
        };
        g.rows.push(p.row);
        g.viaSibling += sibling;
        groups.set(gkey, g);
      }

      for (const g of groups.values()) {
        const parishHit = g.parishKey ? parishIndex.get(g.municipalityKey + '|' + g.parishKey) : undefined;
        const muni = lookup.municipalities[g.municipalityKey];
        if (!muni) continue;
        const location: GeoPoint = parishHit ? parishHit.point : { lat: muni[0], lng: muni[1] };
        const municipalityName = parishHit?.municipality ?? muni[2];
        const parishName = parishHit?.parish ?? null;
        const precision = parishHit
          ? g.viaSibling === g.rows.length
            ? 'parish_centroid_from_same_interruption'
            : 'parish_centroid'
          : 'municipality_centroid';

        const zipcodes = Array.from(
          new Set(g.rows.map((r) => cleanText(r.zipcode)).filter((z): z is string => Boolean(z)))
        ).sort();
        for (const r of g.rows) {
          const u = cleanText(r.updatedatetime);
          if (u && (!latestUpdate || u > latestUpdate)) latestUpdate = u;
        }

        const sourceId = stableHash(
          [startLocal, endLocal, g.municipalityKey, g.parishKey ?? ''].join('|')
        );
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: municipalityName,
          area: parishName,
          outage_type: 'planned',
          customers_affected: null,
          customers_affected_masked: false,
          cause_category: 'planned_maintenance',
          cause_raw: 'Interrupcao programada (scheduled maintenance)',
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: startIso,
          etr: endIso,
          source_updated_at: null,
          ingested_at: ingestedAt,
          location,
          polygon: null,
          metadata: {
            planned_start: startIso,
            planned_end: endIso,
            location_precision: precision,
            postal_codes: zipcodes,
            postal_code_count: zipcodes.length,
            source_municipality_labels: Array.from(
              new Set(g.rows.map((r) => cleanText(r.municipality)).filter(Boolean))
            ),
            source_parish_labels: Array.from(
              new Set(g.rows.map((r) => cleanText(r.parish)).filter(Boolean))
            ),
          },
        });
      }
    }

    outages.sort(
      (a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? '') || a.id.localeCompare(b.id)
    );

    return {
      outages,
      source_updated_at: latestUpdate ? `${latestUpdate}T00:00:00.000Z` : null,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
