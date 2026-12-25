/**
 * Reusable PacifiCorp Outage Adapter (Rocky Mountain Power & Pacific Power)
 *
 * Official public JSON feeds (no auth):
 *   - Rocky Mountain Power: https://www.rockymountainpower.net/etc/pcorp/datafiles/outagemap/map{UT|WY|ID}.json
 *   - Pacific Power:        https://www.pacificpower.net/etc/pcorp/datafiles/outagemap/map{OR|WA|CA}.json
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

export type PacifiCorpBrand = 'rmp' | 'pacificpower';
export type PacifiCorpState = 'UT' | 'WY' | 'ID' | 'OR' | 'WA' | 'CA';

export interface PacifiCorpAdapterConfig {
  utility_id: string;
  utility_name: string;
  region: string;
  brand: PacifiCorpBrand;
  stateCode: PacifiCorpState;
}

interface PacifiCorpOutageItem {
  icon?: string | null;
  longitude?: number | string | null;
  latitude?: number | string | null;
  etr?: string | null;
  outCount?: number | null;
  custOut?: number | null;
  cause?: string | null;
  crewStatus?: string | null;
  reported?: string | null;
  zip?: string | null;
  city?: string | null;
}

interface PacifiCorpMapResponse {
  count?: number;
  totalState?: number;
  last_upd?: string;
  outages?: PacifiCorpOutageItem[];
}

export class PacifiCorpAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: PacifiCorpAdapterConfig;
  private readonly feedUrl: string;

  constructor(cfg: PacifiCorpAdapterConfig) {
    this.cfg = cfg;
    const host =
      cfg.brand === 'rmp'
        ? 'https://www.rockymountainpower.net'
        : 'https://www.pacificpower.net';
    this.feedUrl = `${host}/etc/pcorp/datafiles/outagemap/map${cfg.stateCode}.json`;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      source_platform: 'pacificorp-json',
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<PacifiCorpMapResponse>(this.feedUrl, {
      timeoutMs: 15_000,
      retries: 2,
    });

    const items = Array.isArray(data?.outages) ? data.outages : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of items) {
      const lat = Number(item.latitude);
      const lng = Number(item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        continue;
      }

      const customers = Math.max(0, Math.round(Number(item.custOut ?? 0) || 0));
      totalCustomers += customers;

      const rawCause = item.cause ? String(item.cause).trim() : null;
      const isPlanned = /planned|scheduled|maintenance/i.test(
        `${item.icon || ''} ${rawCause || ''}`
      );
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeCategory = isPlanned ? 'planned_maintenance' : normalizeCause(rawCause);
      const crewRaw = item.crewStatus ? String(item.crewStatus).trim() : null;

      const sourceId = stableHash(
        `${this.cfg.utility_id}:${lat.toFixed(4)}:${lng.toFixed(4)}:${item.zip || ''}:${item.reported || ''}`
      );

      outages.push({
        id: `${this.cfg.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: this.cfg.region,
        municipality: item.city ? String(item.city).trim() : null,
        area: item.zip ? `ZIP ${String(item.zip).trim()}` : null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: causeCategory,
        cause_raw: rawCause,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    const authoritativeTotal =
      typeof data?.totalState === 'number' && Number.isFinite(data.totalState) && data.totalState > totalCustomers
        ? Math.round(data.totalState)
        : totalCustomers;

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: authoritativeTotal,
      outages_reported: outages.length,
      outages,
    };
  }
}
