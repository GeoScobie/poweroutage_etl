/**
 * Shared Brazil Power Outage ETL Helpers
 *
 * Provides:
 * - Resilient HTTP transport with automatic libcurl + br WireGuard netns fallback
 *   (BRAZIL_EGRESS_PROXY_URL -> WARP_PROXY_URL, preserving deploy/PROXY_EGRESS.md)
 * - Disk-cached IBGE API v3 municipality polygon & centroid lookup by 7-digit IBGE code
 *   or diacritic-stripped Portuguese municipality name
 * - America/Sao_Paulo (BRT, UTC-3) timestamp parsing across ANEEL REN 1.137 portals
 * - Unified Portuguese cause & crew-status normalization
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CrewStatusCategory,
  GeoPoint,
  GeoPolygon,
  NormalizedCauseCategory,
  OutageType,
} from '../types.ts';
import { polygonCentroid } from './geo.ts';
import {
  fetchText,
  fetchViaCurl,
  getWarpProxyUrl,
  validateProxyUrl,
  type FetchOptions,
} from './http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  toIsoUtc,
} from './normalize.ts';

export const BRAZIL_TZ = 'America/Sao_Paulo';
const IBGE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const BR_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

/**
 * Resolves Brazil proxy: prefers dedicated BRAZIL_EGRESS_PROXY_URL if configured,
 * otherwise falls back to WARP_PROXY_URL (socks5h://10.200.1.2:1080 in br netns).
 */
export function getBrazilProxyUrl(): string | null {
  const dedicated = process.env.BRAZIL_EGRESS_PROXY_URL?.trim();
  if (dedicated) return validateProxyUrl(dedicated);
  return getWarpProxyUrl();
}

export async function fetchBrText(
  url: string,
  options: FetchOptions & { origin?: string; preferProxy?: boolean } = {}
): Promise<string | null> {
  const { origin, preferProxy = false, headers = {}, ...rest } = options;
  const mergedHeaders: Record<string, string> = {
    ...BR_HEADERS,
    ...(origin ? { Origin: origin, Referer: `${origin.replace(/\/+$/, '')}/` } : {}),
    ...headers,
  };

  const brProxy = getBrazilProxyUrl();
  if (preferProxy && brProxy) {
    return fetchViaCurl(url, { ...rest, headers: mergedHeaders, proxyUrl: brProxy });
  }

  try {
    return await fetchText(url, { ...rest, headers: mergedHeaders });
  } catch (primaryErr) {
    try {
      return await fetchViaCurl(url, {
        ...rest,
        headers: mergedHeaders,
        retries: 1,
        proxyUrl: brProxy,
      });
    } catch {
      throw primaryErr;
    }
  }
}

export async function fetchBrJson<T = unknown>(
  url: string,
  options: FetchOptions & { origin?: string; preferProxy?: boolean } = {}
): Promise<T | null> {
  const text = await fetchBrText(url, {
    ...options,
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(options.headers ?? {}),
    },
  });
  if (text === null) return null;
  return JSON.parse(text) as T;
}

export function stripBrazilDiacritics(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

export function titleCasePt(raw: string): string {
  const lowerWords = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, idx) =>
      idx > 0 && lowerWords.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ');
}

/**
 * Parses Brazilian integers formatted with dot thousands separators ("165.710" -> 165710).
 */
export function parseBrazilInt(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\./g, '').replace(/,/g, '').trim();
  if (!/^\d+$/.test(digits)) return null;
  return Number(digits);
}

/**
 * Parses Brazilian timestamps (BRT UTC-3 by default):
 * - "25/12/2026 11:20:18" / "23/12/2026 às 21:46"
 * - "2026-12-25 11:20:00"
 * - ISO-8601 with explicit offset ("2026-12-22T12:20:00-03:00")
 */
export function parseBrazilDateTime(
  raw: unknown,
  timeZone = BRAZIL_TZ
): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return toIsoUtc(raw);
  if (typeof raw !== 'string') return null;

  const s = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s+às\s+/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^(--|-|sem previs[aã]o|n\/a)$/i.test(s)) return null;

  if (/^\d{4}-\d{2}-\d{2}T.*([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    return toIsoUtc(s);
  }

  // DD/MM/YYYY [HH:mm[:ss]]
  const dmy = s.match(
    /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (dmy) {
    const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = dmy;
    const isoLocal = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')} ${hh.padStart(2, '0')}:${mi}:${ss}`;
    return localDateTimeToIsoUtc(isoLocal, timeZone);
  }

  // YYYY-MM-DD HH:mm[:ss] (local without offset)
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (ymd) {
    const [, yyyy, mm, dd, hh, mi, ss = '00'] = ymd;
    return localDateTimeToIsoUtc(`${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`, timeZone);
  }

  return toIsoUtc(s);
}

export function normalizeBrazilCause(
  raw: string | null | undefined,
  outageType: OutageType = 'unplanned'
): NormalizedCauseCategory {
  if (outageType === 'planned') return 'planned_maintenance';
  const cleaned = cleanText(raw);
  if (!cleaned) return 'unknown';
  const norm = stripBrazilDiacritics(cleaned);

  if (/PROGRAMAD|MELHORIA|MANUTENCAO|OBRA/.test(norm) && !/NAO PROGRAMAD/.test(norm)) {
    return 'planned_maintenance';
  }
  if (/NAO PROGRAMAD/.test(norm)) return 'under_investigation';
  if (/ARVORE|VEGETA|GALHO|PODA|BAMBU/.test(norm)) return 'vegetation';
  if (/TEMPORAL|VENTO|RAIO|CHUVA|DESCARGA|ATMOSFER|TEMPESTADE|CICLONE|CLIMA/.test(norm))
    return 'weather';
  if (/EQUIPAMENTO|TRANSFORMADOR|CABO|POSTE|REDE|DEFEITO|FALHA|DISJUNTOR|FUSIVEL/.test(norm))
    return 'equipment';
  if (/ACIDENTE|CARRO|VEICULO|ABALROAMENTO|COLISAO|TRANSITO/.test(norm)) return 'vehicle';
  if (/ANIMAL|PASSARO|AVE|FAUNA|MACACO|GAMBA/.test(norm)) return 'wildlife';
  if (/SUPRIMENTO|TRANSMISSAO|SUBESTACAO|ONS|ERAC/.test(norm)) return 'grid_supply';
  if (/INCENDIO|QUEIMADA|BOMBEIRO|SEGURANCA|RISCO/.test(norm)) return 'public_safety';
  if (/FURTO|VANDALISMO|PIPA|TERCEIRO/.test(norm)) return 'other';
  if (/DESCONHECID|ANALISE|APURACAO|INVESTIG/.test(norm)) return 'under_investigation';
  return normalizeCause(cleaned, outageType);
}

export function normalizeBrazilCrewStatus(
  raw: string | null | undefined
): CrewStatusCategory {
  const cleaned = cleanText(raw);
  if (!cleaned) return 'unknown';
  const norm = stripBrazilDiacritics(cleaned);

  if (/EXECUCAO|ATENDIMENTO|NO LOCAL|TRABALHANDO|CAMPO/.test(norm)) return 'on_site';
  if (/DESLOCAMENTO|A CAMINHO|EM ROTA/.test(norm)) return 'en_route';
  if (/ACIONAD|PREPARACAO|DESPACHAD|DESIGNAD|PROGRAMAD/.test(norm)) return 'assigned';
  if (/RESTABELEC|NORMALIZ|RECOMPOSICAO/.test(norm)) return 'restoring';
  if (/AGUARDANDO|PENDENTE|ABERTO|NOVA/.test(norm)) return 'unassigned';
  return normalizeCrewStatus(cleaned);
}

// ---------------------------------------------------------------------------
// Disk-cached IBGE Municipality Polygons & Centroids (per Brazilian state UF)
// ---------------------------------------------------------------------------

export interface IbgeMunicipalityGeo {
  ibgeId: string;
  name: string;
  centroid: GeoPoint;
  bbox: [number, number, number, number] | null;
  polygon: GeoPolygon | null;
}

export interface IbgeStateLookup {
  byId: Map<string, IbgeMunicipalityGeo>;
  byName: Map<string, IbgeMunicipalityGeo>;
}

const memoryIbgeCache = new Map<string, IbgeStateLookup>();
const inflightIbge = new Map<string, Promise<IbgeStateLookup>>();

function simplifyRing(ring: number[][], maxVertices = 48): number[][] {
  if (ring.length <= maxVertices) {
    return ring.map(([lng, lat]) => [Number(lng.toFixed(4)), Number(lat.toFixed(4))]);
  }
  const step = Math.ceil(ring.length / maxVertices);
  const out: number[][] = [];
  for (let i = 0; i < ring.length; i += step) {
    out.push([Number(ring[i][0].toFixed(4)), Number(ring[i][1].toFixed(4))]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    out.push([first[0], first[1]]);
  }
  return out;
}

function polygonBbox(poly: GeoPolygon): [number, number, number, number] | null {
  const ring = poly.coordinates[0];
  if (!ring?.length) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lng, lat] of ring) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return Number.isFinite(minLat) ? [minLat, minLng, maxLat, maxLng] : null;
}

async function fetchIbgeStateMunicipalities(
  code: string,
  cacheDir: string
): Promise<IbgeStateLookup> {
  const cacheFile = path.join(cacheDir, `ibge-municipios-${code.toLowerCase()}.json`);
  let items: IbgeMunicipalityGeo[] | null = null;

  try {
    const st = await stat(cacheFile);
    if (Date.now() - st.mtimeMs < IBGE_CACHE_TTL_MS) {
      items = JSON.parse(await readFile(cacheFile, 'utf8')) as IbgeMunicipalityGeo[];
    }
  } catch {
    items = null;
  }

  if (!items) {
    try {
      const [namesList, geoJson] = await Promise.all([
        fetchBrJson<Array<{ id: number | string; nome: string }>>(
          `https://servicodados.ibge.gov.br/api/v1/localidades/estados/${code}/municipios`,
          { timeoutMs: 20_000 }
        ),
        fetchBrJson<{
          features?: Array<{
            properties?: { codarea?: string };
            geometry?: { type?: string; coordinates?: unknown };
          }>;
        }>(
          `https://servicodados.ibge.gov.br/api/v3/malhas/estados/${code}?formato=application/vnd.geo+json&qualidade=minima&intrarregiao=municipio`,
          { timeoutMs: 25_000 }
        ),
      ]);

      const nameById = new Map<string, string>();
      for (const m of namesList ?? []) {
        nameById.set(String(m.id), m.nome);
      }

      const built: IbgeMunicipalityGeo[] = [];
      for (const feat of geoJson?.features ?? []) {
        const ibgeId = String(feat.properties?.codarea ?? '').trim();
        if (!ibgeId) continue;
        const name = nameById.get(ibgeId) ?? ibgeId;

        let primaryRing: number[][] | null = null;
        if (feat.geometry?.type === 'Polygon' && Array.isArray(feat.geometry.coordinates)) {
          primaryRing = (feat.geometry.coordinates as number[][][])[0] ?? null;
        } else if (
          feat.geometry?.type === 'MultiPolygon' &&
          Array.isArray(feat.geometry.coordinates)
        ) {
          for (const poly of feat.geometry.coordinates as number[][][][]) {
            if (poly?.[0] && (!primaryRing || poly[0].length > primaryRing.length)) {
              primaryRing = poly[0];
            }
          }
        }

        if (!primaryRing || primaryRing.length < 4) continue;
        const polygon: GeoPolygon = {
          type: 'Polygon',
          coordinates: [simplifyRing(primaryRing)],
        };
        const centroid = polygonCentroid(polygon);
        if (!centroid) continue;

        built.push({
          ibgeId,
          name,
          centroid,
          bbox: polygonBbox(polygon),
          polygon,
        });
      }

      if (built.length > 0) {
        items = built;
        await mkdir(cacheDir, { recursive: true });
        const tmp = `${cacheFile}.tmp.${process.pid}.${Date.now()}`;
        await writeFile(tmp, JSON.stringify(built), 'utf8');
        await rename(tmp, cacheFile);
      }
    } catch (err) {
      console.warn(
        `[brazil] IBGE lookup refresh failed for ${code}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  const byId = new Map<string, IbgeMunicipalityGeo>();
  const byName = new Map<string, IbgeMunicipalityGeo>();
  for (const item of items ?? []) {
    byId.set(item.ibgeId, item);
    if (item.ibgeId.length === 7) {
      byId.set(item.ibgeId.slice(0, 6), item);
    }
    byName.set(stripBrazilDiacritics(item.name), item);
  }

  const lookup = { byId, byName };
  if (items && items.length > 0) {
    memoryIbgeCache.set(code, lookup);
  }
  return lookup;
}

export async function loadIbgeStateMunicipalities(
  uf: string,
  cacheDir = path.join(process.cwd(), '.cache')
): Promise<IbgeStateLookup> {
  const code = uf.trim().toUpperCase();
  const mem = memoryIbgeCache.get(code);
  if (mem) return mem;

  const existing = inflightIbge.get(code);
  if (existing) return existing;

  const promise = fetchIbgeStateMunicipalities(code, cacheDir).finally(() => {
    inflightIbge.delete(code);
  });
  inflightIbge.set(code, promise);
  return promise;
}
