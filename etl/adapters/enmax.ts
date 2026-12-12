/**
 * ENMAX Power Adapter (Calgary, Alberta, Canada)
 * Endpoint: https://outages.enmax.com/api/outage?type=current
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

const ENMAX_URL = 'https://outages.enmax.com/api/outage?type=current';
const ENMAX_TZ = 'America/Edmonton';

interface EnmaxOutage {
  incidentID?: string | number;
  incidentName?: string | null;
  areasAffected?: string | null;
  customersAffected?: number | null;
  estimatedRestoration?: string | null;
  outageStart?: string | null;
  outageCause?: string | null;
  outageType?: string | null;
  status?: string | null;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  isPlanned?: boolean;
  requestDate?: string | null;
}

function parseEnmaxTimestamp(val: string | null | undefined): string | null {
  if (!val || !val.trim()) return null;
  // ENMAX timestamps are local Calgary time without TZ offset (e.g. "2026-12-16T09:00:00")
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(val.trim())) {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return localDateTimeToIsoUtc(val.replace('T', ' ').slice(0, 19), ENMAX_TZ);
}

export class EnmaxAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-ab-enmax',
    utility_name: 'ENMAX Power',
    country: 'CA',
    region: 'CA-AB',
    source_platform: 'enmax-json',
    bbox: [50.84, -114.32, 51.22, -113.85],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const items = (await fetchJson<EnmaxOutage[]>(ENMAX_URL)) ?? [];
    const outages: NormalizedOutage[] = [];

    for (const item of items) {
      if (item.state && /closed|restored|cancel/i.test(item.state)) continue;

      const isPlanned =
        item.isPlanned === true || /planned/i.test(item.outageType ?? '');
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeRaw = cleanText(item.outageCause);
      const crewRaw = cleanText(item.status);
      const area = cleanText(item.areasAffected) ?? cleanText(item.incidentName);

      const location =
        typeof item.latitude === 'number' &&
        typeof item.longitude === 'number' &&
        Number.isFinite(item.latitude) &&
        Number.isFinite(item.longitude) &&
        (item.latitude !== 0 || item.longitude !== 0)
          ? {
              lat: Number(item.latitude.toFixed(6)),
              lng: Number(item.longitude.toFixed(6)),
            }
          : null;

      const sourceOutageId =
        item.incidentID !== undefined && item.incidentID !== null
          ? String(item.incidentID)
          : stableHash(`${item.latitude}|${item.longitude}|${item.outageStart}`);

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Calgary',
        area,
        outage_type: outageType,
        customers_affected:
          typeof item.customersAffected === 'number'
            ? item.customersAffected
            : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: parseEnmaxTimestamp(item.outageStart),
        etr: parseEnmaxTimestamp(item.estimatedRestoration),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          state: cleanText(item.state),
        },
      });
    }

    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
