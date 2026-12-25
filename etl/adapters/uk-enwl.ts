/**
 * SP Electricity North West (ENWL) Public Fault List Adapter
 *
 * Covers North West England — Greater Manchester, Lancashire, and Cumbria (~2.4M customers).
 * Endpoint: https://www.enwl.co.uk/api/power-outages/search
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

interface EnwlItem {
  FaultLabel?: string | null;
  Type?: string | null;
  AdditionalFaultInfo?: string | null;
  faultNumber?: string | null;
  date?: string | null;
  region?: string | null;
  faultType?: string | null;
  faultStatus?: string | null;
  consumersOff?: number | null;
  estimatedTimeOfRestoration?: string | null;
  estimatedTimeOfRestorationMajority?: string | null;
  information?: string | null;
  actualTimeOfRestoration?: string | null;
  outageCentrePoint?: {
    lat?: number | null;
    lng?: number | null;
  } | null;
  AffectedPostcodes?: string | null;
}

interface EnwlSearchResponse {
  ResultType?: string | null;
  Items?: EnwlItem[] | null;
  TotalResults?: number | null;
}

const ENWL_SEARCH_URL = 'https://www.enwl.co.uk/api/power-outages/search';
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

function isResolvedEnwlItem(item: EnwlItem): boolean {
  if (cleanText(item.actualTimeOfRestoration)) return true;
  const combined = `${item.Type ?? ''} ${item.faultType ?? ''} ${item.FaultLabel ?? ''} ${item.faultStatus ?? ''}`;
  return /\b(resolved|restored|cancelled|canceled|closed)\b/i.test(combined);
}

export class UkEnwlAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-enwl',
    utility_name: 'SP Electricity North West',
    country: 'GB',
    region: 'GB-ENG',
    source_platform: 'enwl-faultlist',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const items: EnwlItem[] = [];

    for (let page = 1; page <= MAX_PAGES; page++) {
      const params = new URLSearchParams({
        pageSize: String(PAGE_SIZE),
        pageNumber: String(page),
        includeCurrent: 'true',
        includeResolved: 'false',
        includeTodaysPlanned: 'true',
        includeFuturePlanned: 'false',
        includeCancelledPlanned: 'false',
      });
      const resp = await fetchJson<EnwlSearchResponse>(`${ENWL_SEARCH_URL}?${params.toString()}`, {
        headers: {
          Accept: 'application/json',
          Referer:
            'https://www.enwl.co.uk/power-cuts/power-cuts-power-cuts-live-power-cut-information-fault-list/fault-list/',
        },
        timeoutMs: 15_000,
      });

      const batch = Array.isArray(resp?.Items) ? resp.Items : [];
      items.push(...batch);

      const total = typeof resp?.TotalResults === 'number' ? resp.TotalResults : batch.length;
      if (items.length >= total || batch.length < PAGE_SIZE) {
        break;
      }
    }

    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const item of items) {
      if (isResolvedEnwlItem(item)) continue;

      const ref = cleanText(item.faultNumber) ?? stableHash(JSON.stringify(item));
      const id = `${this.meta.utility_id}:${ref.replace(/\s+/g, '-')}`;
      if (dedup.has(id)) continue;

      const typeStr = `${item.Type ?? ''} ${item.faultType ?? ''} ${item.FaultLabel ?? ''}`;
      const outageType: OutageType = /planned/i.test(typeStr) ? 'planned' : 'unplanned';

      const lat = item.outageCentrePoint?.lat;
      const lng = item.outageCentrePoint?.lng;
      const location =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        (lat !== 0 || lng !== 0)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const customers =
        typeof item.consumersOff === 'number' && Number.isFinite(item.consumersOff) && item.consumersOff >= 0
          ? item.consumersOff
          : null;

      const startTime = localDateTimeToIsoUtc(item.date, 'Europe/London');
      const etr = localDateTimeToIsoUtc(
        item.estimatedTimeOfRestoration ?? item.estimatedTimeOfRestorationMajority,
        'Europe/London'
      );

      if (startTime) {
        const ms = Date.parse(startTime);
        if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
      }

      const causeRaw = cleanText(item.AdditionalFaultInfo) ?? cleanText(item.information);
      const crewRaw = cleanText(item.faultStatus) ?? (outageType === 'planned' ? 'Scheduled' : null);

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(item.region),
        area: cleanText(item.AffectedPostcodes),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: customers === null,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: startTime ?? ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: 2_400_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
