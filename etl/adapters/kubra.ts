/**
 * Reusable KUBRA Storm Center V2 Adapter
 *
 * Powers dozens of major North American utilities (Hydro One, Toronto Hydro,
 * Hydro Ottawa, PG&E, ConEd, Duke Energy, FPL, ComEd, etc.).
 * Adding any new KUBRA utility globally requires only an instanceId + viewId.
 *
 * Protocol:
 * 1. GET /stormcenter/api/v1/stormcenters/{instanceId}/views/{viewId}/currentState?preview=false
 * 2. GET /stormcenter/api/v1/stormcenters/{instanceId}/views/{viewId}/configuration/{deploymentId}?preview=false
 * 3. GET /{interval_generation_data}/public/summary-1/data.json  (authoritative totals)
 * 4. Recursively descend /{cluster_interval_generation_data}/{source} quadkey tiles
 *    replacing {qkh} with last-3-chars-reversed of quadkey until all clusters resolve
 *    to individual outage incidents (cluster === false).
 */

import type {
  AdapterCountyArea,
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
  kubraQuadkeyHash,
  latLngPairsToPolygon,
  polygonCentroid,
} from '../utils/geo.ts';
import { fetchJson, fetchText, mapWithConcurrency } from '../utils/http.ts';
import {
  extractLocalizedText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface KubraAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Optional: when omitted, auto-discovered & cached from /stormcenter/views/{viewId} */
  instanceId?: string;
  viewId: string;
  /** Optional host override (default: https://kubra.io) */
  host?: string;
  /** Optional fallback bbox [minLat, minLng, maxLat, maxLng] if config lacks allowedBBox */
  bbox?: [number, number, number, number];
  /** Maximum zoom depth to descend when expanding clusters (default: 14) */
  maxClusterZoom?: number;
  /** Concurrency for tile fetches (default: 8) */
  tileConcurrency?: number;
  /** Optional explicit summary path override (e.g. 'public/summary-2/data.json' for multi-view instances) */
  summaryPath?: string;
  /** When true and bbox is set, drop any incident whose coordinates fall outside bbox */
  filterToBbox?: boolean;
  /**
   * Disjoint summary totals to combine (e.g. FirstEnergy Maryland + West Virginia).
   * Also combines the view's separate county reports for each state.
   */
  combinedSummaryTotalIds?: string[];
}

interface KubraCurrentState {
  stormcenterDeploymentId: string;
  updatedAt?: number;
  data: {
    interval_generation_data: string;
    cluster_interval_generation_data?: string;
    planned_outage_data?: string;
  };
}

interface KubraConfigResponse {
  config?: {
    map?: {
      minZoom?: number;
      maxZoom?: number;
      startZoom?: number;
      allowedBBox?: [number, number, number, number];
    };
    layers?: {
      data?: {
        interval_generation_data?: Array<{
          id?: string;
          type?: string;
          source?: string | string[];
        }>;
      };
    };
  };
}

interface KubraSummaryResponse {
  summaryFileData?: {
    date_generated?: string;
    totals?: Array<{
      summaryTotalId?: string;
      total_cust_a?: { val?: number };
      total_cust_s?: number;
      total_outages?: number;
    }>;
  };
}

interface KubraReportArea {
  key?: string;
  name?: string;
  areaId?: string;
  cust_a?: { val?: number } | number;
  cust_s?: number;
  n_out?: number;
  gotoMap?: {
    bbox?: [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
  };
}

interface KubraReportResponse {
  file_title?: string;
  file_data?: {
    areas?: KubraReportArea[];
  } | KubraReportArea[];
}

interface KubraThematicItem {
  id?: string;
  title?: string;
  desc?: {
    name?: string;
    n_out?: number;
    cust_s?: number;
    cust_a?: { val?: number } | number;
    hierarchy?: { state?: string; county?: string };
  };
  geom?: {
    a?: string[];
  };
}

interface KubraThematicResponse {
  file_title?: string;
  file_data?: KubraThematicItem[];
}

interface KubraTileItem {
  id?: string;
  title?: string;
  desc?: {
    n_out?: number;
    cust_a?: { val?: number; mask?: number; masked?: boolean } | number;
    inc_id?: string | null;
    crew_status?: unknown;
    cluster?: boolean;
    etr?: string | null;
    start_time?: string | null;
    cause?: unknown;
    comments?: unknown;
    planned?: boolean;
  };
  geom?: {
    p?: string[];
    a?: string[];
  };
}

interface KubraTileResponse {
  file_title?: string;
  file_data?: KubraTileItem[];
}

const US_CA_STATE_CODES = new Set([
  'AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME',
  'MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI',
  'SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY',
  'AB','BC','MB','NB','NL','NS','NT','NU','ON','PE','QC','SK','YT',
]);

function extractCustVal(field: { val?: number } | number | undefined): number {
  if (typeof field === 'number' && Number.isFinite(field)) return field;
  if (field && typeof field === 'object' && typeof field.val === 'number' && Number.isFinite(field.val)) {
    return field.val;
  }
  return 0;
}

function resolveRegionFromAreaId(areaId: string | undefined, defaultCountry: string, defaultRegion: string): string {
  if (!areaId) return defaultRegion;
  const parts = areaId.split('|').map((s) => s.trim().toUpperCase());
  for (const part of parts) {
    if (part.length === 2 && US_CA_STATE_CODES.has(part)) {
      return `${defaultCountry}-${part}`;
    }
  }
  return defaultRegion;
}

export class KubraAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: Required<Pick<KubraAdapterConfig, 'host' | 'maxClusterZoom' | 'tileConcurrency'>> &
    KubraAdapterConfig;
  private resolvedInstanceId: string | null;

  constructor(config: KubraAdapterConfig) {
    this.cfg = {
      host: 'https://kubra.io',
      maxClusterZoom: 14,
      tileConcurrency: 8,
      ...config,
    };
    this.resolvedInstanceId = config.instanceId ?? null;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'kubra-v2',
      bbox: config.bbox,
    };
  }

  private async resolveCurrentState(): Promise<{ instanceId: string; state: KubraCurrentState }> {
    const { host, viewId } = this.cfg;
    let instanceId = this.resolvedInstanceId;

    if (!instanceId) {
      const viewHtml = await fetchText(`${host}/stormcenter/views/${viewId}`, { timeoutMs: 15_000 });
      if (!viewHtml) {
        throw new Error(`Kubra auto-discovery failed to fetch view ${viewId} for ${this.meta.utility_id}`);
      }
      const m =
        viewHtml.match(/instanceId\s*:\s*['"]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})['"]/i) ??
        viewHtml.match(/stormcenters\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/views\//i);
      if (!m) {
        throw new Error(`Kubra auto-discovery could not find instanceId in view ${viewId} for ${this.meta.utility_id}`);
      }
      instanceId = m[1];
      this.resolvedInstanceId = instanceId;
    }

    const stateUrl = `${host}/stormcenter/api/v1/stormcenters/${instanceId}/views/${viewId}/currentState?preview=false`;
    const state = await fetchJson<KubraCurrentState>(stateUrl);
    if (!state?.data?.interval_generation_data) {
      throw new Error(`Kubra currentState missing data path for ${this.meta.utility_id}`);
    }
    return { instanceId, state };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const { host, viewId } = this.cfg;
    const { instanceId, state } = await this.resolveCurrentState();

    const confUrl = `${host}/stormcenter/api/v1/stormcenters/${instanceId}/views/${viewId}/configuration/${state.stormcenterDeploymentId}?preview=false`;
    const conf = await fetchJson<KubraConfigResponse>(confUrl);

    // Dynamically discover summary path (e.g. public/summary-1/data.json, summary-2, summary-7)
    const confText = conf ? JSON.stringify(conf) : '';
    const discoveredSummary = confText.match(/public\/summary-[^"]+\.json/)?.[0];
    const summaryPath = this.cfg.summaryPath ?? discoveredSummary ?? 'public/summary-1/data.json';
    const summaryUrl = `${host}/${state.data.interval_generation_data}/${summaryPath}`;

    const [summary, countyAreas] = await Promise.all([
      fetchJson<KubraSummaryResponse>(summaryUrl, { allow404: true }),
      this.fetchCountyAreas(host, state.data.interval_generation_data, confText),
    ]);

    let totalBlock = summary?.summaryFileData?.totals?.[0];
    if (this.cfg.combinedSummaryTotalIds) {
      const totals = summary?.summaryFileData?.totals ?? [];
      const selected = this.cfg.combinedSummaryTotalIds.map((id) => {
        const block = totals.find((t) => t.summaryTotalId === id);
        if (
          !block ||
          typeof block.total_cust_s !== 'number' ||
          typeof block.total_cust_a?.val !== 'number' ||
          typeof block.total_outages !== 'number'
        ) {
          throw new Error(
            `Kubra summary missing ${id} for ${this.meta.utility_id}; refusing partial multi-state totals`
          );
        }
        return block;
      });
      totalBlock = {
        total_cust_s: selected.reduce((n, t) => n + (t.total_cust_s ?? 0), 0),
        total_cust_a: { val: selected.reduce((n, t) => n + (t.total_cust_a?.val ?? 0), 0) },
        total_outages: selected.reduce((n, t) => n + (t.total_outages ?? 0), 0),
      };
    }
    const customersServed =
      typeof totalBlock?.total_cust_s === 'number' ? totalBlock.total_cust_s : null;
    const customersAffectedReported =
      typeof totalBlock?.total_cust_a?.val === 'number'
        ? totalBlock.total_cust_a.val
        : null;
    const outagesReported =
      typeof totalBlock?.total_outages === 'number' ? totalBlock.total_outages : null;

    const sourceUpdatedAt =
      toIsoUtc(summary?.summaryFileData?.date_generated) ?? toIsoUtc(state.updatedAt);

    // Fast path: if summary explicitly reports 0 outages, skip quadkey traversal
    if (outagesReported === 0) {
      return {
        source_updated_at: sourceUpdatedAt,
        customers_served: customersServed,
        customers_affected_reported: 0,
        outages_reported: 0,
        outages: [],
        county_areas: countyAreas,
      };
    }

    const clusterTpl = state.data.cluster_interval_generation_data;
    if (!clusterTpl) {
      return {
        source_updated_at: sourceUpdatedAt,
        customers_served: customersServed,
        customers_affected_reported: customersAffectedReported,
        outages_reported: outagesReported,
        outages: [],
        county_areas: countyAreas,
      };
    }

    const clusterLayer = conf?.config?.layers?.data?.interval_generation_data?.find(
      (l) => l.type === 'CLUSTER_LAYER_V2' || /^cluster-\d+$/i.test(l.id ?? '')
    );
    const rawSource = Array.isArray(clusterLayer?.source)
      ? clusterLayer.source[0]
      : clusterLayer?.source;
    const sourceTpl = rawSource || 'public/cluster-1/{q}.json';

    const mapCfg = conf?.config?.map;
    const rawBbox = this.cfg.bbox ?? mapCfg?.allowedBBox;
    let bbox = rawBbox;

    // Some Kubra tenants configure allowedBBox as [-80, -180, 80, 180] (entire world);
    // narrow around startCoord when no explicit utility bbox was provided.
    if (bbox) {
      const latSpan = Math.abs(bbox[2] - bbox[0]);
      const lngSpan = Math.abs(bbox[3] - bbox[1]);
      if (latSpan > 40 || lngSpan > 60) {
        const sc = (mapCfg as { startCoord?: [number, number] } | undefined)?.startCoord;
        if (Array.isArray(sc) && sc.length === 2) {
          bbox = [sc[0] - 4, sc[1] - 4, sc[0] + 4, sc[1] + 4];
        }
      }
    }
    if (!bbox) {
      throw new Error(`No bounding box available for Kubra utility ${this.meta.utility_id}`);
    }

    // Respect Kubra's minZoom (cluster tiles do not exist below minZoom)
    const minZoom = mapCfg?.minZoom ?? 6;
    let startZoom = Math.max(minZoom, 6);
    while (startZoom > minZoom && bboxToQuadkeys(bbox, startZoom).length > 16) {
      startZoom--;
    }

    const rawItems = await this.collectLeafOutages(
      clusterTpl,
      sourceTpl,
      bboxToQuadkeys(bbox, startZoom)
    );

    let outages = this.normalizeItems(rawItems, sourceUpdatedAt, ingestedAt);
    if (this.cfg.filterToBbox && this.cfg.bbox) {
      const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
      outages = outages.filter(
        (o) =>
          o.location != null &&
          o.location.lat >= minLat &&
          o.location.lat <= maxLat &&
          o.location.lng >= minLng &&
          o.location.lng <= maxLng
      );
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: customersServed,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outagesReported,
      outages,
      county_areas: countyAreas,
    };
  }

  /**
   * Fetches official county/municipality customer-out and customer-tracked tables
   * from Kubra report_*.json and thematic_areas.json feeds.
   */
  private async fetchCountyAreas(
    host: string,
    intervalPath: string,
    confText: string
  ): Promise<AdapterCountyArea[]> {
    try {
      const reportPaths = Array.from(
        new Set(confText.match(/public\/reports\/[^"\\]+\.json/g) ?? [])
      ).slice(0, 5);
      const thematicPaths = Array.from(
        new Set(confText.match(/public\/thematic-[^"\\]+\.json/g) ?? [])
      ).slice(0, 4);

      if (reportPaths.length === 0 && thematicPaths.length === 0) return [];

      const [reports, thematics] = await Promise.all([
        Promise.all(
          reportPaths.map((p) =>
            fetchJson<KubraReportResponse>(`${host}/${intervalPath}/${p}`, {
              allow404: true,
              timeoutMs: 6000,
              retries: 0,
            }).catch(() => null)
          )
        ),
        Promise.all(
          thematicPaths.map((p) =>
            fetchJson<KubraThematicResponse>(`${host}/${intervalPath}/${p}`, {
              allow404: true,
              timeoutMs: 6000,
              retries: 0,
            }).catch(() => null)
          )
        ),
      ]);

      // Rank candidate reports: county/parish (3) > municipality/borough/district/region (2) > city/ctv/town (1)
      const rankAreaKey = (text: string): { rank: number; type: 'county' | 'municipality' | 'area' } => {
        const lower = text.toLowerCase();
        if (/county|parish|borough/.test(lower)) return { rank: 3, type: 'county' };
        if (/muni|district|division|region/.test(lower)) return { rank: 2, type: 'municipality' };
        if (/city|town|ctv/.test(lower)) return { rank: 1, type: 'municipality' };
        return { rank: 0, type: 'area' };
      };

      let bestReportAreas: KubraReportArea[] = [];
      let bestReportRank = 0;
      let bestReportType: 'county' | 'municipality' | 'area' = 'county';

      for (const rep of reports) {
        if (!rep) continue;
        const areas = Array.isArray(rep.file_data)
          ? rep.file_data
          : Array.isArray(rep.file_data?.areas)
            ? rep.file_data.areas
            : [];
        if (areas.length === 0) continue;

        const hint = `${rep.file_title ?? ''} ${areas[0]?.key ?? ''} ${areas[0]?.areaId ?? ''}`;
        const { rank, type } = rankAreaKey(hint);
        if (rank > bestReportRank) {
          bestReportRank = rank;
          bestReportType = type;
          bestReportAreas = areas;
        }
      }

      if (this.cfg.combinedSummaryTotalIds && bestReportAreas.length > 0) {
        const combined: KubraReportArea[] = [];
        const seen = new Set<string>();
        for (const rep of reports) {
          if (!rep) continue;
          const areas = Array.isArray(rep.file_data)
            ? rep.file_data
            : Array.isArray(rep.file_data?.areas)
              ? rep.file_data.areas
              : [];
          if (areas.length === 0) continue;
          const hint = `${rep.file_title ?? ''} ${areas[0]?.key ?? ''} ${areas[0]?.areaId ?? ''}`;
          if (rankAreaKey(hint).rank !== bestReportRank) continue;
          for (const area of areas) {
            const id = area.areaId ?? area.name ?? '';
            if (seen.has(id)) continue;
            seen.add(id);
            combined.push(area);
          }
        }
        bestReportAreas = combined;
      }

      // Also collect matching thematic polygons keyed by areaId or normalized name
      const polyByKey = new Map<string, GeoPolygon>();
      let fallbackThematicItems: KubraThematicItem[] = [];
      let fallbackThematicRank = 0;
      let fallbackThematicType: 'county' | 'municipality' | 'area' = 'county';

      for (const th of thematics) {
        const items = Array.isArray(th?.file_data) ? th.file_data : [];
        if (items.length === 0) continue;
        const hint = `${items[0]?.id ?? ''}`;
        const { rank, type } = rankAreaKey(hint);
        if (rank === 0) continue;

        if (rank > fallbackThematicRank) {
          fallbackThematicRank = rank;
          fallbackThematicType = type;
          fallbackThematicItems = items;
        }

        if (rank >= bestReportRank || bestReportRank === 0) {
          for (const item of items) {
            const encoded = item.geom?.a?.[0];
            if (!encoded) continue;
            const poly = latLngPairsToPolygon(decodePolyline(encoded));
            if (!poly) continue;
            if (item.id) polyByKey.set(item.id.toLowerCase(), poly);
            const nm = (item.desc?.name ?? item.title ?? '').trim().toLowerCase();
            if (nm) polyByKey.set(nm, poly);
          }
        }
      }

      const results: AdapterCountyArea[] = [];

      if (bestReportAreas.length > 0) {
        for (const area of bestReportAreas) {
          const rawName = (area.name ?? '').trim();
          if (!rawName) continue;
          const custOut = extractCustVal(area.cust_a);
          const custServed = typeof area.cust_s === 'number' && Number.isFinite(area.cust_s) ? area.cust_s : null;
          const nOut = typeof area.n_out === 'number' && Number.isFinite(area.n_out) ? area.n_out : 0;

          // Keep areas that either have active outages or tracked customer totals
          if (custOut === 0 && nOut === 0 && (custServed === null || custServed === 0)) continue;

          const region = resolveRegionFromAreaId(area.areaId, this.meta.country, this.meta.region);
          const rawBbox = area.gotoMap?.bbox;
          let bbox: [number, number, number, number] | null = null;
          let location: GeoPoint | null = null;

          if (Array.isArray(rawBbox) && rawBbox.length === 4 && rawBbox.every(Number.isFinite)) {
            const [minLng, minLat, maxLng, maxLat] = rawBbox;
            bbox = [minLat, minLng, maxLat, maxLng];
            location = {
              lat: Number(((minLat + maxLat) / 2).toFixed(5)),
              lng: Number(((minLng + maxLng) / 2).toFixed(5)),
            };
          }

          const poly =
            (area.areaId ? polyByKey.get(area.areaId.toLowerCase()) : undefined) ??
            polyByKey.get(rawName.toLowerCase()) ??
            null;
          if (!location && poly) {
            location = polygonCentroid(poly);
          }

          const displayName =
            bestReportType === 'county' && !/county|parish|borough/i.test(rawName)
              ? `${rawName} County`
              : rawName;

          results.push({
            country: this.meta.country,
            region,
            name: displayName,
            area_type: bestReportType,
            outages_count: nOut,
            customers_affected: custOut,
            customers_served: custServed,
            location,
            bbox,
            polygon: custOut > 0 ? poly : null,
          });
        }
        return results;
      }

      // Fallback to thematic items if no report JSON was found
      for (const item of fallbackThematicItems) {
        const rawName = (item.desc?.name ?? item.title ?? '').trim();
        if (!rawName) continue;
        const custOut = extractCustVal(item.desc?.cust_a);
        const custServed =
          typeof item.desc?.cust_s === 'number' && Number.isFinite(item.desc.cust_s)
            ? item.desc.cust_s
            : null;
        const nOut = typeof item.desc?.n_out === 'number' ? item.desc.n_out : 0;
        const stateHint = item.desc?.hierarchy?.state
          ? `${this.meta.country}-${item.desc.hierarchy.state.toUpperCase()}`
          : resolveRegionFromAreaId(item.id, this.meta.country, this.meta.region);

        const poly = item.geom?.a?.[0]
          ? latLngPairsToPolygon(decodePolyline(item.geom.a[0]))
          : null;
        const location = poly ? polygonCentroid(poly) : null;
        const displayName =
          fallbackThematicType === 'county' && !/county|parish|borough/i.test(rawName)
            ? `${rawName} County`
            : rawName;

        results.push({
          country: this.meta.country,
          region: stateHint,
          name: displayName,
          area_type: fallbackThematicType,
          outages_count: nOut,
          customers_affected: custOut,
          customers_served: custServed,
          location,
          bbox: null,
          polygon: poly,
        });
      }

      return results;
    } catch {
      return [];
    }
  }

  private async collectLeafOutages(
    clusterTpl: string,
    sourceTpl: string,
    initialQuadkeys: string[]
  ): Promise<KubraTileItem[]> {
    const leaves: KubraTileItem[] = [];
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
          const qkh = kubraQuadkeyHash(qk);
          const url = `${this.cfg.host}/${clusterTpl.replace('{qkh}', qkh)}/${sourceTpl.replace('{q}', qk)}`;
          const data = await fetchJson<KubraTileResponse>(url, {
            allow404: true,
            retries: 1,
          });
          return { qk, data };
        }
      );

      for (const { qk, data } of tiles) {
        const items = data?.file_data;
        if (!Array.isArray(items) || items.length === 0) continue;

        let needsSubdivide = false;
        for (const item of items) {
          const isCluster = item.desc?.cluster === true;
          if (isCluster && qk.length < this.cfg.maxClusterZoom) {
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
    items: KubraTileItem[],
    sourceUpdatedAt: string | null,
    ingestedAt: string
  ): NormalizedOutage[] {
    const dedup = new Map<string, NormalizedOutage>();

    for (const item of items) {
      const desc = item.desc ?? {};
      const pointEncoded = item.geom?.p?.[0];
      const areaEncoded = item.geom?.a?.[0];

      let location: GeoPoint | null = null;
      let polygon: GeoPolygon | null = null;

      if (areaEncoded) {
        const ringPairs = decodePolyline(areaEncoded);
        polygon = latLngPairsToPolygon(ringPairs);
      }
      if (pointEncoded) {
        const pts = decodePolyline(pointEncoded);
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
        if (custField.masked === true || typeof custField.mask === 'number') {
          customersMasked = true;
        }
      }

      const causeRaw = extractLocalizedText(desc.cause);
      const crewRaw = extractLocalizedText(desc.crew_status);
      const comments = extractLocalizedText(desc.comments);
      const causeOrig =
        desc.cause && typeof desc.cause === 'object'
          ? String((desc.cause as Record<string, unknown>).orig ?? '')
          : '';

      const isPlanned =
        desc.planned === true ||
        /^SO_/i.test(causeOrig) ||
        /planned|scheduled/i.test(causeRaw ?? '');
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const startTime = toIsoUtc(desc.start_time);
      const etr = toIsoUtc(desc.etr);

      // Build deterministic ID (prefer inc_id; fall back to stable coordinate + start_time hash)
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
