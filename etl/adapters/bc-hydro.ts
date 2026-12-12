/**
 * BC Hydro Adapter (British Columbia, Canada)
 * Endpoint: https://www.bchydro.com/power-outages/app/outages-map-data.json
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { flatLngLatArrayToPolygon } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  toIsoUtc,
} from '../utils/normalize.ts';

interface BcHydroRecord {
  id: number;
  gisId?: number;
  municipality?: string;
  area?: string;
  regionName?: string;
  cause?: string;
  numCustomersOut?: number;
  crewStatus?: string;
  crewStatusDescription?: string;
  crewStatusNote?: string;
  dateOff?: number | null;
  dateOn?: number | null;
  crewEtr?: number | null;
  crewEta?: number | null;
  lastUpdated?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  polygon?: number[] | null;
}

const BC_HYDRO_URL =
  'https://www.bchydro.com/power-outages/app/outages-map-data.json';

export class BcHydroAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-bc-bchydro',
    utility_name: 'BC Hydro',
    country: 'CA',
    region: 'CA-BC',
    source_platform: 'bchydro-json',
    bbox: [48.2, -139.1, 60.0, -114.0],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const records = (await fetchJson<BcHydroRecord[]>(BC_HYDRO_URL)) ?? [];

    let latestUpdatedMs = 0;
    const outages: NormalizedOutage[] = [];

    for (const r of records) {
      // Skip already-restored historical entries if present
      if (r.dateOn && r.dateOn > 0 && r.dateOn <= Date.now()) continue;

      const updatedIso = toIsoUtc(r.lastUpdated);
      if (r.lastUpdated && r.lastUpdated > latestUpdatedMs) {
        latestUpdatedMs = r.lastUpdated;
      }

      const causeRaw = cleanText(r.cause);
      const crewRaw = cleanText(r.crewStatusDescription) ?? cleanText(r.crewStatus);
      const outageType: OutageType = /planned|scheduled/i.test(causeRaw ?? '')
        ? 'planned'
        : 'unplanned';

      const location =
        typeof r.latitude === 'number' &&
        typeof r.longitude === 'number' &&
        Number.isFinite(r.latitude) &&
        Number.isFinite(r.longitude)
          ? { lat: Number(r.latitude.toFixed(6)), lng: Number(r.longitude.toFixed(6)) }
          : null;

      const polygon = r.polygon ? flatLngLatArrayToPolygon(r.polygon) : null;
      const sourceOutageId = String(r.id);

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(r.municipality),
        area: cleanText(r.area),
        outage_type: outageType,
        customers_affected:
          typeof r.numCustomersOut === 'number' ? r.numCustomersOut : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: toIsoUtc(r.dateOff),
        etr: toIsoUtc(r.crewEtr),
        source_updated_at: updatedIso,
        ingested_at: ingestedAt,
        location,
        polygon,
        metadata: {
          sub_region: cleanText(r.regionName),
          crew_eta: toIsoUtc(r.crewEta),
          crew_note: cleanText(r.crewStatusNote),
        },
      });
    }

    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at:
        latestUpdatedMs > 0 ? new Date(latestUpdatedMs).toISOString() : null,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
