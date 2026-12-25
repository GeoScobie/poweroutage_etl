/**
 * Tampa Electric (TECO) — Direct Azure CDN Tile Manifest Outage Adapter
 *
 * Official public endpoints powering https://outage.tecoenergy.com/:
 *   1. GET https://outage-data-prod-hrcadje2h9aje9c9.a03.azurefd.net/api/v1/config
 *   2. GET https://tecocdn-anc9hvc0bcebdnd3.a03.azurefd.net/{tileContainer}/{index}/manifest.json
 *   3. GET https://tecocdn-anc9hvc0bcebdnd3.a03.azurefd.net/{tileContainer}/{tile.blob}
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { latLngPairsToPolygon } from '../utils/geo.ts';
import { fetchJson, mapWithConcurrency } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const TECO_CONFIG_URL = 'https://outage-data-prod-hrcadje2h9aje9c9.a03.azurefd.net/api/v1/config';
const TECO_CDN_BASE = 'https://tecocdn-anc9hvc0bcebdnd3.a03.azurefd.net';
const TECO_TZ = 'America/New_York';
const TECO_BBOX: [number, number, number, number] = [27.2, -83.1, 28.8, -81.4];

interface TecoConfig {
  index?: string;
  tileContainer?: string;
}

interface TecoManifest {
  generated?: string;
  totalOutages?: number;
  customerCount?: number;
  tiles?: Record<string, { blob: string; outageCount: number }>;
}

interface TecoTileOutage {
  incidentId?: string;
  polygonCenter?: [number, number];
  polygonPoints?: Array<{ lat: number; lng: number }>;
  customerCount?: number;
  estimatedTimeOfRestoration?: string | null;
  reason?: string | null;
  status?: string | null;
  updateTime?: string | null;
  zipCode?: string | null;
  incidentType?: string | null;
}

interface TecoTileResponse {
  outages?: TecoTileOutage[];
}

function parseTecoLocalIso(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) return toIsoUtc(s);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
  if (!m) return null;
  return localDateTimeToIsoUtc(`${m[1]} ${m[2]}`, TECO_TZ);
}

export class TecoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-fl-teco',
    utility_name: 'Tampa Electric (TECO)',
    country: 'US',
    region: 'US-FL',
    source_platform: 'teco-cdn-tiles',
    bbox: TECO_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const cfg = await fetchJson<TecoConfig>(TECO_CONFIG_URL, { timeoutMs: 12_000 });
    if (!cfg?.index || !cfg?.tileContainer) {
      throw new Error('TECO config endpoint missing index or tileContainer');
    }

    const manifestUrl = `${TECO_CDN_BASE}/${cfg.tileContainer}/${cfg.index}/manifest.json`;
    const manifest = await fetchJson<TecoManifest>(manifestUrl, { timeoutMs: 12_000 });
    const sourceUpdatedAt = toIsoUtc(manifest?.generated) ?? ingestedAt;

    if (!manifest?.tiles || (manifest.totalOutages ?? 0) === 0) {
      return {
        source_updated_at: sourceUpdatedAt,
        customers_served: 842_246,
        customers_affected_reported: 0,
        outages_reported: 0,
        outages: [],
      };
    }

    // Pick lowest zoom level present in manifest (typically z8, only 1-4 tiles for Tampa Bay)
    const entries = Object.entries(manifest.tiles).filter(([, t]) => (t.outageCount ?? 0) > 0 && t.blob);
    let minZoom = Infinity;
    for (const [key] of entries) {
      const z = Number.parseInt(key.split('/')[0] ?? '', 10);
      if (Number.isFinite(z) && z < minZoom) minZoom = z;
    }
    const targetTiles = entries
      .filter(([key]) => Number.parseInt(key.split('/')[0] ?? '', 10) === minZoom)
      .map(([, t]) => t.blob);

    const tileResponses = await mapWithConcurrency(targetTiles, 6, async (blob) => {
      return fetchJson<TecoTileResponse>(`${TECO_CDN_BASE}/${cfg.tileContainer}/${blob}`, {
        timeoutMs: 10_000,
        allow404: true,
      });
    });

    const seen = new Set<string>();
    const outages: NormalizedOutage[] = [];
    let summedCustomers = 0;

    for (const tile of tileResponses) {
      if (!tile?.outages) continue;
      for (const item of tile.outages) {
        const center = item.polygonCenter;
        if (!Array.isArray(center) || center.length < 2) continue;
        const lng = Number(center[0]);
        const lat = Number(center[1]);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < TECO_BBOX[0] ||
          lat > TECO_BBOX[2] ||
          lng < TECO_BBOX[1] ||
          lng > TECO_BBOX[3]
        ) {
          continue;
        }

        const sourceId = cleanText(item.incidentId) ?? `${lat.toFixed(5)},${lng.toFixed(5)}`;
        if (seen.has(sourceId)) continue;
        seen.add(sourceId);

        const customers = Math.max(1, Number(item.customerCount) || 1);
        summedCustomers += customers;

        let polygon: GeoPolygon | null = null;
        if (Array.isArray(item.polygonPoints) && item.polygonPoints.length >= 3) {
          const pairs: Array<[number, number]> = item.polygonPoints
            .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lng))
            .map((pt) => [pt.lat, pt.lng]);
          polygon = latLngPairsToPolygon(pairs);
        }

        const causeRaw = cleanText(item.reason);
        const statusRaw = cleanText(item.status);
        const zip = cleanText(item.zipCode);

        outages.push({
          id: `us-fl-teco:${stableHash(sourceId)}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'US',
          region: 'US-FL',
          municipality: zip ? `ZIP ${zip}` : null,
          area: zip ? `ZIP ${zip}` : null,
          outage_type: /planned/i.test(item.incidentType ?? '') ? 'planned' : 'unplanned',
          customers_affected: customers,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(statusRaw),
          crew_status_raw: statusRaw,
          start_time: null,
          etr: parseTecoLocalIso(item.estimatedTimeOfRestoration),
          source_updated_at: parseTecoLocalIso(item.updateTime) ?? sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: { lat, lng },
          polygon,
        });
      }
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: 842_246,
      customers_affected_reported:
        typeof manifest.customerCount === 'number' ? manifest.customerCount : summedCustomers,
      outages_reported:
        typeof manifest.totalOutages === 'number' ? manifest.totalOutages : outages.length,
      outages,
    };
  }
}
