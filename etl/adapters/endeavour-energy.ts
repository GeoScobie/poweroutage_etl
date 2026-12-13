/**
 * Endeavour Energy (Australia — NSW) OpenDataSoft v2.1 Live Outage Adapter
 *
 * Covers Greater Western Sydney, Blue Mountains, Southern Highlands, Illawarra,
 * and the South Coast (~1.1M customers).
 * Endpoint: https://endeavourenergy.opendatasoft.com/api/explore/v2.1/catalog/datasets/outagecustomerlive/records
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
} from '../utils/normalize.ts';

interface EndeavourRecord {
  uid?: number | string | null;
  incident_id?: string | null;
  customers_affected?: number | null;
  outage_type?: string | null;
  incident_status?: string | null;
  cause?: string | null;
  outage_cause_main?: string | null;
  outage_cause_sub?: string | null;
  cityname?: string | null;
  street_name?: string | null;
  postcode?: string | null;
  start_date_time?: string | null;
  est_restore_time?: string | null;
  end_date_time?: string | null;
  updated_at?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  geom?: {
    lon?: number;
    lat?: number;
  } | null;
}

interface EndeavourResponse {
  total_count?: number;
  results?: EndeavourRecord[];
}

const ENDEAVOUR_BASE_URL =
  'https://endeavourenergy.opendatasoft.com/api/explore/v2.1/catalog/datasets/outagecustomerlive/records';
const PAGE_LIMIT = 100;
const MAX_PAGES = 10;

/**
 * Endeavour Energy timestamps are formatted like "2026-12-13 16:25" in Sydney local time
 * (AEDT UTC+11 in Oct–Apr, AEST UTC+10 in Apr–Oct). Reject 1970-01-01 sentinel values.
 */
function parseSydneyDateTime(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned || cleaned.startsWith('1970-01-01')) return null;
  const m = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, y, mo, d, h, min, sec] = m;
  const month = Number(mo);
  // Rough Sydney DST offset: UTC+11 Oct..Mar, UTC+10 Apr..Sep
  const offsetHours = month >= 10 || month <= 3 ? 11 : 10;
  const ms = Date.UTC(
    Number(y),
    month - 1,
    Number(d),
    Number(h) - offsetHours,
    Number(min),
    Number(sec ?? '0')
  );
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function titleCaseSuburb(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  return cleaned
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export class EndeavourEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'au-endeavour',
    utility_name: 'Endeavour Energy (NSW)',
    country: 'AU',
    region: 'AU-NSW',
    source_platform: 'opendatasoft-endeavour',
    bbox: [-35.6, 149.8, -33.2, 151.3],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const records: EndeavourRecord[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        where: "incident_status != 'RESTORE'",
        limit: String(PAGE_LIMIT),
        offset: String(page * PAGE_LIMIT),
      });
      const resp = await fetchJson<EndeavourResponse>(
        `${ENDEAVOUR_BASE_URL}?${params.toString()}`,
        { timeoutMs: 12_000 }
      );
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
      const statusRaw = cleanText(rec.incident_status);
      if (statusRaw && /^restor/i.test(statusRaw)) continue;

      const ref =
        cleanText(rec.incident_id) ??
        (rec.uid !== null && rec.uid !== undefined ? String(rec.uid) : null) ??
        stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const rawType = cleanText(rec.outage_type);
      const outageType: OutageType =
        rawType && /^planned/i.test(rawType) ? 'planned' : 'unplanned';

      const customers =
        typeof rec.customers_affected === 'number' && Number.isFinite(rec.customers_affected)
          ? rec.customers_affected
          : null;

      const lat = rec.geom?.lat ?? rec.latitude;
      const lng = rec.geom?.lon ?? rec.longitude;
      const location =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat !== 0 &&
        lng !== 0
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const rawCauseCandidate = [rec.outage_cause_main, rec.outage_cause_sub, rec.cause]
        .map((c) => cleanText(c))
        .find((c) => c && !/^none$/i.test(c));
      const causeRaw = rawCauseCandidate ?? null;

      const startTime = parseSydneyDateTime(rec.start_date_time);
      const etr = parseSydneyDateTime(rec.est_restore_time);
      const updatedAt = parseSydneyDateTime(rec.updated_at) ?? startTime;

      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (ms > latestMs) latestMs = ms;
      }

      const street = cleanText(rec.street_name);
      const postcode = cleanText(rec.postcode);
      const area = [street, postcode].filter(Boolean).join(' ') || null;

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: titleCaseSuburb(rec.cityname),
        area,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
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
      customers_served: 1_110_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
