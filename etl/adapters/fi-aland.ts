/**
 * Ålands Elandelslag (ÅEA) Direct Outage Map Adapter
 *
 * Autonomous Åland Islands rural/archipelago electric cooperative (~13.7k customers).
 * Direct public Blazor API: https://wa2.el.ax/outagev2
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
import { cleanText, normalizeCause, stableHash, toIsoUtc } from '../utils/normalize.ts';

interface AlandOutageItem {
  id?: string | number | null;
  name?: string | null;
  description?: string | null;
  status?: string | null;
  totalCount?: number | null;
  totalcount?: number | null;
  count?: number | null;
  isPlanned?: boolean | number | null;
  isplanned?: boolean | number | null;
  startTime?: string | null;
  starttime?: string | null;
  estimatedEndTime?: string | null;
  estimatedendtime?: string | null;
  latitude?: number | null;
  lat?: number | null;
  longitude?: number | null;
  lon?: number | null;
  lng?: number | null;
}

interface AlandOutageResponse {
  outages?: AlandOutageItem[] | null;
  info?: string | null;
  lastChange?: string | null;
  faultCount?: number | null;
  planCount?: number | null;
  updateInterval?: number | null;
}

const ALAND_OUTAGE_URL = 'https://wa2.el.ax/outagev2';
const ALAND_FALLBACK_CENTER: GeoPoint = { lat: 60.21, lng: 20.15 };

function isValidAlandCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 59.5 &&
    lat <= 61.0 &&
    lng >= 19.0 &&
    lng <= 21.5
  );
}

export class FiAlandAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'fi-aland',
    utility_name: 'Ålands Elandelslag',
    country: 'FI',
    region: 'FI-ALL',
    source_platform: 'aland-outagev2',
    bbox: [59.8, 19.2, 60.6, 21.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();
    const data = await fetchJson<AlandOutageResponse>(ALAND_OUTAGE_URL, {
      timeoutMs: 20_000,
      retries: 2,
      headers: {
        Accept: 'application/json',
        Origin: 'https://www.el.ax',
        Referer: 'https://www.el.ax/elnat/avbrottsinformation',
      },
    });

    const sourceUpdatedAt = toIsoUtc(data?.lastChange ?? null) ?? ingestedAt;
    const rawOutages = Array.isArray(data?.outages) ? data.outages : [];
    const outages: NormalizedOutage[] = [];
    let sumCustomers = 0;

    for (const item of rawOutages) {
      const plannedRaw = item.isPlanned ?? item.isplanned;
      const isPlanned = plannedRaw === true || plannedRaw === 1;
      const startTime = toIsoUtc(item.startTime ?? item.starttime ?? null);

      // Skip future scheduled maintenance that has not started yet
      if (isPlanned && startTime) {
        const startMs = Date.parse(startTime);
        if (Number.isFinite(startMs) && startMs > nowMs + 5 * 60_000) {
          continue;
        }
      }

      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const rawCount = item.totalCount ?? item.totalcount ?? item.count;
      const customers =
        typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
          ? Math.round(rawCount)
          : null;
      if (customers !== null) sumCustomers += customers;

      const lat = Number(item.latitude ?? item.lat);
      const lng = Number(item.longitude ?? item.lon ?? item.lng);
      const location: GeoPoint = isValidAlandCoord(lat, lng)
        ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
        : ALAND_FALLBACK_CENTER;

      const areaName = cleanText(item.name);
      const desc = cleanText(item.description);
      const statusText = cleanText(item.status);
      const etr = toIsoUtc(item.estimatedEndTime ?? item.estimatedendtime ?? null);

      const sourceId =
        item.id != null
          ? String(item.id)
          : stableHash(['fi-aland', areaName ?? '', startTime ?? '', String(customers ?? '')].join('|'));

      outages.push({
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: areaName ?? 'Åland',
        area: areaName,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: isPlanned
          ? 'planned_maintenance'
          : desc
            ? normalizeCause(desc)
            : 'unknown',
        cause_raw: desc,
        crew_status: 'unknown',
        crew_status_raw: statusText,
        start_time: startTime,
        etr,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          status_text: statusText,
        },
      });
    }

    const reportedTotal =
      typeof data?.faultCount === 'number' || typeof data?.planCount === 'number'
        ? Math.max(0, (data.faultCount ?? 0) + (data.planCount ?? 0))
        : sumCustomers;

    return {
      outages,
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: Math.max(sumCustomers, reportedTotal),
      outages_reported: outages.length,
    };
  }
}
