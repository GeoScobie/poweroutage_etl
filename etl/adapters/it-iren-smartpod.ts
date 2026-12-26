/**
 * Reusable Gruppo Iren SmartPOD outage adapter (Italy)
 *
 * Powers the public "Guasti e interruzioni" map on the Gruppo Iren SmartPOD portal
 * (https://smartpod.ireti.it/guasti), shared by Ireti S.p.A. (Torino, Parma) and
 * ASM Vercelli S.p.A. (Vercelli).
 *
 * Official public JSON (no auth):
 *   POST https://smartpod.ireti.it/users/guasti/getGuastiInterruzioni
 *   Content-Type: application/json
 *   Body: {"distributore":"IRETI S.p.A."}   or   {"distributore":"ASM VERCELLI"}
 *
 *   The distributore strings come from the portal's SOC_APPARTENZA_DISTRIBUTORE_MAP
 *   ({IRETI: "IRETI S.p.A.", ASM_VERCELLI: "ASM VERCELLI"}). Plain "IRETI" returns an
 *   empty entityModel, so the exact "IRETI S.p.A." spelling is required.
 *
 * Response:
 *   { "responseMessage": "...", "reponseCode": 117,
 *     "entityModel": [ { id, distributore, tipoInterruzione, regione, localita,
 *                        dataInizioInterruzione, previsioneRipristino, numeroClientiImpattati,
 *                        latitudine, longitudine, indirizzoVerificato, dataAggiornamento } ] }
 *
 * Field notes (verified against the portal bundle main-es2015.*.js):
 *   - tipoInterruzione: "guasto" = fault (unplanned); "programmato" = planned work
 *     (the map splits markers with === "guasto" / === "programmato").
 *   - dataInizioInterruzione looks like "2026-12-28T09:00:00Z", but the portal renders it
 *     with moment.utc(...), i.e. the "Z" is only a wall-clock marker and the digits are
 *     Europe/Rome local time. Values carrying a real offset (+0100) are honoured as-is.
 *   - previsioneRipristino is a naive local string "DD/MM/YYYY HH:mm" (Europe/Rome), shown verbatim.
 *   - dataAggiornamento carries an explicit offset, e.g. "2026-12-26T06:15:00.000+0100".
 *   - latitudine / longitudine are WGS84 decimal strings.
 *   - regione (Italian region name) -> ISO 3166-2 region code on each outage, so regional
 *     rollups work; localita (comune) -> municipality.
 *
 * Always poll the official DSO source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  stableHash,
} from '../utils/normalize.ts';

export interface IrenSmartPodAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  /** Adapter (utility) region; each outage gets its own region from the feed's "regione" when recognised */
  region: string;
  /** Exact SmartPOD distributore value: "IRETI S.p.A." or "ASM VERCELLI" */
  distributore: string;
  /** Endpoint override (default SmartPOD getGuastiInterruzioni) */
  url?: string;
  /** IANA timezone for wall-clock timestamps (default Europe/Rome) */
  timezone?: string;
  /** Validation bounding box [minLat, minLng, maxLat, maxLng] (default mainland + islands Italy) */
  bbox?: [number, number, number, number];
  /** Service-territory bbox published in adapter metadata (defaults to bbox) */
  territoryBbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface IrenRow {
  id?: number | string | null;
  distributore?: string | null;
  tipoInterruzione?: string | null;
  regione?: string | null;
  localita?: string | null;
  dataInizioInterruzione?: string | null;
  previsioneRipristino?: string | null;
  numeroClientiImpattati?: number | string | null;
  latitudine?: number | string | null;
  longitudine?: number | string | null;
  indirizzoVerificato?: string | null;
  dataAggiornamento?: string | null;
}

interface IrenResponse {
  responseMessage?: string | null;
  reponseCode?: number | null;
  entityModel?: IrenRow[] | null;
}

export const IREN_SMARTPOD_URL =
  'https://smartpod.ireti.it/users/guasti/getGuastiInterruzioni';

/** Italy including Sicily, Sardinia and the minor islands. */
export const ITALY_BBOX: [number, number, number, number] = [35.4, 6.6, 47.1, 18.6];

/** Italian region name (as published by SmartPOD / ISTAT) -> ISO 3166-2:IT code. */
export const ITALY_REGION_CODES: Record<string, string> = {
  piemonte: 'IT-21',
  "valle d'aosta": 'IT-23',
  "valle daosta": 'IT-23',
  lombardia: 'IT-25',
  'trentino-alto adige': 'IT-32',
  'trentino alto adige': 'IT-32',
  'trentino-alto adige/sudtirol': 'IT-32',
  veneto: 'IT-34',
  'friuli-venezia giulia': 'IT-36',
  'friuli venezia giulia': 'IT-36',
  liguria: 'IT-42',
  'emilia-romagna': 'IT-45',
  'emilia romagna': 'IT-45',
  toscana: 'IT-52',
  umbria: 'IT-55',
  marche: 'IT-57',
  lazio: 'IT-62',
  abruzzo: 'IT-65',
  molise: 'IT-67',
  campania: 'IT-72',
  puglia: 'IT-75',
  basilicata: 'IT-77',
  calabria: 'IT-78',
  sicilia: 'IT-82',
  sardegna: 'IT-88',
};

function regionKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2019\u02bc`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function italianRegionCode(regione: unknown): string | null {
  const s = cleanText(regione);
  if (!s) return null;
  return ITALY_REGION_CODES[regionKey(s)] ?? null;
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/**
 * SmartPOD start timestamps: "YYYY-MM-DDTHH:mm:ss(.sss)Z" carries Rome wall-clock digits
 * (portal renders with moment.utc). A non-Z explicit offset is treated as a real offset.
 * Also accepts naive "YYYY-MM-DD HH:mm[:ss]".
 */
export function parseIrenStart(value: unknown, timeZone: string): string | null {
  const s = cleanText(value);
  if (!s) return null;
  const zulu = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?Z$/i);
  if (zulu) return localDateTimeToIsoUtc(`${zulu[1]} ${zulu[2]}`, timeZone);
  const offset = s.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?[+-]\d{2}:?\d{2}$/);
  if (offset) {
    const d = new Date(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const naive = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/);
  if (naive) return localDateTimeToIsoUtc(`${naive[1]} ${naive[2]}`, timeZone);
  return null;
}

/** "DD/MM/YYYY HH:mm[:ss]" (naive Europe/Rome), or ISO forms handled like the start time. */
export function parseIrenRestoration(value: unknown, timeZone: string): string | null {
  const s = cleanText(value);
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[, ]+(\d{1,2})[:.](\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = m;
    const iso = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')} ${hh.padStart(2, '0')}:${mi}:${ss}`;
    return localDateTimeToIsoUtc(iso, timeZone);
  }
  return parseIrenStart(s, timeZone);
}

/** dataAggiornamento: ISO with explicit offset ("...+0100"); falls back to start-time rules. */
export function parseIrenUpdated(value: unknown, timeZone: string): string | null {
  const s = cleanText(value);
  if (!s) return null;
  if (/[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return parseIrenStart(s, timeZone);
}

export function irenOutageType(tipo: unknown): OutageType {
  const s = cleanText(tipo)?.toLowerCase() ?? '';
  if (!s) return 'unknown';
  if (s.includes('guasto')) return 'unplanned';
  if (s.includes('programm')) return 'planned';
  return 'unknown';
}

function inBbox(lat: number, lng: number, bbox: [number, number, number, number]): boolean {
  const [minLat, minLng, maxLat, maxLng] = bbox;
  return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
}

export function parseIrenSmartPod(
  payload: unknown,
  cfg: IrenSmartPodAdapterConfig,
  ingestedAt: string
): { outages: NormalizedOutage[]; sourceUpdatedAt: string | null; droppedOutOfBounds: number; duplicates: number } {
  const tz = cfg.timezone ?? 'Europe/Rome';
  const bbox = cfg.bbox ?? ITALY_BBOX;
  const body = (payload ?? {}) as IrenResponse;
  if (payload === null || typeof payload !== 'object') {
    throw new Error(`Iren SmartPOD returned a non-object body for ${cfg.utility_id}`);
  }
  if (body.entityModel !== undefined && body.entityModel !== null && !Array.isArray(body.entityModel)) {
    throw new Error(`Iren SmartPOD entityModel is not an array for ${cfg.utility_id}`);
  }
  const rows = Array.isArray(body.entityModel) ? body.entityModel : [];

  const seen = new Set<string>();
  const outages: NormalizedOutage[] = [];
  let droppedOutOfBounds = 0;
  let duplicates = 0;
  let latestUpdated: string | null = null;

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;

    const lat = toNumber(row.latitudine);
    const lng = toNumber(row.longitudine);
    let location: GeoPoint | null = null;
    if (lat !== null && lng !== null && !(lat === 0 && lng === 0)) {
      if (inBbox(lat, lng, bbox)) location = { lat, lng };
      else {
        droppedOutOfBounds += 1;
        continue;
      }
    }

    const start = parseIrenStart(row.dataInizioInterruzione, tz);
    const sourceId =
      row.id !== null && row.id !== undefined && String(row.id).trim() !== ''
        ? String(row.id).trim()
        : stableHash(`${row.localita ?? ''}|${lat ?? ''}|${lng ?? ''}|${row.dataInizioInterruzione ?? ''}`);
    if (seen.has(sourceId)) {
      duplicates += 1;
      continue;
    }
    seen.add(sourceId);

    const updated = parseIrenUpdated(row.dataAggiornamento, tz);
    if (updated && (!latestUpdated || updated > latestUpdated)) latestUpdated = updated;

    const outageType = irenOutageType(row.tipoInterruzione);
    const tipoRaw = cleanText(row.tipoInterruzione);
    const regione = cleanText(row.regione);
    const localita = cleanText(row.localita);
    const customers = toNumber(row.numeroClientiImpattati);

    outages.push({
      id: `${cfg.utility_id}:${sourceId}`,
      source_outage_id: sourceId,
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      source_platform: 'iren-smartpod',
      country: cfg.country,
      region: italianRegionCode(regione) ?? cfg.region,
      municipality: localita,
      area: cleanText(row.indirizzoVerificato) ?? localita,
      outage_type: outageType,
      customers_affected: customers !== null && customers >= 0 ? Math.round(customers) : null,
      customers_affected_masked: false,
      cause_category: normalizeCause(tipoRaw, outageType),
      cause_raw: tipoRaw,
      crew_status: 'unknown',
      crew_status_raw: null,
      start_time: start,
      etr: parseIrenRestoration(row.previsioneRipristino, tz),
      source_updated_at: updated,
      ingested_at: ingestedAt,
      location,
      polygon: null,
      metadata: {
        distributore: cleanText(row.distributore),
        regione,
        tipo_interruzione: tipoRaw,
      },
    });
  }

  return { outages, sourceUpdatedAt: latestUpdated, droppedOutOfBounds, duplicates };
}

export class IrenSmartPodAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: IrenSmartPodAdapterConfig;
  private readonly url: string;

  constructor(cfg: IrenSmartPodAdapterConfig) {
    this.cfg = cfg;
    this.url = cfg.url ?? IREN_SMARTPOD_URL;
    const territory = cfg.territoryBbox ?? cfg.bbox;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'iren-smartpod',
      ...(territory ? { bbox: territory } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const payload = await fetchJson<IrenResponse>(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ distributore: this.cfg.distributore }),
      timeoutMs: this.cfg.timeoutMs ?? 20000,
    });
    if (payload === null) {
      throw new Error(`Iren SmartPOD returned no body for ${this.cfg.utility_id}`);
    }
    const { outages, sourceUpdatedAt } = parseIrenSmartPod(payload, this.cfg, ingestedAt);
    const total = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: total,
      outages_reported: outages.length,
      outages,
    };
  }
}
