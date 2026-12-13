/**
 * Northern Powergrid (UK) OpenDataSoft v2.1 Live Power Cuts Adapter
 *
 * Covers North East England, Yorkshire, and northern Lincolnshire (~3.9M customers).
 * Endpoint: https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/records
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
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

interface NpgRecord {
  reference?: string | null;
  incidentid?: string | null;
  totalconfirmedpowercut?: number | null;
  totalpredictedpowercut?: number | null;
  powercutcategory?: string | null;
  estimatedtimetillresolution?: string | null;
  loggedtime?: string | null;
  updatedate?: string | null;
  natureofoutage?: string | null;
  type?: string | null;
  reason?: string | null;
  customerstagesequencemessage?: string | null;
  postcode?: string[] | string | null;
  area?: string | null;
  lat?: number | null;
  lng?: number | null;
  geopoint?: {
    lon?: number;
    lat?: number;
  } | null;
}

interface NpgResponse {
  total_count?: number;
  results?: NpgRecord[];
}

const NPG_BASE_URL =
  'https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/records';
const PAGE_LIMIT = 100;
const MAX_PAGES = 10;

export class NorthernPowergridAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-npg',
    utility_name: 'Northern Powergrid',
    country: 'GB',
    region: 'GB-ENG',
    source_platform: 'opendatasoft-npg',
    bbox: [53.1, -2.7, 55.85, 0.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const records: NpgRecord[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        offset: String(page * PAGE_LIMIT),
      });
      const resp = await fetchJson<NpgResponse>(`${NPG_BASE_URL}?${params.toString()}`, {
        timeoutMs: 12_000,
      });
      const batch = Array.isArray(resp?.results) ? resp.results : [];
      records.push(...batch);

      const total = typeof resp?.total_count === 'number' ? resp.total_count : batch.length;
      if (records.length >= total || batch.length < PAGE_LIMIT) {
        break;
      }
    }

    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const rec of records) {
      const ref =
        cleanText(rec.reference) ??
        cleanText(rec.incidentid) ??
        stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const nature = cleanText(rec.natureofoutage);
      const outageType: OutageType =
        nature && /planned/i.test(nature) ? 'planned' : 'unplanned';

      const confirmed =
        typeof rec.totalconfirmedpowercut === 'number' && rec.totalconfirmedpowercut >= 0
          ? rec.totalconfirmedpowercut
          : 0;
      const predicted =
        typeof rec.totalpredictedpowercut === 'number' && rec.totalpredictedpowercut >= 0
          ? rec.totalpredictedpowercut
          : 0;
      const customers = confirmed > 0 ? confirmed : predicted > 0 ? predicted : confirmed;

      const lat = rec.geopoint?.lat ?? rec.lat;
      const lng = rec.geopoint?.lon ?? rec.lng;
      const location =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat !== 0 &&
        lng !== 0
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const postcodes = Array.isArray(rec.postcode)
        ? rec.postcode.map((p) => cleanText(p)).filter(Boolean).join(', ')
        : cleanText(rec.postcode);

      const causeRaw =
        cleanText(rec.powercutcategory) ??
        nature ??
        cleanText(rec.reason);
      const crewRaw = cleanText(rec.customerstagesequencemessage);

      const startTime = toIsoUtc(rec.loggedtime);
      const etr = toIsoUtc(rec.estimatedtimetillresolution);
      const updatedAt = toIsoUtc(rec.updatedate) ?? startTime;

      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (ms > latestMs) latestMs = ms;
      }

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(rec.area),
        area: postcodes || cleanText(rec.area),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: updatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: 3_900_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
