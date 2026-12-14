/**
 * CenterPoint Energy (Texas) Outage Adapter
 *
 * Official public DataCapable cache endpoint (no auth):
 *   GET https://centerpoint.datacapable.com/datacapable/v2/cache/p/centerpoint/r/texas/map/events
 *
 * Returns array of events with nested location {latitude, longitude, city, county, zip},
 * customersAffected / numPeople, startTime (unix ms), etrTime, status, cause.
 * Native coordinates — no geocoding required.
 * Always poll the official source. No aggregators. powercut.io excluded.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { toIsoUtc, cleanText, normalizeCause, normalizeCrewStatus } from '../utils/normalize.ts';

const CENTERPOINT_URL =
  'https://centerpoint.datacapable.com/datacapable/v2/cache/p/centerpoint/r/texas/map/events';

interface CenterPointEvent {
  id?: number | string | null;
  startTime?: number | null;
  lastUpdatedTime?: number | null;
  etrTime?: number | null;
  numPeople?: number | null;
  customersAffected?: number | null;
  status?: string | null;
  identifier?: string | null;
  outageID?: string | null;
  cause?: string | null;
  location?: {
    latitude?: number | null;
    longitude?: number | null;
    city?: string | null;
    county?: string | null;
    zip?: string | null;
    service?: string | null;
  } | null;
}

export class TxCenterPointAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'tx-centerpoint',
    utility_name: 'CenterPoint Energy',
    country: 'US',
    region: 'US-TX',
    source_platform: 'datacapable-json',
    bbox: [28.5, -97.5, 30.8, -94.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const res = await fetch(CENTERPOINT_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DisasterDB/1.0; +https://disasterdb.com)',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new Error(`CenterPoint HTTP ${res.status} ${res.statusText}`);
    }

    const events = (await res.json()) as CenterPointEvent[];
    if (!Array.isArray(events)) {
      throw new Error('CenterPoint response was not an array');
    }

    const outages: NormalizedOutage[] = [];

    for (const e of events) {
      const rawId = e.outageID || e.identifier || (e.id != null ? String(e.id) : null);
      if (!rawId) continue;

      const lat = e.location?.latitude;
      const lng = e.location?.longitude;
      if (typeof lat !== 'number' || typeof lng !== 'number') continue;

      const customers = e.customersAffected ?? e.numPeople ?? 0;
      if (customers <= 0) continue;

      const causeRaw = cleanText(e.cause);
      const statusRaw = cleanText(e.status);
      const outageType: OutageType =
        (causeRaw?.toLowerCase().includes('planned') || statusRaw?.toLowerCase().includes('planned'))
          ? 'planned'
          : 'unplanned';

      outages.push({
        id: `${this.meta.utility_id}:${rawId}`,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(e.location?.city),
        area: cleanText(e.location?.county),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: e.startTime ? toIsoUtc(new Date(e.startTime).toISOString()) : null,
        etr: e.etrTime ? toIsoUtc(new Date(e.etrTime).toISOString()) : null,
        source_updated_at: e.lastUpdatedTime ? toIsoUtc(new Date(e.lastUpdatedTime).toISOString()) : ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    const totalCustomers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
      county_areas: [],
    };
  }
}
