/**
 * Argentina — Edenor S.A. (Northern Buenos Aires / AMBA) Outage Adapter
 *
 * Uses official ENRE (Ente Nacional Regulador de la Electricidad) live feeds:
 *   1. https://cortes.enre.gov.ar/paginacorte/js/data_EDN.js
 *      - Live authoritative customer totals (with & without service, ~3.52M tracked)
 *      - Structured outage tables (medium voltage, low voltage, planned, preventive)
 *   2. https://cortes.enre.gov.ar/mapacortes/datos/Datos_PaginaWeb.js
 *      - Live WGS84 geocoded outage points for every Edenor incident
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedCauseCategory,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

const ENRE_EDN_SUMMARY_URL = 'https://cortes.enre.gov.ar/paginacorte/js/data_EDN.js';
const ENRE_MAP_POINTS_URL =
  'https://cortes.enre.gov.ar/mapacortes/datos/Datos_PaginaWeb.js';

interface EnreSummaryOutageRow {
  partido?: string;
  localidad?: string;
  subestacion_alimentador?: string;
  usuarios?: string | number;
  normalizacion?: string;
}

interface EnreEdnSummary {
  fuente?: string;
  empresa?: string;
  totalUsuariosSinSuministro?: string | number;
  totalUsuariosConSuministro?: string | number;
  ultimaActualizacion?: string;
  cortesPreventivos?: EnreSummaryOutageRow[];
  cortesProgramados?: EnreSummaryOutageRow[];
  cortesServicioMedia?: EnreSummaryOutageRow[];
  cortesComunicados?: EnreSummaryOutageRow[];
  cortesServicioBaja?: EnreSummaryOutageRow[];
}

type EnreMapTuple = [number, number, number, string];

/** Fallback centroids for Edenor Northern/Western AMBA partidos */
const EDENOR_PARTIDO_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  CAPITAL: { lat: -34.575, lng: -58.445 },
  'VICENTE LOPEZ': { lat: -34.527, lng: -58.498 },
  'SAN ISIDRO': { lat: -34.472, lng: -58.528 },
  'SAN FERNANDO': { lat: -34.442, lng: -58.559 },
  TIGRE: { lat: -34.426, lng: -58.58 },
  'GENERAL SAN MARTIN': { lat: -34.575, lng: -58.537 },
  'TRES DE FEBRERO': { lat: -34.602, lng: -58.563 },
  MORON: { lat: -34.653, lng: -58.62 },
  HURLINGHAM: { lat: -34.59, lng: -58.636 },
  ITUZAINGO: { lat: -34.658, lng: -58.667 },
  'LA MATANZA': { lat: -34.716, lng: -58.606 },
  MERLO: { lat: -34.666, lng: -58.729 },
  MORENO: { lat: -34.634, lng: -58.791 },
  'SAN MIGUEL': { lat: -34.543, lng: -58.712 },
  'JOSE C PAZ': { lat: -34.515, lng: -58.768 },
  'JOSE C. PAZ': { lat: -34.515, lng: -58.768 },
  'MALVINAS ARGENTINAS': { lat: -34.496, lng: -58.697 },
  PILAR: { lat: -34.458, lng: -58.914 },
  ESCOBAR: { lat: -34.348, lng: -58.792 },
  'GENERAL RODRIGUEZ': { lat: -34.609, lng: -58.953 },
  'MARCOS PAZ': { lat: -34.779, lng: -58.838 },
  'GENERAL LAS HERAS': { lat: -34.927, lng: -58.947 },
};

function parseArgentineInt(raw: string | number | undefined | null): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\./g, '').replace(/,/g, '').trim();
  if (!/^\d+$/.test(digits)) return null;
  return Number(digits);
}

function titleCaseEs(raw: string): string {
  const lowerWords = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y']);
  const cleaned = raw.trim();
  if (cleaned.toUpperCase() === 'CAPITAL') return 'CABA (Capital Federal)';
  return cleaned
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

function parseArgentinaDateTime(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned || /sin datos/i.test(cleaned)) return null;
  const m = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, min] = m;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) + 3, Number(min), 0);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parseEnreClockTime(hhmm: string | undefined): string | null {
  const cleaned = cleanText(hhmm);
  if (!cleaned) return null;
  const m = cleaned.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);

  const nowArt = new Date(Date.now() - 3 * 3600 * 1000);
  let utcMs = Date.UTC(
    nowArt.getUTCFullYear(),
    nowArt.getUTCMonth(),
    nowArt.getUTCDate(),
    h + 3,
    min,
    0
  );
  if (utcMs > Date.now() + 2 * 3600 * 1000) {
    utcMs -= 24 * 3600 * 1000;
  }
  return new Date(utcMs).toISOString();
}

function parseEnreDataJs(rawText: string): EnreEdnSummary | null {
  const stripped = rawText
    .replace(/^\uFEFF/, '')
    .replace(/^\s*var\s+data\s*=\s*/, '')
    .replace(/;\s*$/, '')
    .trim();
  if (!stripped.startsWith('{')) return null;
  return JSON.parse(stripped) as EnreEdnSummary;
}

function parseEnreMapPoints(rawText: string): EnreMapTuple[] {
  const m = rawText.match(/var\s+addressPoints_Cuadro_D\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return [];
  const jsonSafe = m[1].replace(/,\s*\]/g, ']');
  const parsed = JSON.parse(jsonSafe);
  return Array.isArray(parsed) ? (parsed as EnreMapTuple[]) : [];
}

function extractField(desc: string, label: string): string | null {
  const re = new RegExp(
    `${label}\\s*:\\s*([^,]+?)(?=,\\s*(?:Partido|Localidad|Subestacion|Alimentador|Usuarios afectados|Hora estimada)|$)`,
    'i'
  );
  const m = desc.match(re);
  return m ? cleanText(m[1]) : null;
}

function classifyEnreIncident(header: string): {
  outageType: OutageType;
  causeCategory: NormalizedCauseCategory;
  causeRaw: string;
} {
  const upper = header.toUpperCase();
  if (/PROGRAMAD|OBRA|MANTENIM/.test(upper)) {
    return {
      outageType: 'planned',
      causeCategory: 'planned_maintenance',
      causeRaw: header,
    };
  }
  if (/PREVENTIV/.test(upper)) {
    return {
      outageType: 'planned',
      causeCategory: 'public_safety',
      causeRaw: header,
    };
  }
  if (/MEDIA TENSION|ALTA TENSION/.test(upper)) {
    return {
      outageType: 'unplanned',
      causeCategory: 'grid_supply',
      causeRaw: header,
    };
  }
  if (/BAJA TENSION/.test(upper)) {
    return {
      outageType: 'unplanned',
      causeCategory: 'equipment',
      causeRaw: header,
    };
  }
  return {
    outageType: 'unplanned',
    causeCategory: 'unknown',
    causeRaw: header || 'Service interruption',
  };
}

export class EdenorAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ar-ba-edenor',
    utility_name: 'Edenor (Buenos Aires North)',
    country: 'AR',
    region: 'AR-BA',
    source_platform: 'enre-argentina',
    bbox: [-34.98, -59.05, -34.25, -58.35],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [summaryText, mapPointsText] = await Promise.all([
      fetchText(ENRE_EDN_SUMMARY_URL, { timeoutMs: 12_000 }),
      fetchText(ENRE_MAP_POINTS_URL, { timeoutMs: 12_000 }).catch(() => null),
    ]);

    const summary = summaryText ? parseEnreDataJs(summaryText) : null;
    const updatedAt = parseEnreClockTime(summary?.ultimaActualizacion) ?? ingestedAt;

    const sinSuministro = parseArgentineInt(summary?.totalUsuariosSinSuministro);
    const conSuministro = parseArgentineInt(summary?.totalUsuariosConSuministro);
    const totalServed =
      sinSuministro !== null && conSuministro !== null
        ? sinSuministro + conSuministro
        : null;

    const outages: NormalizedOutage[] = [];
    const seenIds = new Set<string>();

    if (mapPointsText) {
      const points = parseEnreMapPoints(mapPointsText);
      const edenorPoints = points.filter(
        (p) => Array.isArray(p) && p.length >= 4 && /EDENOR/i.test(String(p[3]))
      );

      for (const [lat, lng, typeCode, rawHtml] of edenorPoints) {
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const descStr = String(rawHtml);
        const headerMatch = descStr.match(/<b>([^<]+)<\/b>/i);
        const header = cleanText(headerMatch?.[1]) ?? 'CORTE DE SERVICIO';
        const plainDesc = descStr.replace(/<[^>]+>/g, '').trim();

        const partidoRaw = extractField(plainDesc, 'Partido');
        const localidadRaw = extractField(plainDesc, 'Localidad');
        const subestacion = extractField(plainDesc, 'Subestacion');
        const alimentador = extractField(plainDesc, 'Alimentador');
        const usersRaw = extractField(plainDesc, 'Usuarios afectados');
        const etrRaw = extractField(plainDesc, 'Hora estimada de normalizacion');

        const customersAffected = parseArgentineInt(usersRaw);
        const { outageType, causeCategory, causeRaw } = classifyEnreIncident(header);

        const hashInput = `${typeCode}|${lat.toFixed(4)}|${lng.toFixed(4)}|${partidoRaw ?? ''}|${localidadRaw ?? ''}|${alimentador ?? ''}`;
        let sourceId = stableHash(hashInput);
        let dedupSuffix = 1;
        while (seenIds.has(sourceId)) {
          dedupSuffix += 1;
          sourceId = `${stableHash(hashInput)}-${dedupSuffix}`;
        }
        seenIds.add(sourceId);

        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: partidoRaw ? titleCaseEs(partidoRaw) : null,
          area: localidadRaw ? titleCaseEs(localidadRaw) : null,
          outage_type: outageType,
          customers_affected: customersAffected,
          customers_affected_masked: false,
          cause_category: causeCategory,
          cause_raw: causeRaw,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: parseArgentinaDateTime(etrRaw),
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
          polygon: null,
          metadata:
            subestacion || alimentador
              ? { subestacion: subestacion ?? undefined, alimentador: alimentador ?? undefined }
              : undefined,
        });
      }
    }

    if (outages.length === 0 && summary) {
      const buckets: Array<{
        rows: EnreSummaryOutageRow[] | undefined;
        label: string;
      }> = [
        { rows: summary.cortesPreventivos, label: 'CORTE PREVENTIVO' },
        { rows: summary.cortesProgramados, label: 'CORTE PROGRAMADO' },
        { rows: summary.cortesServicioMedia, label: 'CORTE DE MEDIA TENSION' },
        { rows: summary.cortesComunicados, label: 'CORTE COMUNICADO' },
        { rows: summary.cortesServicioBaja, label: 'CORTE DE BAJA TENSION' },
      ];

      for (const bucket of buckets) {
        for (const row of bucket.rows ?? []) {
          const partidoUpper = (row.partido ?? '').trim().toUpperCase();
          const loc = EDENOR_PARTIDO_CENTROIDS[partidoUpper] ?? {
            lat: -34.58,
            lng: -58.62,
          };
          const { outageType, causeCategory, causeRaw } = classifyEnreIncident(bucket.label);
          const sourceId = stableHash(
            `${bucket.label}|${row.partido ?? ''}|${row.localidad ?? ''}|${row.subestacion_alimentador ?? ''}`
          );
          if (seenIds.has(sourceId)) continue;
          seenIds.add(sourceId);

          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: this.meta.country,
            region: this.meta.region,
            municipality: row.partido ? titleCaseEs(row.partido) : null,
            area: row.localidad ? titleCaseEs(row.localidad) : null,
            outage_type: outageType,
            customers_affected: parseArgentineInt(row.usuarios),
            customers_affected_masked: false,
            cause_category: causeCategory,
            cause_raw: causeRaw,
            crew_status: 'unknown',
            crew_status_raw: null,
            start_time: null,
            etr: parseArgentinaDateTime(row.normalizacion),
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: loc,
            polygon: null,
          });
        }
      }
    }

    const byPartido = new Map<
      string,
      { count: number; customers: number; latSum: number; lngSum: number; geoCount: number }
    >();
    for (const o of outages) {
      const name = o.municipality ?? 'AMBA North';
      const entry = byPartido.get(name) ?? {
        count: 0,
        customers: 0,
        latSum: 0,
        lngSum: 0,
        geoCount: 0,
      };
      entry.count += 1;
      entry.customers += o.customers_affected ?? 0;
      if (o.location) {
        entry.latSum += o.location.lat;
        entry.lngSum += o.location.lng;
        entry.geoCount += 1;
      }
      byPartido.set(name, entry);
    }

    const countyAreas: AdapterCountyArea[] = Array.from(byPartido.entries()).map(
      ([name, stats]) => ({
        country: 'AR',
        region: 'AR-BA',
        name,
        area_type: 'municipality',
        outages_count: stats.count,
        customers_affected: stats.customers,
        customers_served: null,
        location:
          stats.geoCount > 0
            ? {
                lat: Number((stats.latSum / stats.geoCount).toFixed(6)),
                lng: Number((stats.lngSum / stats.geoCount).toFixed(6)),
              }
            : null,
        bbox: null,
        polygon: null,
      })
    );

    const extractedOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedAt,
      customers_served: totalServed,
      customers_affected_reported: sinSuministro ?? extractedOut,
      outages_reported: outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
