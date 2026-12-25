/**
 * FortisOntario / Canadian Niagara Power — Direct JSON Outage Adapter
 *
 * Official public JSON feeds powering https://outagemap.cnpower.com/:
 *   GET https://outagemap.cnpower.com/data/outages.json
 *   GET https://outagemap.cnpower.com/data/plannedOutages.json
 *   GET https://outagemap.cnpower.com/data/outageSummary.json
 *
 * Always polls Canadian Niagara Power directly. No aggregators.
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

const CNP_OUTAGES_URL = 'https://outagemap.cnpower.com/data/outages.json';
const CNP_PLANNED_URL = 'https://outagemap.cnpower.com/data/plannedOutages.json';
const CNP_SUMMARY_URL = 'https://outagemap.cnpower.com/data/outageSummary.json';
/** Southern & Eastern Ontario service territories (Niagara, Cornwall, Gananoque, Algoma) */
const CNP_BBOX: [number, number, number, number] = [42.5, -85.2, 47.0, -74.3];

interface CnpOutage {
  outageRecID?: string;
  outageName?: string;
  outagePoint?: { lat?: number; lng?: number } | null;
  outageStartTime?: string | null;
  estimatedTimeOfRestoral?: string | null;
  outageEndTime?: string | null;
  cause?: string | null;
  crewAssigned?: boolean;
  customersOutNow?: number | null;
  customersOutInitially?: number | null;
  streetsAffected?: string | null;
  isPlanned?: boolean;
  outageModifiedTime?: string | null;
  outageWorkStatus?: string | null;
}

interface CnpSummary {
  customersOutNow?: number | null;
  customersServed?: number | null;
  updateTime?: string | null;
}

export class FortisOntarioAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-on-fortisontario',
    utility_name: 'FortisOntario (Canadian Niagara Power)',
    country: 'CA',
    region: 'CA-ON',
    source_platform: 'fortisontario-json',
    bbox: CNP_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [activeRaw, plannedRaw, summary] = await Promise.all([
      fetchJson<CnpOutage[]>(CNP_OUTAGES_URL, { timeoutMs: 12_000 }),
      fetchJson<CnpOutage[]>(CNP_PLANNED_URL, { timeoutMs: 12_000 }).catch(() => [] as CnpOutage[]),
      fetchJson<CnpSummary>(CNP_SUMMARY_URL, { timeoutMs: 12_000 }).catch(() => null),
    ]);

    if (!Array.isArray(activeRaw)) {
      throw new Error('FortisOntario outages.json returned non-array response');
    }

    const sourceUpdatedAt = toIsoUtc(summary?.updateTime) ?? ingestedAt;
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();

    const ingest = (rows: CnpOutage[], defaultType: OutageType) => {
      for (const row of rows) {
        if (!row || row.outageEndTime) continue;
        const lat = row.outagePoint?.lat;
        const lng = row.outagePoint?.lng;
        if (
          typeof lat !== 'number' ||
          typeof lng !== 'number' ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < CNP_BBOX[0] ||
          lat > CNP_BBOX[2] ||
          lng < CNP_BBOX[1] ||
          lng > CNP_BBOX[3]
        ) {
          continue;
        }

        const recId = row.outageRecID ?? `${lat.toFixed(4)},${lng.toFixed(4)}`;
        if (seen.has(recId)) continue;
        seen.add(recId);

        const outageType: OutageType = row.isPlanned ? 'planned' : defaultType;
        const customers =
          typeof row.customersOutNow === 'number' && Number.isFinite(row.customersOutNow)
            ? Math.max(0, Math.round(row.customersOutNow))
            : null;
        const causeRaw = cleanText(row.cause ?? null);
        const crewRaw = cleanText(
          row.outageWorkStatus || (row.crewAssigned ? 'Crew Assigned' : null),
        );

        outages.push({
          id: `ca-on-fortisontario:${stableHash(recId)}`,
          source_outage_id: recId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'CA',
          region: 'CA-ON',
          municipality: null,
          area: cleanText(row.streetsAffected ?? row.outageName ?? null),
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: false,
          cause_category: outageType === 'planned' ? 'planned_maintenance' : normalizeCause(causeRaw),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(row.outageStartTime),
          etr: toIsoUtc(row.estimatedTimeOfRestoral),
          source_updated_at: toIsoUtc(row.outageModifiedTime) ?? sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: { lat, lng },
          polygon: null,
        });
      }
    };

    ingest(activeRaw, 'unplanned');
    if (Array.isArray(plannedRaw)) ingest(plannedRaw, 'planned');

    return {
      outages,
      source_updated_at: sourceUpdatedAt,
      customers_served:
        typeof summary?.customersServed === 'number' ? summary.customersServed : null,
      customers_affected_reported:
        typeof summary?.customersOutNow === 'number' ? summary.customersOutNow : null,
      outages_reported: null,
    };
  }
}
