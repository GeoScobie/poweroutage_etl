/**
 * Reusable WEC Energy Group Outage Adapter (We Energies & Wisconsin Public Service)
 *
 * Official public JSON feeds (no auth):
 *   - We Energies:               https://www.we-energies.com/outagesummary/view/OutageEventJSON
 *   - Wisconsin Public Service:  https://www.wisconsinpublicservice.com/outagesummary/view/OutageEventJSON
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

export interface WecEnergyAdapterConfig {
  utility_id: string;
  utility_name: string;
  region: string;
  feedUrl: string;
}

interface WecSlice {
  AffectedCusts?: number | null;
  City?: string | null;
  County?: string | null;
  Zip?: string | null;
}

interface WecOutageEvent {
  Latitude?: number | null;
  Longitude?: number | null;
  OffTime?: string | null;
  ETR?: string | null;
  CrewStatus?: string | null;
  Cause?: string | null;
  LastUpdated?: string | null;
  Slices?: WecSlice[] | null;
}

function titleCase(s: string | null | undefined): string | null {
  if (!s) return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[a-z]/g, (c) => c.toUpperCase());
}

export class WecEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: WecEnergyAdapterConfig;

  constructor(cfg: WecEnergyAdapterConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      source_platform: 'wec-energy-json',
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const events = await fetchJson<WecOutageEvent[]>(this.cfg.feedUrl, {
      timeoutMs: 15_000,
      retries: 2,
    });

    const list = Array.isArray(events) ? events : [];
    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const ev of list) {
      const lat = Number(ev.Latitude);
      const lng = Number(ev.Longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        continue;
      }

      const slices = Array.isArray(ev.Slices) ? ev.Slices : [];
      let customers = 0;
      let primaryCity: string | null = null;
      let primaryCounty: string | null = null;
      let maxSliceCust = -1;

      for (const sl of slices) {
        const c = Math.max(0, Math.round(Number(sl?.AffectedCusts ?? 0) || 0));
        customers += c;
        if (c > maxSliceCust) {
          maxSliceCust = c;
          primaryCity = titleCase(sl?.City);
          primaryCounty = titleCase(sl?.County);
        }
      }
      totalCustomers += customers;

      const rawCause = ev.Cause ? String(ev.Cause).trim() : null;
      const isPlanned = Boolean(rawCause && /planned|scheduled|maintenance/i.test(rawCause));
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeCategory = isPlanned ? 'planned_maintenance' : normalizeCause(rawCause);
      const crewRaw = ev.CrewStatus ? String(ev.CrewStatus).trim() : null;

      const sourceId = stableHash(
        `${this.cfg.utility_id}:${lat.toFixed(5)}:${lng.toFixed(5)}:${ev.OffTime || ''}`
      );

      outages.push({
        id: `${this.cfg.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: this.cfg.region,
        municipality: primaryCity,
        area: primaryCounty,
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

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
