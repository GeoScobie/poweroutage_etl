/**
 * Reusable Legacy iFactor / Kubra Storm Center Adapter
 *
 * Used by Nova Scotia Power and other legacy Storm Center deployments.
 *
 * Protocol:
 * 1. GET {baseUrl}/metadata.json -> { directory: "YYYY_MM_DD_HH_MM_SS" }
 * 2. GET {baseUrl}/{directory}/data.json -> authoritative summary totals
 * 3. Recursively descend {baseUrl}/{directory}/outages/{quadkey}.json
 *    to extract individual outages with Google-encoded point & polygon geometry.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  bboxToQuadkeys,
  decodePolyline,
  latLngPairsToPolygon,
  polygonCentroid,
} from '../utils/geo.ts';
import { fetchJson, mapWithConcurrency } from '../utils/http.ts';
import {
  extractLocalizedText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface IFactorAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Base URL for interval_generation_data (e.g. https://outagemap.nspower.ca/resources/data/external/interval_generation_data) */
  intervalDataBaseUrl: string;
  /** Service territory bbox [minLat, minLng, maxLat, maxLng] */
  bbox: [number, number, number, number];
  /** Initial zoom level to query tiles (default: 6) */
  startZoom?: number;
  /** Maximum zoom depth to expand clusters (default: 14) */
  maxClusterZoom?: number;
  tileConcurrency?: number;
}

interface IFactorMetadata {
  directory: string;
}

interface IFactorSummary {
  summaryFileData?: {
    total_cust_a?: { val?: number };
    total_cust_s?: number;
    total_outages?: number;
    date_generated?: string;
  };
}

interface IFactorTileItem {
  id?: string;
  title?: string;
  desc?: {
    n_out?: number;
    cluster?: boolean;
    cust_a?: { val?: number; masked?: boolean } | number;
    cause?: unknown;
    crew_status?: unknown;
    etr?: string | null;
    start_time?: string | null;
    comments?: unknown;
    inc_id?: string | null;
  };
  geom?: {
    p?: string[];
    a?: string[];
  };
}

interface IFactorTileResponse {
  file_title?: string;
  file_data?: IFactorTileItem[];
}

export class IFactorStormCenterAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: Required<Pick<IFactorAdapterConfig, 'startZoom' | 'maxClusterZoom' | 'tileConcurrency'>> &
    IFactorAdapterConfig;

  constructor(config: IFactorAdapterConfig) {
    this.cfg = {
      startZoom: 6,
      maxClusterZoom: 14,
      tileConcurrency: 8,
      ...config,
    };
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'ifactor-stormcenter',
      bbox: config.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const base = this.cfg.intervalDataBaseUrl.replace(/\/+$/, '');

    const metadata = await fetchJson<IFactorMetadata>(`${base}/metadata.json`);
    if (!metadata?.directory) {
      throw new Error(`iFactor metadata.json missing directory for ${this.meta.utility_id}`);
    }

    const dirUrl = `${base}/${metadata.directory}`;
    const summary = await fetchJson<IFactorSummary>(`${dirUrl}/data.json`, {
      allow404: true,
    });

    const sf = summary?.summaryFileData;
    const customersServed =
      typeof sf?.total_cust_s === 'number' && sf.total_cust_s > 0
        ? sf.total_cust_s
        : null;
    const customersAffectedReported =
      typeof sf?.total_cust_a?.val === 'number' ? sf.total_cust_a.val : null;
    const outagesReported =
      typeof sf?.total_outages === 'number' ? sf.total_outages : null;
    const sourceUpdatedAt = toIsoUtc(sf?.date_generated);

    if (outagesReported === 0) {
      return {
        source_updated_at: sourceUpdatedAt,
        customers_served: customersServed,
        customers_affected_reported: 0,
        outages_reported: 0,
        outages: [],
      };
    }

    const initialQuadkeys = bboxToQuadkeys(this.cfg.bbox, this.cfg.startZoom);
    const rawItems = await this.collectLeafOutages(dirUrl, initialQuadkeys);
    const outages = this.normalizeItems(rawItems, sourceUpdatedAt, ingestedAt);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: customersServed,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outagesReported,
      outages,
    };
  }

  private async collectLeafOutages(
    dirUrl: string,
    initialQuadkeys: string[]
  ): Promise<IFactorTileItem[]> {
    const leaves: IFactorTileItem[] = [];
    const visited = new Set<string>();
    let frontier = initialQuadkeys;

    while (frontier.length > 0) {
      const batch = frontier.filter((qk) => !visited.has(qk));
      batch.forEach((qk) => visited.add(qk));
      if (batch.length === 0) break;

      const nextFrontier: string[] = [];

      const tiles = await mapWithConcurrency(
        batch,
        this.cfg.tileConcurrency,
        async (qk) => {
          const data = await fetchJson<IFactorTileResponse>(
            `${dirUrl}/outages/${qk}.json`,
            { allow404: true, retries: 1 }
          );
          return { qk, data };
        }
      );

      for (const { qk, data } of tiles) {
        const items = data?.file_data;
        if (!Array.isArray(items) || items.length === 0) continue;

        let needsSubdivide = false;
        for (const item of items) {
          if (item.desc?.cluster === true && qk.length < this.cfg.maxClusterZoom) {
            needsSubdivide = true;
          } else {
            leaves.push(item);
          }
        }

        if (needsSubdivide) {
          nextFrontier.push(`${qk}0`, `${qk}1`, `${qk}2`, `${qk}3`);
        }
      }

      frontier = nextFrontier;
    }

    return leaves;
  }

  private normalizeItems(
    items: IFactorTileItem[],
    sourceUpdatedAt: string | null,
    ingestedAt: string
  ): NormalizedOutage[] {
    const dedup = new Map<string, NormalizedOutage>();

    for (const item of items) {
      const desc = item.desc ?? {};
      let location: GeoPoint | null = null;
      let polygon: GeoPolygon | null = null;

      if (item.geom?.a?.[0]) {
        polygon = latLngPairsToPolygon(decodePolyline(item.geom.a[0]));
      }
      if (item.geom?.p?.[0]) {
        const pts = decodePolyline(item.geom.p[0]);
        if (pts.length > 0) {
          location = {
            lat: Number(pts[0][0].toFixed(6)),
            lng: Number(pts[0][1].toFixed(6)),
          };
        }
      }
      if (!location && polygon) {
        location = polygonCentroid(polygon);
      }

      const custField = desc.cust_a;
      let customersAffected: number | null = null;
      let customersMasked = false;
      if (typeof custField === 'number') {
        customersAffected = custField;
      } else if (custField && typeof custField === 'object') {
        if (typeof custField.val === 'number') customersAffected = custField.val;
        if (custField.masked === true) customersMasked = true;
      }

      const causeRaw = extractLocalizedText(desc.cause);
      const crewRaw = extractLocalizedText(desc.crew_status);
      const comments = extractLocalizedText(desc.comments);
      const outageType: OutageType = /planned|scheduled/i.test(causeRaw ?? '')
        ? 'planned'
        : 'unplanned';

      const startTime = toIsoUtc(desc.start_time);
      const etr = toIsoUtc(desc.etr);

      const sourceOutageId =
        desc.inc_id && desc.inc_id.trim()
          ? desc.inc_id.trim()
          : stableHash(
              [
                this.meta.utility_id,
                location ? `${location.lat.toFixed(4)},${location.lng.toFixed(4)}` : item.id ?? '',
                startTime ?? '',
                customersAffected ?? '',
                causeRaw ?? '',
              ].join('|')
            );

      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      if (dedup.has(id)) continue;

      dedup.set(id, {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: comments,
        outage_type: outageType,
        customers_affected: customersAffected,
        customers_affected_masked: customersMasked,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
        metadata:
          desc.cluster === true
            ? { unresolved_cluster: true, cluster_outage_count: desc.n_out ?? null }
            : undefined,
      });
    }

    return Array.from(dedup.values());
  }
}
