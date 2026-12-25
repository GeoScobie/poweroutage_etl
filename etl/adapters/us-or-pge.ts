/**
 * Portland General Electric (Oregon) — Direct GraphQL Outage Adapter
 *
 * Official public GraphQL endpoint powering https://portlandgeneral.com/outages:
 *   POST https://api.portlandgeneral.com/pge-graphql
 *   query getAllOutageEvents { getAllOutageEvents }
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

const PGE_GRAPHQL_URL = 'https://api.portlandgeneral.com/pge-graphql';
const PGE_OR_BBOX: [number, number, number, number] = [44.3, -124.0, 46.2, -121.4];

interface PgeOutageEvent {
  eventId?: string | number;
  lat?: string | number;
  long?: string | number;
  totalCustomersImpacted?: number;
  adjustedCustomerCount?: number;
}

interface PgeGraphQlResponse {
  data?: {
    getAllOutageEvents?: {
      events?: PgeOutageEvent[];
    };
  };
}

export class PortlandGeneralAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-or-pge',
    utility_name: 'Portland General Electric',
    country: 'US',
    region: 'US-OR',
    source_platform: 'pge-or-graphql',
    bbox: PGE_OR_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    let data: PgeGraphQlResponse;
    try {
      const resp = await fetch(PGE_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'PowerOutageMap-ETL/1.0 (+https://poweroutagemap.live)',
        },
        body: JSON.stringify({
          operationName: 'getAllOutageEvents',
          variables: {},
          query: 'query getAllOutageEvents { getAllOutageEvents }',
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`Portland General GraphQL HTTP ${resp.status}`);
      }
      data = (await resp.json()) as PgeGraphQlResponse;
    } finally {
      clearTimeout(timer);
    }

    const events = Array.isArray(data?.data?.getAllOutageEvents?.events)
      ? data.data.getAllOutageEvents.events
      : [];

    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const ev of events) {
      const lat = typeof ev.lat === 'number' ? ev.lat : Number.parseFloat(String(ev.lat ?? ''));
      const lng = typeof ev.long === 'number' ? ev.long : Number.parseFloat(String(ev.long ?? ''));
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < PGE_OR_BBOX[0] ||
        lat > PGE_OR_BBOX[2] ||
        lng < PGE_OR_BBOX[1] ||
        lng > PGE_OR_BBOX[3]
      ) {
        continue;
      }

      const customers = Math.max(
        1,
        Number(ev.totalCustomersImpacted ?? ev.adjustedCustomerCount) || 1,
      );
      totalCustomers += customers;
      const sourceId = cleanText(ev.eventId != null ? String(ev.eventId) : null) ?? `${lat.toFixed(5)},${lng.toFixed(5)}`;

      outages.push({
        id: `us-or-pge:${stableHash(sourceId)}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-OR',
        municipality: null,
        area: null,
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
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
      customers_served: 922_478,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
