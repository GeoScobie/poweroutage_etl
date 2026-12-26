/**
 * Shared DMSOutageMap Public JSON Adapter
 *
 * Powers electric cooperatives running the DMSOutageMap web portal
 * (e.g. Boone Electric Cooperative MO, Jo-Carroll Energy IL, Webster Electric Coop MO).
 *
 * Official public JSON endpoint (no auth):
 *   GET <baseUrl>/dmsoutmap-api/GetContent/Outages.json
 *
 * Always poll the official utility source directly. No aggregators.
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
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface DmsOutageMapConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Portal base URL ending in /dmsoutagemap (e.g. "https://nis.booneelectric.com/dmsoutagemap") */
  baseUrl: string;
  /** Optional [minLat, minLng, maxLat, maxLng] WGS84 bounds guard */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface DmsOutageItem {
  id?: string | number | null;
  name?: string | null;
  type?: string | null;
  totalcalls?: string | number | null;
  totalaffected?: string | number | null;
  starttime?: string | null;
  status1?: string | null;
  status2?: string | null;
  adminstatus?: string | null;
  substation?: string | null;
  feeder?: string | null;
  comments?: string | null;
  eventtype?: string | null;
  crewname?: string | null;
  lat?: string | number | null;
  lng?: string | number | null;
}

function inBbox(pt: GeoPoint, bbox?: [number, number, number, number]): boolean {
  if (!bbox) return true;
  const [minLat, minLng, maxLat, maxLng] = bbox;
  return pt.lat >= minLat && pt.lat <= maxLat && pt.lng >= minLng && pt.lng <= maxLng;
}

export class DmsOutageMapAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: DmsOutageMapConfig;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;

  constructor(cfg: DmsOutageMapConfig) {
    this.cfg = cfg;
    const cleanBase = cfg.baseUrl.replace(/\/+$/, '');
    this.endpointUrl = `${cleanBase}/dmsoutmap-api/GetContent/Outages.json`;
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'dms-outagemap',
      ...(cfg.bbox ? { bbox: cfg.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<DmsOutageItem[]>(this.endpointUrl, {
      timeoutMs: this.timeoutMs,
    });
    if (!Array.isArray(raw)) {
      throw new Error(`DMSOutageMap payload was not an array for ${this.meta.utility_id}`);
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;

      const rawCust =
        item.totalaffected !== null && item.totalaffected !== undefined && String(item.totalaffected).trim() !== ''
          ? Number(item.totalaffected)
          : null;
      const customers = rawCust !== null && Number.isFinite(rawCust) ? Math.round(rawCust) : null;
      if (customers !== null && customers <= 0) continue;

      const lat = item.lat !== null && item.lat !== undefined ? Number(item.lat) : NaN;
      const lng = item.lng !== null && item.lng !== undefined ? Number(item.lng) : NaN;
      let location: GeoPoint | null = null;
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lng) <= 180 &&
        !(lat === 0 && lng === 0)
      ) {
        const pt: GeoPoint = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        if (inBbox(pt, this.cfg.bbox)) {
          location = pt;
        } else {
          continue;
        }
      }

      const typeText = cleanText(item.eventtype) ?? cleanText(item.type) ?? '';
      const outageType: OutageType = /planned|scheduled|maint/i.test(typeText)
        ? 'planned'
        : 'unplanned';

      const sourceOutageId =
        item.id !== null && item.id !== undefined && String(item.id).trim() !== ''
          ? String(item.id).trim()
          : stableHash(
              [
                this.meta.utility_id,
                location ? `${location.lat},${location.lng}` : 'noloc',
                cleanText(item.name) ?? '',
                cleanText(item.starttime) ?? '',
              ].join('|')
            );

      const causeRaw = cleanText(item.type) ?? cleanText(item.comments);
      const crewRaw =
        cleanText(item.crewname)
          ? `Crew Assigned (${cleanText(item.crewname)})`
          : cleanText(item.status2) ?? cleanText(item.status1) ?? cleanText(item.adminstatus);

      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      const record: NormalizedOutage = {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: cleanText(item.substation) ?? cleanText(item.feeder),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: toIsoUtc(item.starttime),
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      };
      dedup.set(id, record);
    }

    return {
      outages: [...dedup.values()],
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
      source_updated_at: ingestedAt,
    };
  }
}
