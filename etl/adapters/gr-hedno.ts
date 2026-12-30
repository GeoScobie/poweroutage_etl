/**
 * HEDNO / DEDDIE (ΔΕΔΔΗΕ), Greece: planned interruptions and live faults.
 *
 * Read-only GET endpoints used by the public app https://my.deddie.gr/power-failures :
 *   GET https://myapi.deddie.gr/api/v1/planned-outages/prefectures
 *       [{ id, name, faultsPrefectureId }]
 *   GET https://myapi.deddie.gr/api/v1/planned-outages?prefectureId={id}
 *       [{ id, startDate, endDate, territoryDescription, purpose, municipalities: [{ id, name, prefix }] }]
 *   GET https://myapi.deddie.gr/api/v1/power-failures/prefecture-outages?prefectureId={faultsPrefectureId}
 *       { powerFailureOutagePerPrefectureResponse: [{ id, start_date, end_date, end_date_announced,
 *         is_scheduled, cause, description, ... }] }
 *
 * The fault endpoint takes faultsPrefectureId, not the planned-outage id. The site
 * skips the fault request when faultsPrefectureId is null (two regional entries).
 * Querying it with the planned id makes the server fail with HTTP 500.
 *
 * Polling, kept polite:
 *   - prefecture list: cached 24 h
 *   - planned outages: all prefectures, one at a time, refreshed every 2 h
 *   - faults: a rotating slice of 10 prefectures per cycle, one at a time,
 *     so every prefecture is checked about every 30 min at a 5-minute cycle
 *   - a failed request keeps that prefecture's last good data
 *   - state is saved in .cache/gr-hedno-state.json
 *
 * Neither feed has coordinates. Location comes from etl/data/gr-hedno-geo.json
 * (GeoNames, CC BY 4.0): the HEDNO municipality id, then a name match inside the
 * same prefecture, then the prefecture centroid. One record is emitted per
 * municipality listed on a planned interruption.
 *
 * Planned windows longer than 31 days (a few span years) are dropped.
 * A scheduled item from the fault feed is dropped when the planned feed already
 * has the same id, or a planned interruption in the same municipality overlaps it.
 * No customer counts are published, so customers_affected is null.
 * Times are naive Europe/Athens wall time.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const API = 'https://myapi.deddie.gr/api/v1';
const TIMEZONE = 'Europe/Athens';
const PLANNED_TTL_MS = 2 * 60 * 60 * 1000;
const PREFECTURES_TTL_MS = 24 * 60 * 60 * 1000;
const FAULT_SLICE = 10;
const REQUEST_GAP_MS = 300;
const MAX_PLANNED_DAYS = 31;

interface GeoLookup {
  municipalities: Record<string, [number, number, string, string, string, number]>;
  prefectures: Record<string, [number, number, string, string, string, string | null]>;
  names: Array<[string, string, string, number, number, string, string]>;
}

const geo = JSON.parse(
  readFileSync(new URL('../data/gr-hedno-geo.json', import.meta.url), 'utf8')
) as GeoLookup;

const LATIN_TO_GREEK: Record<string, string> = {
  A: 'Α', B: 'Β', E: 'Ε', Z: 'Ζ', H: 'Η', I: 'Ι', K: 'Κ', M: 'Μ',
  N: 'Ν', O: 'Ο', P: 'Ρ', T: 'Τ', Y: 'Υ', X: 'Χ',
};

export function normalizeGreekName(value: string | null | undefined): string {
  const mapped = (value ?? '').replace(/[ABEZHIKMNOPTYX]/g, (c) => LATIN_TO_GREEK[c] ?? c);
  return mapped
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/ς/g, 'Σ')
    .replace(/[^\u0391-\u03A90-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(ΔΗΜΟΣ|ΔΗΜΟΤΙΚΗ ΕΝΟΤΗΤΑ) /, '');
}

interface NameHit {
  point: GeoPoint;
  label: string;
  kind: string;
}

const nameIndex = new Map<string, NameHit[]>();
for (const [name, adm1, adm2, lat, lng, label, kind] of geo.names) {
  const hit = { point: { lat, lng }, label, kind };
  for (const key of [adm1 + '|' + adm2 + '|' + name, adm1 + '|*|' + name]) {
    const list = nameIndex.get(key) ?? [];
    list.push(hit);
    nameIndex.set(key, list);
  }
}

export interface Placed {
  point: GeoPoint;
  precision: string;
  label: string | null;
}

export function placeMunicipality(
  municipalityId: number | string | null | undefined,
  municipalityName: string | null | undefined,
  prefectureId: number | string
): Placed | null {
  if (municipalityId !== null && municipalityId !== undefined) {
    const hit = geo.municipalities[String(municipalityId)];
    if (hit) return { point: { lat: hit[0], lng: hit[1] }, precision: hit[4] + '_centroid', label: hit[2] };
  }
  const pref = geo.prefectures[String(prefectureId)];
  const parts = (municipalityName ?? '').split('/').map((p) => normalizeGreekName(p)).filter(Boolean);
  if (pref) {
    const [adm1, adm2] = [pref[4], pref[5]];
    for (const part of parts.reverse()) {
      const keys = adm2 ? [adm1 + '|' + adm2 + '|' + part] : [adm1 + '|*|' + part];
      for (const key of keys) {
        const hits = nameIndex.get(key);
        if (hits && hits.length === 1) {
          return { point: hits[0].point, precision: hits[0].kind + '_name_match', label: part };
        }
      }
    }
  }
  return null;
}

export function prefecturePoint(prefectureId: number | string): Placed | null {
  const pref = geo.prefectures[String(prefectureId)];
  if (!pref) return null;
  return { point: { lat: pref[0], lng: pref[1] }, precision: 'prefecture_centroid', label: null };
}

export interface HednoPrefecture {
  id: number;
  name: string;
  faultsPrefectureId: string | null;
}

interface HednoMunicipality {
  id?: number | null;
  name?: string | null;
  prefix?: string | null;
}

export interface HednoPlanned {
  id?: number | string | null;
  startDate?: string | null;
  endDate?: string | null;
  territoryDescription?: string | null;
  purpose?: string | null;
  municipalities?: HednoMunicipality[] | null;
}

export interface HednoFault {
  id?: number | string | null;
  start_date?: string | null;
  startDate?: string | null;
  end_date?: string | null;
  endDate?: string | null;
  end_date_announced?: string | null;
  endDateAnnounced?: string | null;
  is_scheduled?: boolean | number | string | null;
  isScheduled?: boolean | number | string | null;
  cause?: string | null;
  description?: string | null;
  lektikoGenikonDiakoponList?: Array<{ text?: string | null }> | null;
  kallikratikosOTAList?: Array<{ peri?: string | null; id?: number | null }> | null;
  kallikratikiDhmotikiEnothtaList?: Array<{ peri?: string | null }> | null;
}

export function faultRows(body: unknown): HednoFault[] {
  if (Array.isArray(body)) return body as HednoFault[];
  if (body && typeof body === 'object') {
    const obj = body as Record<string, unknown>;
    const rows =
      obj.powerFailureOutagePerPrefectureResponse ?? obj.powerFailureOutagePerPrefectureAndMunicipalityResponse;
    if (Array.isArray(rows)) return rows as HednoFault[];
  }
  return [];
}

/** Naive local time, or an explicit offset, -> ISO UTC. */
export function hednoTime(value: string | null | undefined): string | null {
  const s = cleanText(value);
  if (!s) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return localDateTimeToIsoUtc(`${m[1]}T${m[2]}:${m[3] ?? '00'}`, TIMEZONE);
}

function truthy(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}

interface PrefState<T> {
  rows: T[];
  fetchedAt: number;
}

interface HednoState {
  prefectures: HednoPrefecture[];
  prefecturesFetchedAt: number;
  planned: Record<string, PrefState<HednoPlanned>>;
  plannedRefreshedAt: number;
  faults: Record<string, PrefState<HednoFault>>;
  faultCursor: number;
}

function stateFile(): string {
  return path.join(process.cwd(), '.cache', 'gr-hedno-state.json');
}

function emptyState(): HednoState {
  return {
    prefectures: [],
    prefecturesFetchedAt: 0,
    planned: {},
    plannedRefreshedAt: 0,
    faults: {},
    faultCursor: 0,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson<T>(url: string): Promise<T> {
  const data = await fetchJson<T>(url, {
    timeoutMs: 25_000,
    retries: 1,
    headers: { Accept: 'application/json' },
  });
  if (data === null || data === undefined) throw new Error('empty response');
  return data;
}

export class GrHednoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'gr-hedno',
    utility_name: 'HEDNO / DEDDIE (Greece)',
    country: 'GR',
    region: 'GR-ALL',
    source_platform: 'hedno-myapi',
    bbox: [34.7, 19.3, 41.8, 29.7],
  };

  private state: HednoState | null = null;

  private async loadState(): Promise<HednoState> {
    if (this.state) return this.state;
    try {
      const parsed = JSON.parse(await readFile(stateFile(), 'utf8')) as Partial<HednoState>;
      this.state = { ...emptyState(), ...parsed };
    } catch {
      this.state = emptyState();
    }
    return this.state;
  }

  private async saveState(state: HednoState): Promise<void> {
    try {
      const file = stateFile();
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      await writeFile(tmp, JSON.stringify(state));
      await rename(tmp, file);
    } catch (err) {
      console.warn('[gr-hedno] state cache write failed: ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const now = Date.now();
    const state = await this.loadState();

    if (state.prefectures.length === 0 || now - state.prefecturesFetchedAt > PREFECTURES_TTL_MS) {
      try {
        const list = await getJson<HednoPrefecture[]>(API + '/planned-outages/prefectures');
        if (Array.isArray(list) && list.length > 0) {
          state.prefectures = list;
          state.prefecturesFetchedAt = now;
        }
      } catch (err) {
        if (state.prefectures.length === 0) throw err;
      }
      await sleep(REQUEST_GAP_MS);
    }
    const prefectures = state.prefectures;
    if (prefectures.length === 0) throw new Error('HEDNO prefecture list unavailable');

    let failures = 0;
    let requests = 0;

    if (now - state.plannedRefreshedAt > PLANNED_TTL_MS) {
      let ok = 0;
      for (const pref of prefectures) {
        try {
          const rows = await getJson<HednoPlanned[]>(API + '/planned-outages?prefectureId=' + pref.id);
          if (Array.isArray(rows)) {
            state.planned[String(pref.id)] = { rows, fetchedAt: Date.now() };
            ok += 1;
          }
        } catch {
          failures += 1;
        }
        requests += 1;
        await sleep(REQUEST_GAP_MS);
      }
      // Only start the 2 h clock when most prefectures answered; otherwise retry next cycle.
      if (ok >= Math.ceil(prefectures.length / 2)) state.plannedRefreshedAt = Date.now();
    }

    const faultPrefs = prefectures.filter((p) => p.faultsPrefectureId);
    if (faultPrefs.length > 0) {
      const start = state.faultCursor % faultPrefs.length;
      const slice = Math.min(FAULT_SLICE, faultPrefs.length);
      for (let i = 0; i < slice; i++) {
        const pref = faultPrefs[(start + i) % faultPrefs.length];
        try {
          const body = await getJson<unknown>(
            API + '/power-failures/prefecture-outages?prefectureId=' + encodeURIComponent(String(pref.faultsPrefectureId))
          );
          state.faults[String(pref.id)] = { rows: faultRows(body), fetchedAt: Date.now() };
        } catch {
          failures += 1;
        }
        requests += 1;
        await sleep(REQUEST_GAP_MS);
      }
      state.faultCursor = (start + slice) % faultPrefs.length;
    }

    await this.saveState(state);

    const haveAny =
      Object.keys(state.planned).length > 0 || Object.keys(state.faults).length > 0;
    if (!haveAny) throw new Error('HEDNO returned no usable data (' + failures + ' failed requests)');

    const outages = buildHednoOutages(prefectures, state.planned, state.faults, ingestedAt);
    if (failures > 0) {
      console.warn(`[gr-hedno] ${failures} of ${requests} requests failed; kept last good data`);
    }
    return {
      outages,
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}

export function buildHednoOutages(
  prefectures: HednoPrefecture[],
  planned: Record<string, PrefState<HednoPlanned>>,
  faults: Record<string, PrefState<HednoFault>>,
  ingestedAt: string
): NormalizedOutage[] {
  const outages: NormalizedOutage[] = [];
  const plannedIds = new Set<string>();
  const plannedWindows: Array<{ municipalityIds: Set<string>; start: number; end: number }> = [];
  const seen = new Set<string>();

  for (const pref of prefectures) {
    const rows = planned[String(pref.id)]?.rows ?? [];
    for (const row of rows) {
      if (!row || row.id === null || row.id === undefined) continue;
      const startIso = hednoTime(row.startDate);
      const endIso = hednoTime(row.endDate);
      if (!startIso) continue;
      if (endIso) {
        const days = (Date.parse(endIso) - Date.parse(startIso)) / 86_400_000;
        if (days > MAX_PLANNED_DAYS) continue;
      }
      plannedIds.add(String(row.id));
      const munis = row.municipalities ?? [];
      plannedWindows.push({
        municipalityIds: new Set(munis.map((m) => String(m.id))),
        start: Date.parse(startIso),
        end: endIso ? Date.parse(endIso) : Date.parse(startIso),
      });

      const targets: Array<{ key: string; placed: Placed; municipality: string | null }> = [];
      for (const m of munis) {
        const placed = placeMunicipality(m.id, m.name, pref.id);
        if (placed) targets.push({ key: String(m.id ?? m.name), placed, municipality: cleanText(m.name) });
      }
      if (targets.length === 0) {
        const placed = prefecturePoint(pref.id);
        if (!placed) continue;
        targets.push({ key: 'pref', placed, municipality: null });
      }

      for (const t of targets) {
        const sourceId = `planned-${row.id}-${t.key}`;
        if (seen.has(sourceId)) continue;
        seen.add(sourceId);
        outages.push({
          id: `gr-hedno:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: 'gr-hedno',
          utility_name: 'HEDNO / DEDDIE (Greece)',
          source_platform: 'hedno-myapi',
          country: 'GR',
          region: 'GR-ALL',
          municipality: t.municipality,
          area: cleanText((row.territoryDescription ?? '').replace(/\s+/g, ' '))?.slice(0, 300) ?? null,
          outage_type: 'planned',
          customers_affected: null,
          customers_affected_masked: false,
          cause_category: 'planned_maintenance',
          cause_raw: cleanText(row.purpose),
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: startIso,
          etr: endIso,
          source_updated_at: null,
          ingested_at: ingestedAt,
          location: t.placed.point,
          polygon: null,
          metadata: {
            planned_start: startIso,
            planned_end: endIso,
            hedno_id: String(row.id),
            prefecture: pref.name,
            location_precision: t.placed.precision,
          },
        });
      }
    }
  }

  for (const pref of prefectures) {
    const rows = faults[String(pref.id)]?.rows ?? [];
    for (const row of rows) {
      if (!row || row.id === null || row.id === undefined) continue;
      const scheduled = truthy(row.is_scheduled ?? row.isScheduled);
      const startIso = hednoTime(row.start_date ?? row.startDate);
      const endIso = hednoTime(
        row.end_date_announced ?? row.endDateAnnounced ?? row.end_date ?? row.endDate
      );
      const ota = row.kallikratikosOTAList ?? [];
      if (scheduled) {
        if (plannedIds.has(String(row.id))) continue;
        const s = startIso ? Date.parse(startIso) : null;
        const e = endIso ? Date.parse(endIso) : s;
        const ids = ota.map((m) => (m.id === null || m.id === undefined ? '' : String(m.id))).filter(Boolean);
        const duplicate = plannedWindows.some(
          (w) =>
            s !== null &&
            e !== null &&
            w.start <= e &&
            s <= w.end &&
            ids.some((id) => w.municipalityIds.has(id))
        );
        if (duplicate) continue;
      }

      const names = ota.map((m) => cleanText(m.peri)).filter((n): n is string => Boolean(n));
      let placed: Placed | null = null;
      for (const m of ota) {
        placed = placeMunicipality(m.id, m.peri, pref.id);
        if (placed) break;
      }
      if (!placed) {
        for (const unit of row.kallikratikiDhmotikiEnothtaList ?? []) {
          placed = placeMunicipality(null, unit.peri, pref.id);
          if (placed) break;
        }
      }
      if (!placed) placed = prefecturePoint(pref.id);
      if (!placed) continue;

      const description =
        cleanText(row.description) ??
        cleanText((row.lektikoGenikonDiakoponList ?? []).map((x) => x.text ?? '').filter(Boolean).join(', '));
      const sourceId = `fault-${row.id}`;
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);
      outages.push({
        id: `gr-hedno:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: 'gr-hedno',
        utility_name: 'HEDNO / DEDDIE (Greece)',
        source_platform: 'hedno-myapi',
        country: 'GR',
        region: 'GR-ALL',
        municipality: names[0] ?? null,
        area: description,
        outage_type: scheduled ? 'planned' : 'unplanned',
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: scheduled ? 'planned_maintenance' : 'unknown',
        cause_raw: cleanText(row.cause) ?? description,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: startIso,
        etr: endIso,
        source_updated_at: null,
        ingested_at: ingestedAt,
        location: placed.point,
        polygon: null,
        metadata: {
          ...(scheduled ? { planned_start: startIso, planned_end: endIso } : {}),
          hedno_id: String(row.id),
          prefecture: pref.name,
          municipalities: names,
          location_precision: placed.precision,
        },
      });
    }
  }
  return outages;
}
