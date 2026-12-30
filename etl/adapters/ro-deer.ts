/**
 * DEER — Distribuție Energie Electrică România (Muntenia Nord, Transilvania Sud,
 * Transilvania Nord — 18 Romanian counties).
 *
 * Official DEER public outage JSON API (no authentication required):
 *   Active unplanned incidents:
 *     GET https://outages.distributie-energie.ro/api/incidents/{MN,TS,TN}/0
 *   Scheduled outages (today + 15-day window, deduplicated by branch+id):
 *     GET https://outages.distributie-energie.ro/api/scheduled/{MN,TS,TN}/0/azi
 *     GET https://outages.distributie-energie.ro/api/scheduled/{MN,TS,TN}/0/15
 *
 * The API does not publish coordinates or affected customer counts.
 * Coordinates are resolved from a precomputed GeoNames RO lookup
 * (etl/data/ro-deer-geo.json) covering all 18 DEER counties and ~14.4k
 * municipalities, communes, and villages (falling back to county centroid).
 * Times are Romania wall time (Europe/Bucharest, format DD/MM/YYYY HH:mm).
 * customers_affected is null because DEER reports no customer counts.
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
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const BASE_URL = 'https://outages.distributie-energie.ro/api';
const BRANCHES = ['MN', 'TS', 'TN'] as const;
type Branch = (typeof BRANCHES)[number];
const TIMEZONE = 'Europe/Bucharest';

interface GeoLookup {
  counties: Record<string, [number, number, string]>;
  places: Record<string, [number, number]>;
}

export interface DeerIncidentRow {
  id?: string | number | null;
  judet?: string | null;
  localitate?: string | null;
  sat?: string | null;
  adresa?: string | null;
  dataStart?: string | null;
  dataStop?: string | null;
}

export interface DeerScheduledRow {
  id?: string | number | null;
  nivel?: string | null;
  sucursala?: string | null;
  judet?: string | null;
  ansambluFunctional?: string | null;
  adreseLucrari?: string | null;
  dataProgramareStart?: string | null;
  dataProgramareStop?: string | null;
  durataProgramare?: string | null;
}

let cachedGeo: GeoLookup | null = null;
function getGeo(): GeoLookup {
  if (!cachedGeo) {
    const raw = readFileSync(new URL('../data/ro-deer-geo.json', import.meta.url), 'utf8');
    cachedGeo = JSON.parse(raw) as GeoLookup;
  }
  return cachedGeo;
}

function normKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeCounty(raw: string | null | undefined): string {
  let k = normKey(raw);
  k = k.replace(/^(sdee|sucursala|judetul|jud)\s+/, '').trim();
  if (k === 'bistrita' || k === 'bn') return 'bistrita nasaud';
  if (k === 'sm') return 'satu mare';
  return k;
}

/**
 * Parses DEER Romania timestamps ("DD/MM/YYYY HH:mm" or "DD/MM/YYYY HH:mm:ss")
 * in Europe/Bucharest wall time to ISO UTC.
 */
export function parseDeerDateTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, min, sec] = m;
  return localDateTimeToIsoUtc(yyyy + '-' + mm + '-' + dd + 'T' + hh + ':' + min + ':' + (sec ?? '00'), TIMEZONE);
}

function extractCandidatesFromAdresa(adresa: string | null | undefined): string[] {
  const out: string[] = [];
  if (!adresa) return out;
  const text = adresa.replace(/<br\s*\/?>/gi, '\n');
  for (const line of text.split('\n')) {
    const satMatch = line.match(/Sat:\s*([^,;\n]+)/i);
    if (satMatch) out.push(satMatch[1].trim());
    const locMatch = line.match(/Loc:\s*([^,;\n]+)/i);
    if (locMatch) out.push(locMatch[1].trim());
  }
  return out;
}

function extractCandidatesFromScheduled(text: string | null | undefined): string[] {
  const out: string[] = [];
  if (!text) return out;
  const cleaned = text.replace(/<br\s*\/?>/gi, ', ');
  const satMatch = cleaned.match(/\bsat\s+([^,;(]+)/i);
  if (satMatch) out.push(satMatch[1].trim());
  const parts = cleaned.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts.slice(0, 3)) {
    if (/^(strada|str\.|bd\.|bulevardul|calea|alee)/i.test(part)) continue;
    const paren = part.match(/^([^(]+)\(([^)]+)\)/);
    if (paren) {
      out.push(paren[1].trim());
      out.push(paren[2].trim());
    } else {
      out.push(part);
    }
  }
  return out;
}

function resolveLocation(
  countyRaw: string | null | undefined,
  candidates: Array<string | null | undefined>
): { point: GeoPoint; countyName: string; locality: string | null; precision: 'locality' | 'county_centroid' } | null {
  const geo = getGeo();
  const ck = normalizeCounty(countyRaw);
  const countyEntry = geo.counties[ck];
  if (!countyEntry) return null;

  for (const cand of candidates) {
    const cleaned = cleanText(cand);
    if (!cleaned) continue;
    const nk = normKey(cleaned.replace(/^(comuna|orasul|municipiul|satul|sat|loc\.?)\s+/i, ''));
    if (!nk) continue;
    const hit = geo.places[ck + '|' + nk];
    if (hit) {
      return {
        point: { lat: hit[0], lng: hit[1] },
        countyName: countyEntry[2],
        locality: cleaned,
        precision: 'locality',
      };
    }
  }

  return {
    point: { lat: countyEntry[0], lng: countyEntry[1] },
    countyName: countyEntry[2],
    locality: cleanText(candidates.find((c) => Boolean(cleanText(c)))) ?? null,
    precision: 'county_centroid',
  };
}

export function normalizeDeerIncidents(
  branch: Branch,
  rows: DeerIncidentRow[],
  ingestedAt: string
): NormalizedOutage[] {
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || row.id === null || row.id === undefined) continue;
    const sourceId = 'inc-' + branch + '-' + String(row.id).trim();
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    const candidates = [
      row.sat,
      row.localitate,
      ...extractCandidatesFromAdresa(row.adresa),
    ];
    const resolved = resolveLocation(row.judet, candidates);
    if (!resolved) continue;

    const startTime = parseDeerDateTime(row.dataStart);
    const etr = parseDeerDateTime(row.dataStop);
    const areaText = cleanText(row.adresa?.replace(/<br\s*\/?>/gi, '; '));

    outages.push({
      id: 'ro-deer:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'ro-deer',
      utility_name: 'DEER (Distribuție Energie Electrică România)',
      source_platform: 'deer-ro-json',
      country: 'RO',
      region: 'RO-ALL',
      municipality: resolved.locality ?? resolved.countyName,
      area: areaText ? areaText.slice(0, 240) : resolved.countyName,
      outage_type: 'unplanned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: 'Întrerupere neplanificată (unplanned outage)',
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: startTime,
      etr,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location: resolved.point,
      polygon: null,
      metadata: {
        branch,
        county: resolved.countyName,
        location_precision: resolved.precision,
      },
    });
  }
  return outages;
}

export function normalizeDeerScheduled(
  branch: Branch,
  rows: DeerScheduledRow[],
  ingestedAt: string,
  nowMs: number = Date.now()
): NormalizedOutage[] {
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || row.id === null || row.id === undefined) continue;
    const sourceId = 'sched-' + branch + '-' + String(row.id).trim();
    if (seen.has(sourceId)) continue;
    seen.add(sourceId);

    const startTime = parseDeerDateTime(row.dataProgramareStart);
    const endTime = parseDeerDateTime(row.dataProgramareStop);
    if (!startTime) continue;
    if (endTime) {
      const endMs = Date.parse(endTime);
      if (Number.isFinite(endMs) && endMs < nowMs) continue;
    }

    const candidates = [
      ...extractCandidatesFromScheduled(row.ansambluFunctional),
      ...extractCandidatesFromScheduled(row.adreseLucrari),
    ];
    const resolved = resolveLocation(row.judet || row.sucursala, candidates);
    if (!resolved) continue;

    const areaText = cleanText(
      [row.ansambluFunctional, row.adreseLucrari]
        .filter(Boolean)
        .join(' — ')
        .replace(/<br\s*\/?>/gi, '; ')
    );

    outages.push({
      id: 'ro-deer:' + sourceId,
      source_outage_id: sourceId,
      utility_id: 'ro-deer',
      utility_name: 'DEER (Distribuție Energie Electrică România)',
      source_platform: 'deer-ro-json',
      country: 'RO',
      region: 'RO-ALL',
      municipality: resolved.locality ?? resolved.countyName,
      area: areaText ? areaText.slice(0, 240) : resolved.countyName,
      outage_type: 'planned',
      customers_affected: null,
      customers_affected_masked: false,
      cause_category: 'planned_maintenance',
      cause_raw: 'Întrerupere programată (planned maintenance)',
      crew_status: 'unknown',
      crew_status_raw: cleanText(row.nivel),
      start_time: startTime,
      etr: endTime,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location: resolved.point,
      polygon: null,
      metadata: {
        branch,
        county: resolved.countyName,
        planned_start: startTime,
        planned_end: endTime,
        location_precision: resolved.precision,
      },
    });
  }
  return outages;
}

export class RoDeerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ro-deer',
    utility_name: 'DEER (Distribuție Energie Electrică România)',
    country: 'RO',
    region: 'RO-ALL',
    source_platform: 'deer-ro-json',
    bbox: [44.45, 21.3, 48.0, 28.3],
  };

  private lastGood = new Map<string, unknown[]>();

  private async fetchArray<T>(url: string): Promise<{ ok: boolean; rows: T[] }> {
    try {
      const data = await fetchJson<T[]>(url, {
        timeoutMs: 25_000,
        retries: 1,
        headers: { Accept: 'application/json' },
      });
      if (Array.isArray(data)) {
        this.lastGood.set(url, data);
        return { ok: true, rows: data };
      }
      return { ok: false, rows: (this.lastGood.get(url) as T[] | undefined) ?? [] };
    } catch {
      return { ok: false, rows: (this.lastGood.get(url) as T[] | undefined) ?? [] };
    }
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();

    const tasks = BRANCHES.flatMap((branch) => [
      { kind: 'inc' as const, branch, url: BASE_URL + '/incidents/' + branch + '/0' },
      { kind: 'azi' as const, branch, url: BASE_URL + '/scheduled/' + branch + '/0/azi' },
      { kind: 'd15' as const, branch, url: BASE_URL + '/scheduled/' + branch + '/0/15' },
    ]);

    const results = await Promise.all(
      tasks.map(async (t) => ({ ...t, ...(await this.fetchArray<unknown>(t.url)) }))
    );

    const okCount = results.filter((r) => r.ok).length;
    if (okCount === 0) {
      throw new Error('DEER Romania: all 9 branch outage endpoints failed');
    }

    const outages: NormalizedOutage[] = [];
    for (const branch of BRANCHES) {
      const inc = results.find((r) => r.branch === branch && r.kind === 'inc');
      const azi = results.find((r) => r.branch === branch && r.kind === 'azi');
      const d15 = results.find((r) => r.branch === branch && r.kind === 'd15');

      outages.push(
        ...normalizeDeerIncidents(branch, (inc?.rows ?? []) as DeerIncidentRow[], ingestedAt)
      );
      const combinedSched = [
        ...((azi?.rows ?? []) as DeerScheduledRow[]),
        ...((d15?.rows ?? []) as DeerScheduledRow[]),
      ];
      outages.push(...normalizeDeerScheduled(branch, combinedSched, ingestedAt, nowMs));
    }

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
    };
  }
}
