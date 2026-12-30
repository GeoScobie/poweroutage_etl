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
 *   - every fetch is bounded to about 17 s (pipeline hard cap is 30 s), with 3 concurrent requests
 *   - prefecture list: cached 24 h
 *   - planned outages: up to 4 prefectures per cycle (8 while the first fill is incomplete),
 *     oldest first, refreshed once two hours or older
 *   - faults: up to 30 prefectures per cycle, oldest first, with prefectures that already
 *     have faults first
 *   - a failed or unvisited prefecture keeps that prefecture's last good data
 *   - if no outage request in a cycle succeeds, the fetch fails
 *   - state is saved in .cache/gr-hedno-state.json and survives restarts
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
const FAULT_TTL_MS = 4 * 60 * 1000;
const FETCH_BUDGET_MS = 17_000;
const REQUEST_TIMEOUT_MS = 7_000;
const CONCURRENCY = 3;
const PLANNED_BATCH = 4;
const PLANNED_COLD_BATCH = 8;
const FAULT_BATCH = 30;
const HOT_FAULT_BATCH = 10;
const REQUEST_GAP_MS = 120;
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
  faults: Record<string, PrefState<HednoFault>>;
  /** Last attempt per "planned:<id>" / "faults:<id>", so failing prefectures rotate too. */
  attempts: Record<string, number>;
}

function defaultStateFile(): string {
  return path.join(process.cwd(), '.cache', 'gr-hedno-state.json');
}

function emptyState(): HednoState {
  return {
    prefectures: [],
    prefecturesFetchedAt: 0,
    planned: {},
    faults: {},
    attempts: {},
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Job {
  kind: 'planned' | 'faults';
  pref: HednoPrefecture;
}

export interface GrHednoOptions {
  stateFile?: string;
  budgetMs?: number;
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
  private inFlight: Promise<AdapterExtractResult> | null = null;
  private readonly file: string;
  private readonly budgetMs: number;

  constructor(options: GrHednoOptions = {}) {
    this.file = options.stateFile ?? defaultStateFile();
    this.budgetMs = options.budgetMs ?? FETCH_BUDGET_MS;
  }

  private async loadState(): Promise<HednoState> {
    if (this.state) return this.state;
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as Partial<HednoState>;
      const base = emptyState();
      this.state = {
        prefectures: Array.isArray(parsed.prefectures) ? parsed.prefectures : base.prefectures,
        prefecturesFetchedAt: parsed.prefecturesFetchedAt ?? 0,
        planned: parsed.planned && typeof parsed.planned === 'object' ? parsed.planned : {},
        faults: parsed.faults && typeof parsed.faults === 'object' ? parsed.faults : {},
        attempts: parsed.attempts && typeof parsed.attempts === 'object' ? parsed.attempts : {},
      };
    } catch {
      this.state = emptyState();
    }
    return this.state;
  }

  private async saveState(state: HednoState): Promise<void> {
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp.' + process.pid;
      await writeFile(tmp, JSON.stringify(state));
      await rename(tmp, this.file);
    } catch (err) {
      console.warn('[gr-hedno] state cache write failed: ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  fetch(): Promise<AdapterExtractResult> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.fetchBounded().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async fetchBounded(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const started = Date.now();
    const deadline = started + this.budgetMs;
    const state = await this.loadState();

    let closed = false;
    let blocked = false;
    let requests = 0;
    let successes = 0;
    let failures = 0;
    let consecutiveFailures = 0;
    const errors: string[] = [];

    const getJson = async <T,>(url: string): Promise<T> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('HEDNO fetch time budget exhausted');
      const timeoutMs = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, remaining));
      requests += 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const data = await Promise.race([
          fetchJson<T>(url, {
            timeoutMs,
            retries: 0,
            headers: { Accept: 'application/json' },
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('HEDNO request timed out')),
              timeoutMs
            );
          }),
        ]);
        if (data === null || data === undefined) throw new Error('empty response');
        return data;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const recordFailure = (err: unknown): void => {
      failures += 1;
      consecutiveFailures += 1;
      const msg = err instanceof Error ? err.message : String(err);
      if (errors.length < 3) errors.push(msg);
      if (/\bHTTP (401|403|429)\b/.test(msg)) blocked = true;
      // Back off until the next cycle when the API is down or consistently failing.
      if (consecutiveFailures >= 6) blocked = true;
    };

    if (state.prefectures.length === 0 || started - state.prefecturesFetchedAt > PREFECTURES_TTL_MS) {
      try {
        const list = await getJson<HednoPrefecture[]>(API + '/planned-outages/prefectures');
        if (!Array.isArray(list) || list.length === 0) throw new Error('HEDNO prefecture list is empty or invalid');
        state.prefectures = list;
        state.prefecturesFetchedAt = Date.now();
        consecutiveFailures = 0;
      } catch (err) {
        recordFailure(err);
      }
    }
    const prefectures = state.prefectures;
    if (prefectures.length === 0) {
      await this.saveState(state);
      throw new Error('HEDNO prefecture list unavailable' + (errors.length ? ': ' + errors.join('; ') : ''));
    }

    const now = Date.now();
    const order = (kind: Job['kind'], pref: HednoPrefecture): number => {
      const key = String(pref.id);
      return Math.max(state[kind][key]?.fetchedAt ?? 0, state.attempts[kind + ':' + key] ?? 0);
    };
    const due = (kind: Job['kind'], list: HednoPrefecture[], ttl: number, max: number): Job[] =>
      list
        .filter((pref) => {
          const cached = state[kind][String(pref.id)];
          return !cached || now - cached.fetchedAt >= ttl;
        })
        .map((pref, index) => ({ pref, index }))
        .sort((a, b) => order(kind, a.pref) - order(kind, b.pref) || a.index - b.index)
        .slice(0, max)
        .map(({ pref }) => ({ kind, pref }));

    const plannedCold = prefectures.some((p) => !state.planned[String(p.id)]);
    const plannedQueue = due(
      'planned',
      prefectures,
      PLANNED_TTL_MS,
      plannedCold ? PLANNED_COLD_BATCH : PLANNED_BATCH
    );
    const faultPrefs = prefectures.filter((p) => p.faultsPrefectureId);
    // Prefectures that already had faults are refreshed first (up to a cap); others rotate oldest first.
    const hotFaults = faultPrefs.filter((p) => (state.faults[String(p.id)]?.rows.length ?? 0) > 0);
    const hotQueue = due('faults', hotFaults, FAULT_TTL_MS, HOT_FAULT_BATCH);
    const hotQueued = new Set(hotQueue.map((j) => j.pref.id));
    const rotatingFaults = due(
      'faults',
      faultPrefs.filter((p) => !hotQueued.has(p.id)),
      FAULT_TTL_MS,
      FAULT_BATCH - hotQueue.length
    );
    const faultQueue = [...hotQueue, ...rotatingFaults];

    // Interleave so both feeds progress even if the time budget ends the cycle early.
    const sequence: Job[] = [];
    let fi = 0;
    let pi = 0;
    const faultsPerPlanned = plannedCold ? 2 : 4;
    while (fi < faultQueue.length || pi < plannedQueue.length) {
      if (pi < plannedQueue.length && pi === 0) {
        sequence.push(plannedQueue[pi++]);
      }
      for (let k = 0; k < faultsPerPlanned && fi < faultQueue.length; k++) sequence.push(faultQueue[fi++]);
      if (pi < plannedQueue.length) sequence.push(plannedQueue[pi++]);
    }

    let next = 0;
    // Leave time for requests already started to finish before the hard deadline.
    // Fault requests are faster than planned ones, so they can start a little later.
    const cutoffFor = (job: Job): number =>
      deadline - Math.min(job.kind === 'faults' ? 2_500 : 4_500, this.budgetMs / 3);

    let attemptedData = 0;
    const worker = async (): Promise<void> => {
      while (!closed && !blocked && next < sequence.length) {
        // Skip jobs that no longer have enough time, but keep looking for faster ones.
        while (next < sequence.length && Date.now() >= cutoffFor(sequence[next])) next++;
        if (next >= sequence.length) break;
        const job = sequence[next++];
        attemptedData += 1;
        const key = String(job.pref.id);
        state.attempts[job.kind + ':' + key] = Date.now();
        try {
          if (job.kind === 'planned') {
            const rows = await getJson<HednoPlanned[]>(
              API + '/planned-outages?prefectureId=' + encodeURIComponent(key)
            );
            if (!Array.isArray(rows)) throw new Error('HEDNO planned response is not an array');
            if (closed) return;
            state.planned[key] = { rows, fetchedAt: Date.now() };
          } else {
            const body = await getJson<unknown>(
              API +
                '/power-failures/prefecture-outages?prefectureId=' +
                encodeURIComponent(String(job.pref.faultsPrefectureId))
            );
            const obj = body as Record<string, unknown> | null;
            const valid =
              Array.isArray(body) ||
              (obj !== null &&
                typeof obj === 'object' &&
                (Array.isArray(obj.powerFailureOutagePerPrefectureResponse) ||
                  Array.isArray(obj.powerFailureOutagePerPrefectureAndMunicipalityResponse)));
            if (!valid) throw new Error('HEDNO fault response has an unexpected shape');
            if (closed) return;
            state.faults[key] = { rows: faultRows(body), fetchedAt: Date.now() };
          }
          successes += 1;
          consecutiveFailures = 0;
        } catch (err) {
          if (closed) return;
          recordFailure(err);
        }
        if (next < sequence.length && !blocked) {
          await sleep(REQUEST_GAP_MS);
        }
      }
    };

    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, sequence.length) }, () => worker())
        ),
        new Promise<void>((resolve) => {
          hardTimer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        }),
      ]);
    } finally {
      if (hardTimer) clearTimeout(hardTimer);
      closed = true;
    }

    await this.saveState(state);

    if (attemptedData > 0 && successes === 0) {
      throw new Error(
        'HEDNO: none of ' + attemptedData + ' outage requests succeeded' +
          (errors.length ? ' (' + errors.join('; ') + ')' : '')
      );
    }
    if (blocked && successes === 0) {
      throw new Error('HEDNO: API unavailable (' + errors.join('; ') + ')');
    }

    const plannedLoaded = prefectures.filter((p) => state.planned[String(p.id)]).length;
    const faultsLoaded = faultPrefs.filter((p) => state.faults[String(p.id)]).length;
    if (plannedLoaded === 0 && faultsLoaded === 0) {
      throw new Error('HEDNO returned no usable data');
    }
    if (plannedLoaded < prefectures.length || faultsLoaded < faultPrefs.length) {
      console.log(
        '[gr-hedno] filling cache: planned ' + plannedLoaded + '/' + prefectures.length +
          ', faults ' + faultsLoaded + '/' + faultPrefs.length
      );
    }
    if (failures > 0) {
      console.warn('[gr-hedno] ' + failures + ' of ' + requests + ' requests failed; kept last good data');
    }

    const outages = buildHednoOutages(prefectures, state.planned, state.faults, ingestedAt);
    const unloaded = {
      planned: prefectures.filter((p) => !state.planned[String(p.id)]).map((p) => p.name),
      faults: faultPrefs.filter((p) => !state.faults[String(p.id)]).map((p) => p.name),
    };
    return {
      outages,
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      ...(unloaded.planned.length > 0 || unloaded.faults.length > 0 ? { hedno_unloaded: unloaded } : {}),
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
