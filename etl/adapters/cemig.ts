/**
 * Brazil — CEMIG (Companhia Energética de Minas Gerais) Outage Adapter
 *
 * Covers ~9.4M customers across 774 municipalities in Minas Gerais, Brazil.
 * Uses CEMIG's official Mapa de Fornecimento de Energia REST endpoints:
 *   - POST /wp-json/api-form-mapa-fornecimento-markers/v1/send-form     (incident installations w/ GPS, manobra, cause, ETR)
 *   - POST /wp-json/api-form-mapa-fornecimento-summary/v1/send-form     (municipality outage counts & crews)
 *   - POST /wp-json/api-form-mapa-fornecimento/v1/send-form             (775 Minas Gerais municipality GeoJSON polygons)
 *   - POST /wp-json/api-form-mapa-fornecimento-last-update/v1/send-form (live ISO-8601 UTC timestamp)
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  CrewStatusCategory,
  GeoPolygon,
  NormalizedCauseCategory,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchViaCurl, getWarpProxyUrl } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const CEMIG_BASE = 'https://www.cemig.com.br/wp-json';
const CEMIG_MARKERS_URL = `${CEMIG_BASE}/api-form-mapa-fornecimento-markers/v1/send-form`;
const CEMIG_SUMMARY_URL = `${CEMIG_BASE}/api-form-mapa-fornecimento-summary/v1/send-form`;
const CEMIG_MAPA_URL = `${CEMIG_BASE}/api-form-mapa-fornecimento/v1/send-form`;
const CEMIG_LAST_UPDATE_URL = `${CEMIG_BASE}/api-form-mapa-fornecimento-last-update/v1/send-form`;

interface CemigMarker {
  manobra?: string | number | null;
  unidadeConsumidora?: string;
  numeroInstalacao?: string | number;
  municipio?: string | null;
  bairro?: string | null;
  logradouro?: string | null;
  tipo?: string | null; // 'E' = Emergencial (unplanned), 'P' = Programado (planned)
  location?: {
    latitude?: number;
    longitude?: number;
  } | null;
  statusManobra?: string | null;
  causa?: string | null;
  previsaoRetorno?: string | null;
}

interface CemigCitySummary {
  municipio?: string;
  qtdeOcorrencias?: number;
  qtdClientesAfetados?: number;
  equipes?: number;
  estagioOperacao?: string;
}

interface CemigMapaFeature {
  type?: string;
  properties?: {
    id?: string;
    name?: string;
    description?: string;
    energy?: number;
    affectedPercentage?: number | null;
  };
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
}

interface CemigMapaCollection {
  type?: string;
  features?: CemigMapaFeature[];
}

function stripDiacritics(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCasePt(raw: string): string {
  const lowerWords = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
  return raw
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

function normalizeCemigCause(
  raw: string | null,
  outageType: OutageType
): NormalizedCauseCategory {
  if (outageType === 'planned') return 'planned_maintenance';
  if (!raw) return 'unknown';
  const norm = stripDiacritics(raw);
  if (/PROGRAMAD|MELHORIA|MANUTENCAO|OBRA/.test(norm)) return 'planned_maintenance';
  if (/ARVORE|VEGETA|GALHO|PODA/.test(norm)) return 'vegetation';
  if (/TEMPORAL|VENTO|RAIO|CHUVA|DESCARGA|ATMOSFER|TEMPESTADE|CLIMA/.test(norm))
    return 'weather';
  if (/EQUIPAMENTO|TRANSFORMADOR|CABO|POSTE|REDE|DEFEITO|FALHA/.test(norm))
    return 'equipment';
  if (/ACIDENTE|CARRO|VEICULO|ABALROAMENTO|COLISAO|TRANSITO/.test(norm))
    return 'vehicle';
  if (/ANIMAL|PASSARO|AVE|FAUNA/.test(norm)) return 'wildlife';
  if (/TERCEIRO|FURTO|VANDALISMO|PIP[AS]|QUEIMADA|INCENDIO/.test(norm))
    return 'other';
  if (/DESCONHECID|ANALISE|INVESTIG/.test(norm)) return 'under_investigation';
  return normalizeCause(raw, outageType);
}

function normalizeCemigCrewStatus(raw: string | null): CrewStatusCategory {
  if (!raw) return 'unknown';
  const norm = stripDiacritics(raw);
  if (/EXECUCAO|ATENDIMENTO|LOCAL|TRABALHANDO/.test(norm)) return 'on_site';
  if (/DESLOCAMENTO|A CAMINHO|ROTA/.test(norm)) return 'en_route';
  if (/PREPARACAO|DESPACHAD|DESIGNAD|PROGRAMAD/.test(norm)) return 'assigned';
  if (/RESTABELEC|NORMALIZ/.test(norm)) return 'restoring';
  if (/AGUARDANDO|PENDENTE/.test(norm)) return 'unassigned';
  return normalizeCrewStatus(raw);
}

/**
 * Parses CEMIG's ETR string, e.g. "09:00 de 12/12" (BRT, UTC-3), into ISO-8601 UTC.
 */
function parseCemigEtr(raw: string | null, referenceDate: Date): string | null {
  if (!raw) return null;
  const m = raw.match(/(\d{1,2}):(\d{2})\s*de\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
  if (!m) return toIsoUtc(raw);
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const day = Number(m[3]);
  const month = Number(m[4]);
  let year = m[5]
    ? m[5].length === 2
      ? 2000 + Number(m[5])
      : Number(m[5])
    : referenceDate.getUTCFullYear();

  // Handle year rollovers cleanly (e.g. Dec 31 -> Jan 1)
  if (!m[5]) {
    const refMonth = referenceDate.getUTCMonth() + 1;
    if (refMonth === 12 && month === 1) year += 1;
    else if (refMonth === 1 && month === 12) year -= 1;
  }

  // Minas Gerais is UTC-3 (BRT, no DST since 2019)
  const utcMs = Date.UTC(year, month - 1, day, hour + 3, minute, 0);
  return Number.isFinite(utcMs) ? new Date(utcMs).toISOString() : null;
}

function simplifyRing(ring: number[][], maxVertices = 60): number[][] {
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

function extractPrimaryPolygon(geometry: CemigMapaFeature['geometry']): GeoPolygon | null {
  if (!geometry || !Array.isArray(geometry.coordinates)) return null;
  if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates as number[][][];
    if (!rings[0] || rings[0].length < 4) return null;
    return { type: 'Polygon', coordinates: [simplifyRing(rings[0])] };
  }
  if (geometry.type === 'MultiPolygon') {
    const polys = geometry.coordinates as number[][][][];
    let bestRing: number[][] | null = null;
    for (const poly of polys) {
      if (poly?.[0] && (!bestRing || poly[0].length > bestRing.length)) {
        bestRing = poly[0];
      }
    }
    if (!bestRing || bestRing.length < 4) return null;
    return { type: 'Polygon', coordinates: [simplifyRing(bestRing)] };
  }
  return null;
}

function computePolygonBbox(poly: GeoPolygon): [number, number, number, number] | null {
  const ring = poly.coordinates[0];
  if (!ring || ring.length === 0) return null;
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

const CEMIG_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://www.cemig.com.br',
  Referer: 'https://www.cemig.com.br/atendimento/falta-de-energia/',
};

async function postCemig<T>(url: string, timeoutMs = 25_000): Promise<T> {
  let lastErr: Error | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: CEMIG_HEADERS,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // Fallback to libcurl (and WARP_PROXY_URL if configured) when CEMIG's WAF
  // rejects Node undici TLS or datacenter/OVH IPs with HTTP 403
  const warpProxy = getWarpProxyUrl();
  const curlText = await fetchViaCurl(url, {
    method: 'POST',
    headers: CEMIG_HEADERS,
    timeoutMs,
    retries: 1,
    proxyUrl: warpProxy,
  });
  if (!curlText) {
    throw lastErr ?? new Error(`Empty response from ${url}`);
  }
  return JSON.parse(curlText) as T;
}

interface GroupedManobra {
  manobraId: string;
  municipio: string | null;
  bairros: Set<string>;
  tipo: string;
  statusRaw: string | null;
  causaRaw: string | null;
  etrRaw: string | null;
  count: number;
  latSum: number;
  lngSum: number;
  geoCount: number;
}

export class CemigAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'br-mg-cemig',
    utility_name: 'CEMIG (Minas Gerais)',
    country: 'BR',
    region: 'BR-MG',
    source_platform: 'cemig-wp-api',
    bbox: [-22.92, -51.05, -14.23, -39.86],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [markersRes, summaryRes, mapaRes, lastUpdateRes] = await Promise.all([
      postCemig<{ sucesso?: boolean; dados?: CemigMarker[] }>(CEMIG_MARKERS_URL, 18_000),
      postCemig<{ sucesso?: boolean; dados?: CemigCitySummary[] }>(CEMIG_SUMMARY_URL, 15_000).catch(
        () => null
      ),
      postCemig<{ sucesso?: boolean; mapa?: string | CemigMapaCollection }>(
        CEMIG_MAPA_URL,
        18_000
      ).catch(() => null),
      postCemig<{ sucesso?: boolean; dados?: string }>(CEMIG_LAST_UPDATE_URL, 10_000).catch(
        () => null
      ),
    ]);

    const sourceUpdatedAt = toIsoUtc(lastUpdateRes?.dados) ?? ingestedAt;
    const refDate = new Date(sourceUpdatedAt);

    // 1. Parse Minas Gerais municipality polygons & map by normalized city name
    const polyByCity = new Map<
      string,
      {
        displayName: string;
        ibgeId: string | null;
        energy: number;
        affectedPercentage: number | null;
        polygon: GeoPolygon | null;
      }
    >();

    if (mapaRes?.mapa) {
      const fc: CemigMapaCollection | null =
        typeof mapaRes.mapa === 'string'
          ? (JSON.parse(mapaRes.mapa) as CemigMapaCollection)
          : mapaRes.mapa;
      for (const feat of fc?.features ?? []) {
        const displayName = cleanText(feat.properties?.name);
        if (!displayName) continue;
        const key = stripDiacritics(displayName);
        polyByCity.set(key, {
          displayName,
          ibgeId: cleanText(feat.properties?.id),
          energy: typeof feat.properties?.energy === 'number' ? feat.properties.energy : 0,
          affectedPercentage:
            typeof feat.properties?.affectedPercentage === 'number'
              ? feat.properties.affectedPercentage
              : null,
          polygon: extractPrimaryPolygon(feat.geometry),
        });
      }
    }

    // 2. Group installation-level markers by outage event (`manobra`)
    const markers = Array.isArray(markersRes?.dados) ? markersRes.dados : [];
    const grouped = new Map<string, GroupedManobra>();

    for (const m of markers) {
      const rawManobra =
        m.manobra !== null && m.manobra !== undefined && String(m.manobra).trim()
          ? String(m.manobra).trim()
          : null;
      const muniRaw = cleanText(m.municipio);
      const bairroRaw = cleanText(m.bairro);
      const tipo = (cleanText(m.tipo) ?? 'E').toUpperCase();
      const key =
        rawManobra ??
        `anon-${stableHash(`${muniRaw ?? ''}|${bairroRaw ?? ''}|${tipo}`)}`;

      let g = grouped.get(key);
      if (!g) {
        g = {
          manobraId: key,
          municipio: muniRaw,
          bairros: new Set<string>(),
          tipo,
          statusRaw: cleanText(m.statusManobra),
          causaRaw: cleanText(m.causa),
          etrRaw: cleanText(m.previsaoRetorno),
          count: 0,
          latSum: 0,
          lngSum: 0,
          geoCount: 0,
        };
        grouped.set(key, g);
      }

      g.count += 1;
      if (bairroRaw && bairroRaw.toUpperCase() !== 'AREA RURAL') {
        g.bairros.add(titleCasePt(bairroRaw));
      } else if (bairroRaw && g.bairros.size === 0) {
        g.bairros.add('Área Rural');
      }
      if (!g.statusRaw) g.statusRaw = cleanText(m.statusManobra);
      if (!g.causaRaw) g.causaRaw = cleanText(m.causa);
      if (!g.etrRaw) g.etrRaw = cleanText(m.previsaoRetorno);

      const lat = m.location?.latitude;
      const lng = m.location?.longitude;
      if (
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat < -10 &&
        lat > -25 &&
        lng < -38 &&
        lng > -54
      ) {
        g.latSum += lat;
        g.lngSum += lng;
        g.geoCount += 1;
      }
    }

    const outages: NormalizedOutage[] = [];
    for (const g of grouped.values()) {
      const cityKey = g.municipio ? stripDiacritics(g.municipio) : '';
      const cityInfo = cityKey ? polyByCity.get(cityKey) : undefined;
      const displayMuni =
        cityInfo?.displayName ?? (g.municipio ? titleCasePt(g.municipio) : null);

      const outageType: OutageType = g.tipo === 'P' ? 'planned' : 'unplanned';
      const location =
        g.geoCount > 0
          ? {
              lat: Number((g.latSum / g.geoCount).toFixed(6)),
              lng: Number((g.lngSum / g.geoCount).toFixed(6)),
            }
          : cityInfo?.polygon
            ? polygonCentroid(cityInfo.polygon)
            : null;

      const areaList = Array.from(g.bairros).slice(0, 4);
      const area =
        areaList.length > 0
          ? areaList.join(', ') + (g.bairros.size > 4 ? ` (+${g.bairros.size - 4})` : '')
          : null;

      outages.push({
        id: `${this.meta.utility_id}:${g.manobraId}`,
        source_outage_id: g.manobraId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: displayMuni,
        area,
        outage_type: outageType,
        customers_affected: g.count,
        customers_affected_masked: false,
        cause_category: normalizeCemigCause(g.causaRaw, outageType),
        cause_raw: g.causaRaw,
        crew_status: normalizeCemigCrewStatus(g.statusRaw),
        crew_status_raw: g.statusRaw,
        start_time: null,
        etr: parseCemigEtr(g.etrRaw, refDate),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    // 3. Build municipality-level county_areas with native Minas Gerais polygons
    const summaryMap = new Map<string, CemigCitySummary>();
    for (const s of summaryRes?.dados ?? []) {
      if (!s.municipio) continue;
      summaryMap.set(stripDiacritics(s.municipio), s);
    }

    const outagesByCity = new Map<string, { count: number; customers: number }>();
    for (const o of outages) {
      if (!o.municipality) continue;
      const k = stripDiacritics(o.municipality);
      const cur = outagesByCity.get(k) ?? { count: 0, customers: 0 };
      cur.count += 1;
      cur.customers += o.customers_affected ?? 0;
      outagesByCity.set(k, cur);
    }

    const affectedCityKeys = new Set<string>([
      ...summaryMap.keys(),
      ...outagesByCity.keys(),
    ]);
    for (const [k, info] of polyByCity.entries()) {
      if (info.energy > 0) affectedCityKeys.add(k);
    }

    const countyAreas: AdapterCountyArea[] = [];
    for (const key of affectedCityKeys) {
      const summary = summaryMap.get(key);
      const polyInfo = polyByCity.get(key);
      const fromIncidents = outagesByCity.get(key);

      const customersOut = Math.max(
        summary?.qtdClientesAfetados ?? 0,
        polyInfo?.energy ?? 0,
        fromIncidents?.customers ?? 0
      );
      const outagesCount = Math.max(
        summary?.qtdeOcorrencias ?? 0,
        fromIncidents?.count ?? 0,
        customersOut > 0 ? 1 : 0
      );
      if (customersOut <= 0 && outagesCount <= 0) continue;

      const estimatedServed =
        polyInfo &&
        polyInfo.energy > 0 &&
        polyInfo.affectedPercentage &&
        polyInfo.affectedPercentage > 0
          ? Math.round(polyInfo.energy / (polyInfo.affectedPercentage / 100))
          : null;

      const polygon = polyInfo?.polygon ?? null;
      const name =
        polyInfo?.displayName ??
        (summary?.municipio ? titleCasePt(summary.municipio) : titleCasePt(key));

      countyAreas.push({
        country: 'BR',
        region: 'BR-MG',
        name,
        area_type: 'municipality',
        outages_count: outagesCount,
        customers_affected: customersOut,
        customers_served: estimatedServed,
        location: polygon ? polygonCentroid(polygon) : null,
        bbox: polygon ? computePolygonBbox(polygon) : null,
        polygon,
      });
    }

    const totalOutMarkers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    const totalOutSummary = (summaryRes?.dados ?? []).reduce(
      (s, c) => s + (c.qtdClientesAfetados ?? 0),
      0
    );

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null, // Uses authoritative CEMIG-D baseline (9,400,000) from registry
      customers_affected_reported: Math.max(totalOutMarkers, totalOutSummary),
      outages_reported: outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
