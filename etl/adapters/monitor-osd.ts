/**
 * Poland — Monitor OSD Multi-DSO Aggregator Adapter
 *
 * Aggregates PGE, TAURON, ENERGA, ENEA, and Stoen power outages across Poland.
 * Endpoint: https://monitor-osd.bieda.it/api/v1/map
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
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

interface MonitorOsdCoordinate {
  latitude?: number;
  longitude?: number;
}

interface MonitorOsdEvent {
  event_id?: string | null;
  operator?: string | null;
  type?: string | null;
  city?: string | null;
  configured_name?: string | null;
  description?: string | null;
  start_at?: string | null;
  stop_at?: string | null;
  coordinates?: MonitorOsdCoordinate[] | null;
  object_latitude?: number | null;
  object_longitude?: number | null;
}

interface MonitorOsdMapResponse {
  data_updated_at?: string | null;
  events?: MonitorOsdEvent[];
}

const MONITOR_OSD_URL = 'https://monitor-osd.bieda.it/api/v1/map';

export class MonitorOsdPolandAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'pl-monitor-osd',
    utility_name: 'Monitor OSD Polska (PGE / TAURON / ENERGA / ENEA / Stoen)',
    country: 'PL',
    region: 'PL-ALL',
    source_platform: 'monitor-osd-api',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const resp = await fetchJson<MonitorOsdMapResponse>(MONITOR_OSD_URL, {
      timeoutMs: 18_000,
    });
    const events = Array.isArray(resp?.events) ? resp.events : [];
    const updatedIso = toIsoUtc(resp?.data_updated_at) ?? ingestedAt;

    const dedup = new Map<string, NormalizedOutage>();

    for (const ev of events) {
      const sourceOutageId = cleanText(ev.event_id) ?? stableHash(JSON.stringify(ev));
      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      if (dedup.has(id)) continue;

      const rawType = cleanText(ev.type);
      const outageType: OutageType =
        rawType && /plan|scheduled|wyłączenie planowane/i.test(rawType)
          ? 'planned'
          : 'unplanned';

      let location: GeoPoint | null = null;
      const coords = Array.isArray(ev.coordinates)
        ? ev.coordinates.filter(
            (c) =>
              typeof c?.latitude === 'number' &&
              typeof c?.longitude === 'number' &&
              Number.isFinite(c.latitude) &&
              Number.isFinite(c.longitude)
          )
        : [];

      if (coords.length > 0) {
        const sumLat = coords.reduce((acc, c) => acc + (c.latitude ?? 0), 0);
        const sumLng = coords.reduce((acc, c) => acc + (c.longitude ?? 0), 0);
        location = {
          lat: Number((sumLat / coords.length).toFixed(6)),
          lng: Number((sumLng / coords.length).toFixed(6)),
        };
      } else if (
        typeof ev.object_latitude === 'number' &&
        typeof ev.object_longitude === 'number' &&
        Number.isFinite(ev.object_latitude) &&
        Number.isFinite(ev.object_longitude)
      ) {
        location = {
          lat: Number(ev.object_latitude.toFixed(6)),
          lng: Number(ev.object_longitude.toFixed(6)),
        };
      }

      const operator = cleanText(ev.operator);
      const desc = cleanText(ev.description);
      const configuredName = cleanText(ev.configured_name);
      const area =
        [operator ? operator.toUpperCase() : null, configuredName, desc]
          .filter(Boolean)
          .join(' — ') || null;

      const causeRaw = rawType ?? (outageType === 'planned' ? 'Planned outage' : 'Unplanned fault');

      dedup.set(id, {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: operator
          ? `Monitor OSD Polska (${operator.toUpperCase()})`
          : this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(ev.city),
        area: area ? area.slice(0, 240) : null,
        outage_type: outageType,
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(outageType === 'planned' ? 'Scheduled' : null),
        crew_status_raw: outageType === 'planned' ? 'Scheduled' : null,
        start_time: toIsoUtc(ev.start_at),
        etr: toIsoUtc(ev.stop_at),
        source_updated_at: updatedIso,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());

    return {
      source_updated_at: updatedIso,
      customers_served: 17_000_000,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
