/**
 * MidAmerican Energy Outage Adapter (IA / IL / SD / NE)
 *
 * Official public JSON POST API (no auth):
 *   POST https://www.midamericanenergy.com/outagewatch/api/Incident/GetIncidentOutageData/
 *
 * Direct utility API only. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { normalizeCause, normalizeCrewStatus, stableHash } from '../utils/normalize.ts';

const MIDAMERICAN_URL =
  'https://www.midamericanenergy.com/outagewatch/api/Incident/GetIncidentOutageData/';

interface MidAmericanIncident {
  IncidentID?: string | number | null;
  Latitude?: number | string | null;
  Longitude?: number | string | null;
  Downstream?: number | null;
  StatusCd?: string | null;
  FacJobStatusCd?: string | null;
  LocationCause?: string | null;
  CreateDatetime?: string | null;
  ETR?: string | null;
  METRO_AREA?: string | null;
}

export class MidAmericanAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-ia-midamerican',
    utility_name: 'MidAmerican Energy',
    country: 'US',
    region: 'US-IA',
    source_platform: 'midamerican-json',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const incidents = await fetchJson<MidAmericanIncident[]>(MIDAMERICAN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: '{}',
      timeoutMs: 15_000,
      retries: 2,
    });

    const list = Array.isArray(incidents) ? incidents : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const inc of list) {
      const lat = Number(inc.Latitude);
      const lng = Number(inc.Longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        continue;
      }

      const customers = Math.max(0, Math.round(Number(inc.Downstream ?? 0) || 0));
      totalCustomers += customers;

      const rawCause = inc.LocationCause ? String(inc.LocationCause).trim() : null;
      const isPlanned = Boolean(rawCause && /planned|scheduled|maintenance/i.test(rawCause));
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeCategory = isPlanned ? 'planned_maintenance' : normalizeCause(rawCause);

      const sourceId =
        inc.IncidentID != null && String(inc.IncidentID).trim() !== ''
          ? String(inc.IncidentID).trim()
          : stableHash(`us-ia-midamerican:${lat.toFixed(5)}:${lng.toFixed(5)}:${inc.CreateDatetime || ''}`);

      const statusRaw = (inc.StatusCd || inc.FacJobStatusCd || '').trim() || null;
      const metro = inc.METRO_AREA ? String(inc.METRO_AREA).trim() : null;

      outages.push({
        id: `us-ia-midamerican:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: 'us-ia-midamerican',
        utility_name: 'MidAmerican Energy',
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-IA',
        municipality: metro,
        area: metro,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: causeCategory,
        cause_raw: rawCause,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
