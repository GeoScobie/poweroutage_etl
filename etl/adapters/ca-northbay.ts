/**
 * North Bay Hydro — Direct Outages PHP JSON Adapter
 *
 * Official public endpoint powering https://outages.mynorthbayhydro.com/:
 *   GET https://outages.mynorthbayhydro.com/outages.php?p=1
 *   Returns "0" when no active outages, or a JSON array of active outage objects.
 *
 * Always polls North Bay Hydro directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { latLngPairsToPolygon, polygonCentroid } from '../utils/geo.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const NORTHBAY_URL = 'https://outages.mynorthbayhydro.com/outages.php';
/** North Bay, ON WGS84 bounds */
const NORTHBAY_BBOX: [number, number, number, number] = [46.15, -79.75, 46.5, -79.1];
const NORTHBAY_CENTER = { lat: 46.3091, lng: -79.4608 };

interface NorthBayRow {
  myid?: string | number;
  id?: string | number;
  cust?: string | number;
  customers?: string | number;
  cause?: string;
  status?: string;
  area?: string;
  location?: string;
  etr?: string;
  start?: string;
  lat?: string | number;
  lng?: string | number;
}

export class NorthBayHydroAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-on-northbay',
    utility_name: 'North Bay Hydro',
    country: 'CA',
    region: 'CA-ON',
    source_platform: 'northbay-php',
    bbox: NORTHBAY_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = ((await fetchText(`${NORTHBAY_URL}?p=1`, { timeoutMs: 12_000 })) ?? '').trim();
    if (!raw || raw === '0' || raw === '[]') {
      return {
        outages: [],
        source_updated_at: ingestedAt,
        customers_served: null,
        customers_affected_reported: 0,
      outages_reported: 0,
      };
    }

    let rows: NorthBayRow[];
    try {
      const parsed = JSON.parse(raw);
      rows = Array.isArray(parsed) ? parsed : [];
    } catch {
      throw new Error(`North Bay Hydro returned unexpected payload: ${raw.slice(0, 80)}`);
    }

    const outages: NormalizedOutage[] = [];
    for (const row of rows) {
      const idRaw = String(row.myid ?? row.id ?? '');
      if (!idRaw) continue;

      let polygon: GeoPolygon | null = null;
      let location = { ...NORTHBAY_CENTER };

      if (row.lat != null && row.lng != null) {
        const lat = Number(row.lat);
        const lng = Number(row.lng);
        if (
          Number.isFinite(lat) &&
          Number.isFinite(lng) &&
          lat >= NORTHBAY_BBOX[0] &&
          lat <= NORTHBAY_BBOX[2] &&
          lng >= NORTHBAY_BBOX[1] &&
          lng <= NORTHBAY_BBOX[3]
        ) {
          location = { lat, lng };
        }
      } else {
        // Fetch polygon coordinates for this outage ID
        try {
          const polyRaw = (
            (await fetchText(`${NORTHBAY_URL}?p=0&id=${encodeURIComponent(idRaw)}`, { timeoutMs: 8_000 })) ?? ''
          ).trim();
          if (polyRaw && polyRaw !== 'doesntExist') {
            const coords = JSON.parse(polyRaw) as Array<{ lat?: number; lng?: number } | [number, number]>;
            const pairs: Array<[number, number]> = [];
            for (const pt of coords) {
              const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.lat);
              const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.lng);
              if (Number.isFinite(lat) && Number.isFinite(lng)) pairs.push([lat, lng]);
            }
            polygon = latLngPairsToPolygon(pairs);
            const c = polygonCentroid(polygon);
            if (c) location = c;
          }
        } catch {
          // Fall back to North Bay center
        }
      }

      const custNum = Number.parseInt(String(row.cust ?? row.customers ?? ''), 10);
      const causeRaw = cleanText(row.cause ?? null);
      const crewRaw = cleanText(row.status ?? null);

      outages.push({
        id: `ca-on-northbay:${stableHash(idRaw)}`,
        source_outage_id: idRaw,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'CA',
        region: 'CA-ON',
        municipality: 'North Bay',
        area: cleanText(row.area ?? row.location ?? null),
        outage_type: 'unplanned',
        customers_affected: Number.isFinite(custNum) ? Math.max(0, custNum) : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: toIsoUtc(row.start),
        etr: toIsoUtc(row.etr),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
    };
  }
}
