/**
 * Hawaiian Electric (HECO / Maui Electric / Hawai'i Electric Light) Adapter
 *
 * Covers Oahu (Honolulu County), Maui County (Maui, Lana'i, Moloka'i),
 * and Hawai'i Island (~470k customers, ~95% of Hawaii's population).
 *
 * Protocol:
 *   1. GET https://outagemap-api-heco.azurewebsites.net/api/v1/access-token (Accept: text/plain)
 *   2. GET https://outagemap-api-heco.azurewebsites.net/api/v1/outages (Authorization: Bearer <token>)
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson, fetchText } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const HECO_TOKEN_URL =
  'https://outagemap-api-heco.azurewebsites.net/api/v1/access-token';
const HECO_OUTAGES_URL =
  'https://outagemap-api-heco.azurewebsites.net/api/v1/outages';

interface HecoCoord {
  x?: number;
  y?: number;
}

interface HecoOutageItem {
  outageId?: number | string;
  company?: number;
  outageCause?: string | null;
  totalCustomersAffected?: number | null;
  estimatedRestoreTime?: string | null;
  outageStartTime?: string | null;
  lastUpdated?: string | null;
  completedTime?: string | null;
  affectedAreas?: string[] | null;
  outageStatus?: number | null;
  isPsps?: boolean;
  geometry?: {
    geometryType?: string;
    coordinates?: HecoCoord[];
    x?: number;
    y?: number;
  } | null;
}

interface HecoOutageResponse {
  lastUpdated?: string | null;
  outages?: HecoOutageItem[];
}

const HECO_STATUS_LABELS: Record<number, string> = {
  0: 'Reported',
  1: 'Outage Reported',
  2: 'Crew En Route',
  3: 'Crew Working',
  4: 'Restored',
};

function companyCountyName(company: number | undefined, loc: GeoPoint | null): string {
  if (company === 0) return 'Honolulu County (Oahu)';
  if (company === 1) return 'Hawaiʻi County (Big Island)';
  if (company === 2) return 'Maui County';
  if (loc) {
    if (loc.lng < -157.5) return 'Honolulu County (Oahu)';
    if (loc.lat < 20.3) return 'Hawaiʻi County (Big Island)';
    return 'Maui County';
  }
  return 'Honolulu County (Oahu)';
}

function parseHstDateTime(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  // Format: "12/3/2026 at 02:07 PM HST"
  const m = cleaned.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i
  );
  if (m) {
    const [, mo, d, y, hStr, min, ampm] = m;
    let h = Number(hStr);
    if (ampm.toUpperCase() === 'PM' && h < 12) h += 12;
    if (ampm.toUpperCase() === 'AM' && h === 12) h = 0;
    // HST is always UTC-10 (no DST)
    const utcMs =
      Date.UTC(Number(y), Number(mo) - 1, Number(d), h + 10, Number(min), 0);
    if (Number.isFinite(utcMs)) return new Date(utcMs).toISOString();
  }
  return toIsoUtc(cleaned);
}

export class HawaiianElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-hi-heco',
    utility_name: 'Hawaiian Electric (Oahu / Maui / Hawaiʻi Island)',
    country: 'US',
    region: 'US-HI',
    source_platform: 'heco-api',
    bbox: [18.9, -160.3, 22.3, -154.7],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const rawToken = await fetchText(HECO_TOKEN_URL, {
      headers: {
        Accept: 'text/plain',
        Origin: 'https://outagemap-heco.azurewebsites.net',
        Referer: 'https://outagemap-heco.azurewebsites.net/',
      },
      timeoutMs: 12_000,
    });

    const token = (rawToken ?? '').trim().replace(/^"|"$/g, '');
    if (!token) {
      throw new Error('Failed to obtain public access token from Hawaiian Electric API');
    }

    const data = await fetchJson<HecoOutageResponse>(HECO_OUTAGES_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        Origin: 'https://outagemap-heco.azurewebsites.net',
      },
      timeoutMs: 12_000,
    });

    const items = Array.isArray(data?.outages) ? data.outages : [];
    const updatedIso = toIsoUtc(data?.lastUpdated) ?? ingestedAt;

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of items) {
      if (item.completedTime) continue;

      const sourceOutageId =
        item.outageId !== undefined && item.outageId !== null
          ? String(item.outageId)
          : stableHash(JSON.stringify(item));
      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      if (dedup.has(id)) continue;

      let polygon: GeoPolygon | null = null;
      let location: GeoPoint | null = null;

      const geom = item.geometry;
      if (
        geom?.geometryType === 'Polygon' &&
        Array.isArray(geom.coordinates) &&
        geom.coordinates.length >= 3
      ) {
        const ring = geom.coordinates
          .filter(
            (pt) =>
              typeof pt?.x === 'number' &&
              typeof pt?.y === 'number' &&
              Number.isFinite(pt.x) &&
              Number.isFinite(pt.y)
          )
          .map((pt) => [Number(pt.x!.toFixed(6)), Number(pt.y!.toFixed(6))]);
        if (ring.length >= 3) {
          const first = ring[0];
          const last = ring[ring.length - 1];
          if (first[0] !== last[0] || first[1] !== last[1]) {
            ring.push([first[0], first[1]]);
          }
          polygon = { type: 'Polygon', coordinates: [ring] };
          location = polygonCentroid(polygon);
        }
      } else if (
        typeof geom?.x === 'number' &&
        typeof geom?.y === 'number' &&
        Number.isFinite(geom.x) &&
        Number.isFinite(geom.y)
      ) {
        location = {
          lat: Number(geom.y.toFixed(6)),
          lng: Number(geom.x.toFixed(6)),
        };
      }

      const rawCause = cleanText(item.outageCause);
      const causeClean =
        rawCause && !/^unavailable$/i.test(rawCause) ? rawCause : null;
      const isPlanned = Boolean(
        item.isPsps || (causeClean && /planned|scheduled|psps/i.test(causeClean))
      );
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const crewRaw =
        typeof item.outageStatus === 'number'
          ? HECO_STATUS_LABELS[item.outageStatus] ?? null
          : null;

      const areas = Array.isArray(item.affectedAreas)
        ? item.affectedAreas.map((a) => cleanText(a)).filter(Boolean).join(', ')
        : null;

      const county = companyCountyName(item.company, location);
      const customers =
        typeof item.totalCustomersAffected === 'number' &&
        Number.isFinite(item.totalCustomersAffected)
          ? item.totalCustomersAffected
          : null;

      dedup.set(id, {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: county,
        area: areas || null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeClean, outageType),
        cause_raw: causeClean,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: parseHstDateTime(item.outageStartTime),
        etr: parseHstDateTime(item.estimatedRestoreTime),
        source_updated_at: updatedIso,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedIso,
      customers_served: 470_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
