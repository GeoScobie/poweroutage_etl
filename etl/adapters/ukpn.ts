/**
 * UK Power Networks (UKPN) OpenDataSoft v2.1 Live Faults Adapter
 *
 * Covers London, South East England, and East of England (~8.5M homes/businesses).
 * Endpoint: https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/records
 * License: CC BY 4.0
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
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

interface UkpnRecord {
  incidentreference?: string | null;
  powercuttype?: string | null;
  creationdatetime?: string | null;
  estimatedrestorationdate?: string | null;
  planneddate?: string | null;
  restoreddatetime?: string | null;
  nocustomeraffected?: number | null;
  noplannedcustomers?: number | null;
  postcodesaffected?: string | null;
  operatingzone?: string | null;
  incidentcategorycustomerfriendlydescription?: string | null;
  plannedincidentreason?: string | null;
  incidenttypename?: string | null;
  statusid?: number | null;
  geopoint?: {
    lon?: number;
    lat?: number;
  } | null;
}

interface UkpnResponse {
  total_count?: number;
  results?: UkpnRecord[];
}

const UKPN_BASE_URL =
  'https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/records';
const PAGE_LIMIT = 100;
const MAX_PAGES = 10;

export class UkpnAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-ukpn',
    utility_name: 'UK Power Networks',
    country: 'GB',
    region: 'GB-ENG',
    source_platform: 'opendatasoft-ukpn',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const records: UkpnRecord[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        where: 'restoreddatetime is null',
        limit: String(PAGE_LIMIT),
        offset: String(page * PAGE_LIMIT),
      });
      const resp = await fetchJson<UkpnResponse>(`${UKPN_BASE_URL}?${params.toString()}`);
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
      const ref = cleanText(rec.incidentreference) ?? stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const rawType = cleanText(rec.powercuttype);
      const outageType: OutageType =
        rawType && /planned/i.test(rawType) ? 'planned' : 'unplanned';

      const customers =
        typeof rec.nocustomeraffected === 'number' && rec.nocustomeraffected > 0
          ? rec.nocustomeraffected
          : typeof rec.noplannedcustomers === 'number' && rec.noplannedcustomers > 0
            ? rec.noplannedcustomers
            : typeof rec.nocustomeraffected === 'number'
              ? rec.nocustomeraffected
              : null;

      const lat = rec.geopoint?.lat;
      const lng = rec.geopoint?.lon;
      const location =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const causeRaw =
        cleanText(rec.plannedincidentreason) ??
        cleanText(rec.incidentcategorycustomerfriendlydescription) ??
        cleanText(rec.incidenttypename);

      const startTime = localDateTimeToIsoUtc(
        rec.creationdatetime ?? rec.planneddate,
        'Europe/London'
      );
      const etr = localDateTimeToIsoUtc(rec.estimatedrestorationdate, 'Europe/London');
      if (startTime) {
        const ms = Date.parse(startTime);
        if (ms > latestMs) latestMs = ms;
      }

      const crewRaw = outageType === 'planned' ? 'Scheduled' : 'Engineers investigating';

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(rec.operatingzone),
        area: cleanText(rec.postcodesaffected),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: startTime,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: 8_500_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
