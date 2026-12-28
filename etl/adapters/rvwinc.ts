/**
 * RVW, Inc. public outage maps. The endpoint returns a JSON array served as
 * text/html. Pins do not disclose customer counts, so those remain null.
 */
import type { AdapterExtractResult, AdapterMetadata, NormalizedOutage, OutageAdapter } from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { stableHash } from '../utils/normalize.ts';

export interface RvwIncOutageAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  suffix: string;
  bbox: [number, number, number, number];
  excludeGroups?: string[];
  method?: 'GET' | 'POST';
  /** Optional western neighboring region, for utilities crossing a state border. */
  westernRegion?: { region: string; westOfLng: number };
}

function coordinate(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

export class RvwIncOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: RvwIncOutageAdapterConfig;
  private readonly excluded: Set<string>;

  constructor(cfg: RvwIncOutageAdapterConfig) {
    this.cfg = cfg;
    this.excluded = new Set((cfg.excludeGroups ?? []).map((g) => g.trim().toLowerCase()));
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'rvwinc',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const now = new Date().toISOString();
    const url = 'https://gis.rvwinc.com/viewer/getOutageDetectionEvents' + encodeURIComponent(this.cfg.suffix);
    const text = await fetchText(url, { method: this.cfg.method ?? 'GET', timeoutMs: 15_000, retries: 1 });
    let data: unknown;
    try {
      data = JSON.parse((text ?? '').replace(/^\uFEFF/, '').trim());
    } catch {
      throw new Error('RVW Inc. returned invalid JSON for ' + this.meta.utility_id);
    }
    if (!Array.isArray(data)) {
      throw new Error('RVW Inc. response is not an array for ' + this.meta.utility_id);
    }

    const dedup = new Map<string, NormalizedOutage>();
    const [south, west, north, east] = this.cfg.bbox;
    let active = 0;
    for (const raw of data) {
      if (!raw || typeof raw !== 'object') {
        throw new Error('RVW Inc. returned an invalid event for ' + this.meta.utility_id);
      }
      const event = raw as Record<string, unknown>;
      if (typeof event.group !== 'string') {
        throw new Error('RVW Inc. event lacks a group for ' + this.meta.utility_id);
      }
      const group = event.group.trim();
      if (/maintenance/i.test(group) || this.excluded.has(group.toLowerCase())) continue;
      active++;
      if (!Array.isArray(event.coordinates) || event.coordinates.length < 2) continue;
      const lng = coordinate(event.coordinates[0]);
      const lat = coordinate(event.coordinates[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 ||
          (lat === 0 && lng === 0) || lat < south || lat > north || lng < west || lng > east) continue;

      const sourceId = stableHash(JSON.stringify([group, lng.toFixed(6), lat.toFixed(6)]));
      const id = this.meta.utility_id + ':' + sourceId;
      if (dedup.has(id)) continue;
      const western = this.cfg.westernRegion;
      dedup.set(id, {
        id,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: western && lng < western.westOfLng ? western.region : this.meta.region,
        municipality: null,
        area: null,
        outage_type: 'unplanned',
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: now,
        ingested_at: now,
        location: { lat, lng },
        polygon: null,
        metadata: { group },
      });
    }
    const outages = Array.from(dedup.values());
    if (active > 0 && outages.length === 0) {
      throw new Error('RVW Inc. returned no valid outage coordinates for ' + this.meta.utility_id);
    }
    return {
      outages,
      customers_served: null,
      customers_affected_reported: outages.length === 0 ? 0 : null,
      outages_reported: outages.length,
      source_updated_at: now,
    };
  }
}
