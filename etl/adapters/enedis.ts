/**
 * Enedis (France) outage adapter.
 *
 * Enedis publishes no bulk outage feed. The public "Panne et interruption" page
 * reads one commune at a time from an undocumented JSON endpoint:
 *
 *   GET https://www.enedis.fr/panne-interruption-ajax
 *       ?insee={INSEE}&type=municipality
 *       &adresse={name}&CPVille={name} {postcode}
 *       &name={name}&district=&city={name}
 *
 * `name` and `city` are required. HTTP 400 + errorServices means the commune
 * is not served by Enedis (a local régie: Strasbourg, Grenoble, Metz, ...).
 * A 200 body carries resultMegacache.listeCoupuresInfoReseau. Dates are
 * Europe/Paris wall time ("13/12/2026 11:02"). Points use the commune centroid,
 * or the Paris / Lyon / Marseille arrondissement centroid when codeInsee is one.
 *
 * Polling stays inside the 5-minute ETL cycle:
 *   - tier 1 (40 largest communes): every cycle
 *   - tier 2 (next 120): every 30 minutes, or every cycle while they have an outage
 *   - tier 0: arrondissement centroids only, not requested
 *   - HTTP 400 communes are remembered and never requested again
 *
 * State is written to .cache/fr-enedis-state.json (gitignored).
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
  OutageType,
} from '../types.ts';
import { fetchJson, mapWithConcurrency } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const ENDPOINT = 'https://www.enedis.fr/panne-interruption-ajax';
const USER_AGENT = 'PowerOutageMap.live/disasterdb-bot (+https://poweroutagemap.live)';
const QUIET_MS = 30 * 60 * 1000;
const REQUEST_GAP_MS = 120;
const CONCURRENCY = 4;

interface Commune {
  insee: string;
  name: string;
  postcode: string;
  population: number;
  lat: number;
  lng: number;
  /** 1 = every cycle, 2 = every QUIET_MS unless hot, 0 = coordinate lookup only */
  tier: 0 | 1 | 2;
}

interface EnedisAddress {
  localisation?: string | null;
  nbFoyersCoupes?: number | null;
}

interface EnedisOutageRaw {
  idCoupure?: string | null;
  etatCoupure?: string | null;
  coupureClose?: boolean | string | null;
  incidentCoupure?: string | null;
  dateCoupure?: string | null;
  dateRealimentation?: string | null;
  nbFoyersCoupes?: number | null;
  codeInsee?: string | null;
  etatElectrique?: number | null;
  listeAdresses?: EnedisAddress[] | null;
}

interface EnedisBody {
  errorServices?: string | boolean | null;
  errorMegacache?: string | boolean | null;
  noCoupure?: string | boolean | null;
  resultMegacache?: {
    listeCoupuresInfoReseau?: EnedisOutageRaw[] | null;
  } | null;
}

interface EnedisState {
  eld: Record<string, string>;
  quietUntil: Record<string, number>;
  hot: Record<string, number>;
}

const COMMUNES: Commune[] = JSON.parse(
  readFileSync(new URL('../data/fr-enedis-communes.json', import.meta.url), 'utf8')
) as Commune[];

const BY_INSEE = new Map<string, Commune>(COMMUNES.map((c) => [c.insee, c]));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isTruthyFlag(v: unknown): boolean {
  return v === true || v === 'true';
}

function emptyState(): EnedisState {
  return { eld: {}, quietUntil: {}, hot: {} };
}

function cacheFile(): string {
  return path.join(process.cwd(), '.cache', 'fr-enedis-state.json');
}

async function loadState(): Promise<EnedisState> {
  try {
    const parsed = JSON.parse(await readFile(cacheFile(), 'utf8')) as Partial<EnedisState>;
    return {
      eld: parsed.eld ?? {},
      quietUntil: parsed.quietUntil ?? {},
      hot: parsed.hot ?? {},
    };
  } catch {
    return emptyState();
  }
}

async function saveState(state: EnedisState): Promise<void> {
  const file = cacheFile();
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
    await writeFile(tmp, JSON.stringify(state), 'utf8');
    await rename(tmp, file);
  } catch (err) {
    console.warn(
      '[enedis] state cache write failed: ' + (err instanceof Error ? err.message : String(err))
    );
  }
}

function communeUrl(commune: Commune): string {
  const params = new URLSearchParams({
    insee: commune.insee,
    type: 'municipality',
    adresse: commune.name,
    CPVille: commune.postcode ? `${commune.name} ${commune.postcode}` : commune.name,
    name: commune.name,
    district: '',
    city: commune.name,
  });
  return `${ENDPOINT}?${params.toString()}`;
}

/** Enedis dates are Europe/Paris wall time, "DD/MM/YYYY HH:mm". */
function parseEnedisDate(raw: unknown): string | null {
  const text = cleanText(raw);
  if (!text) return null;
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (!match) return null;
  const [, dd, mo, yyyy, hh = '0', mi = '0'] = match;
  const local = `${yyyy}-${mo.padStart(2, '0')}-${dd.padStart(2, '0')} ${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:00`;
  return localDateTimeToIsoUtc(local, 'Europe/Paris');
}

function isClosed(raw: EnedisOutageRaw): boolean {
  if (isTruthyFlag(raw.coupureClose)) return true;
  const blob = `${raw.incidentCoupure ?? ''} ${raw.etatCoupure ?? ''}`;
  return /cl[oô]tur|r[ée]tabli|termin/i.test(blob);
}

function streetList(raw: EnedisOutageRaw): string[] {
  const rows = Array.isArray(raw.listeAdresses) ? raw.listeAdresses : [];
  const names: string[] = [];
  for (const row of rows) {
    const loc = cleanText(row?.localisation);
    if (loc && !names.includes(loc)) names.push(loc);
  }
  return names;
}

function households(raw: EnedisOutageRaw): number | null {
  const top = finiteNumber(raw.nbFoyersCoupes);
  if (top !== null && top > 0) return Math.round(top);
  let sum = 0;
  let any = false;
  for (const row of raw.listeAdresses ?? []) {
    const n = finiteNumber(row?.nbFoyersCoupes);
    if (n !== null && n > 0) {
      sum += n;
      any = true;
    }
  }
  return any ? Math.round(sum) : null;
}

function pointFor(insee: string | null, fallback: Commune): GeoPoint {
  const hit = insee ? BY_INSEE.get(insee) : undefined;
  const src = hit ?? fallback;
  return { lat: Number(src.lat.toFixed(6)), lng: Number(src.lng.toFixed(6)) };
}

function isDue(commune: Commune, state: EnedisState, now: number): boolean {
  if (commune.tier === 0) return false;
  if (state.eld[commune.insee]) return false;
  if (commune.tier === 1) return true;
  if (state.hot[commune.insee]) return true;
  const until = state.quietUntil[commune.insee];
  return until === undefined || now >= until;
}

export class EnedisAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'fr-enedis',
    utility_name: 'Enedis',
    country: 'FR',
    region: 'FR-ALL',
    source_platform: 'enedis-ajax',
    bbox: [41.3, -5.2, 51.1, 9.6],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const now = Date.now();
    const state = await loadState();
    const due = COMMUNES.filter((c) => isDue(c, state, now));

    let okCount = 0;
    let failCount = 0;
    let eldCount = 0;
    const dedup = new Map<string, NormalizedOutage>();

    await mapWithConcurrency(due, CONCURRENCY, async (commune) => {
      await sleep(REQUEST_GAP_MS);
      let body: EnedisBody | null;
      try {
        body = await fetchJson<EnedisBody>(communeUrl(commune), {
          timeoutMs: 12_000,
          retries: 1,
          headers: {
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/\bHTTP 400\b/.test(msg)) {
          state.eld[commune.insee] = ingestedAt;
          delete state.hot[commune.insee];
          delete state.quietUntil[commune.insee];
          eldCount += 1;
          return;
        }
        failCount += 1;
        console.warn(`[enedis] ${commune.insee} ${commune.name}: ${msg}`);
        return;
      }

      if (!body || typeof body !== 'object') {
        failCount += 1;
        console.warn(`[enedis] ${commune.insee} ${commune.name}: empty body`);
        return;
      }
      if (isTruthyFlag(body.errorServices)) {
        state.eld[commune.insee] = ingestedAt;
        delete state.hot[commune.insee];
        delete state.quietUntil[commune.insee];
        eldCount += 1;
        return;
      }
      if (isTruthyFlag(body.errorMegacache)) {
        failCount += 1;
        console.warn(`[enedis] ${commune.insee} ${commune.name}: outage service down`);
        return;
      }

      const rawList = body.resultMegacache?.listeCoupuresInfoReseau;
      const rows = Array.isArray(rawList) ? rawList : [];
      let kept = 0;
      for (const raw of rows) {
        if (isClosed(raw)) continue;
        const feature = this.toOutage(raw, commune, ingestedAt);
        if (!feature) continue;
        dedup.set(feature.id, feature);
        kept += 1;
      }

      okCount += 1;
      if (kept > 0) {
        state.hot[commune.insee] = now;
        delete state.quietUntil[commune.insee];
      } else {
        delete state.hot[commune.insee];
        state.quietUntil[commune.insee] = now + QUIET_MS;
      }
    });

    await saveState(state);

    if (okCount === 0 && failCount > 0) {
      throw new Error(
        `Enedis: ${failCount}/${due.length} commune requests failed and none succeeded`
      );
    }

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
    console.log(
      `[enedis] polled=${due.length} ok=${okCount} eld=${Object.keys(state.eld).length} new_eld=${eldCount} fail=${failCount} outages=${outages.length}`
    );

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: extractedCust,
      outages_reported: outages.length,
      outages,
    };
  }

  private toOutage(
    raw: EnedisOutageRaw,
    commune: Commune,
    ingestedAt: string
  ): NormalizedOutage | null {
    const label = cleanText(raw.incidentCoupure);
    const streets = streetList(raw);
    const area = streets.length
      ? streets.join('; ').slice(0, 400)
      : null;
    const codeInsee = cleanText(raw.codeInsee) ?? commune.insee;
    const sourceId =
      cleanText(raw.idCoupure) ??
      stableHash(`${commune.insee}|${label ?? ''}|${raw.dateCoupure ?? ''}|${area ?? ''}`);
    const outageType: OutageType = /travaux|planifi|programm/i.test(label ?? '')
      ? 'planned'
      : 'unplanned';
    const network = /HTA/i.test(label ?? '') ? 'HTA' : /BT/i.test(label ?? '') ? 'BT' : null;
    const place = BY_INSEE.get(codeInsee);

    return {
      id: this.meta.utility_id + ':' + sourceId,
      source_outage_id: sourceId,
      utility_id: this.meta.utility_id,
      utility_name: this.meta.utility_name,
      source_platform: this.meta.source_platform,
      country: this.meta.country,
      region: this.meta.region,
      municipality: place?.name ?? commune.name,
      area,
      outage_type: outageType,
      customers_affected: households(raw),
      customers_affected_masked: false,
      cause_category: normalizeCause(label, outageType),
      cause_raw: label,
      crew_status: normalizeCrewStatus(null),
      crew_status_raw: cleanText(raw.etatCoupure),
      start_time: parseEnedisDate(raw.dateCoupure),
      etr: parseEnedisDate(raw.dateRealimentation),
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location: pointFor(codeInsee, commune),
      polygon: null,
      metadata: {
        insee: codeInsee,
        queried_insee: commune.insee,
        network,
        state: cleanText(raw.etatCoupure),
        streets,
        households_raw: raw.nbFoyersCoupes ?? null,
        etat_electrique: raw.etatElectrique ?? null,
      },
    };
  }
}
