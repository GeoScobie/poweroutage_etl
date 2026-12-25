/**
 * Reusable Legacy iFactor / Kubra Storm Center Adapter
 *
 * Used by Nova Scotia Power, Con Edison, and Eversource (CT / MA / NH).
 *
 * Supports multi-state iFactor deployments (like Eversource) via `stateFilter`
 * and `crawlBbox` backed by an in-memory per-cycle shared crawl cache so
 * multi-state utilities only query the upstream tile server ONCE per cycle.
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

export type NewEnglandStateCode = 'CT' | 'MA' | 'NH';

export interface IFactorAdapterConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Base URL for interval_generation_data */
  intervalDataBaseUrl: string;
  /** Service territory bbox [minLat, minLng, maxLat, maxLng] */
  bbox: [number, number, number, number];
  /** Optional shared multi-state crawl bbox when splitting one iFactor host across states */
  crawlBbox?: [number, number, number, number];
  /** Optional state filter for multi-state New England iFactor feeds (Eversource CT/MA/NH) */
  stateFilter?: NewEnglandStateCode;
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

interface IFactorReportAreaNode {
  area_name?: string;
  cust_a?: number | { val?: number };
  custs_out?: number | { val?: number };
  cust_s?: number;
  total_custs?: number;
  areas?: IFactorReportAreaNode[];
}

interface IFactorReportFile {
  file_data?: {
    areas?: IFactorReportAreaNode[];
    curr_custs_aff?: { areas?: IFactorReportAreaNode[] };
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

interface SharedCrawlSnapshot {
  sourceUpdatedAt: string | null;
  customersServed: number | null;
  customersAffectedReported: number | null;
  outagesReported: number | null;
  rawItems: IFactorTileItem[];
  stateTotals: Partial<Record<NewEnglandStateCode, { out: number; served: number }>>;
}

const SHARED_CRAWL_TTL_MS = 45_000;
const sharedCrawlCache = new Map<
  string,
  { expiresAt: number; promise: Promise<SharedCrawlSnapshot> }
>();

/**
 * Classifies a WGS84 coordinate inside Eversource's 3-state territory into CT, MA, or NH,
 * accounting for the Southwick Jog, Cape Cod / Islands, and the Merrimack Valley NH curve.
 */
export function classifyNewEnglandState(lat: number, lng: number): NewEnglandStateCode {
  // 1. MA vs NH boundary
  if (lng <= -71.32) {
    if (lat >= 42.697) return 'NH';
  } else if (lng <= -71.18) {
    if (lat >= 42.73) return 'NH';
  } else if (lng <= -71.04) {
    if (lat >= 42.825) return 'NH';
  } else if (lat >= 42.868) {
    return 'NH';
  }

  // 2. East of CT-RI border (-71.787) is always Eastern MA / Cape Cod / Islands in Eversource
  if (lng > -71.787) {
    return 'MA';
  }

  // 3. Southwick Jog (Southwick, MA dips south to 42.000 between -72.831 and -72.735)
  if (lng >= -72.831 && lng <= -72.735 && lat >= 42.0) {
    return 'MA';
  }

  // 4. CT vs MA northern border (steps slightly south from 42.050 in W/Central CT to 42.015 in NE CT)
  const ctNorthLat = lng > -72.1 ? 42.024 : 42.05;
  return lat <= ctNorthLat ? 'CT' : 'MA';
}

function readNum(v: number | { val?: number } | undefined): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object' && typeof v.val === 'number' && Number.isFinite(v.val)) {
    return v.val;
  }
  return 0;
}

function extractStateTotalsFromReport(
  parsed: IFactorReportFile | null
): Partial<Record<NewEnglandStateCode, { out: number; served: number }>> {
  if (!parsed?.file_data) return {};
  const out: Partial<Record<NewEnglandStateCode, { out: number; served: number }>> = {};

  const visit = (nodes?: IFactorReportAreaNode[]) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      const name = (node.area_name ?? '').trim().toLowerCase();
      let matched: NewEnglandStateCode | null = null;
      if (name === 'connecticut' || name === 'ct') matched = 'CT';
      else if (name === 'new hampshire' || name === 'nh') matched = 'NH';
      else if (
        name === 'massachusetts' ||
        name === 'ma' ||
        name === 'eastern massachusetts' ||
        name === 'western massachusetts' ||
        name === 'ema' ||
        name === 'wma'
      ) {
        matched = 'MA';
      }

      const served =
        typeof node.cust_s === 'number' && node.cust_s > 0
          ? node.cust_s
          : typeof node.total_custs === 'number' && node.total_custs > 0
            ? node.total_custs
            : 0;
      const affected = readNum(node.cust_a ?? node.custs_out);

      if (matched && served > 0) {
        const cur = out[matched] ?? { out: 0, served: 0 };
        cur.out += affected;
        cur.served += served;
        out[matched] = cur;
      } else if (node.areas) {
        visit(node.areas);
      }
    }
  };

  visit(parsed.file_data.areas ?? parsed.file_data.curr_custs_aff?.areas);
  return out;
}

function mergeStateTotals(
  reports: Array<IFactorReportFile | null>
): Partial<Record<NewEnglandStateCode, { out: number; served: number }>> {
  const merged: Partial<Record<NewEnglandStateCode, { out: number; served: number }>> = {};
  for (const report of reports) {
    const partial = extractStateTotalsFromReport(report);
    for (const code of Object.keys(partial) as NewEnglandStateCode[]) {
      const entry = partial[code];
      if (!entry) continue;
      const cur = merged[code] ?? { out: 0, served: 0 };
      cur.out += entry.out;
      cur.served += entry.served;
      merged[code] = cur;
    }
  }
  return merged;
}

const EVERSOURCE_REPORT_FILES = [
  'report_conn.json',
  'report_east.json',
  'report_west.json',
  'report_hampshire.json',
] as const;

export class IFactorStormCenterAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: Required<
    Pick<IFactorAdapterConfig, 'startZoom' | 'maxClusterZoom' | 'tileConcurrency'>
  > &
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

  private getSharedOrDirectCrawl(): Promise<SharedCrawlSnapshot> {
    const base = this.cfg.intervalDataBaseUrl.replace(/\/+$/, '');
    const crawlBbox = this.cfg.crawlBbox ?? this.cfg.bbox;
    const cacheKey = `${base}|${crawlBbox.join(',')}`;
    const now = Date.now();
    const cached = sharedCrawlCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.promise;
    }

    const promise = this.executeCrawl(base, crawlBbox).catch((err) => {
      sharedCrawlCache.delete(cacheKey);
      throw err;
    });
    sharedCrawlCache.set(cacheKey, {
      expiresAt: now + SHARED_CRAWL_TTL_MS,
      promise,
    });
    return promise;
  }

  private async executeCrawl(
    base: string,
    crawlBbox: [number, number, number, number]
  ): Promise<SharedCrawlSnapshot> {
    const metadata = await fetchJson<IFactorMetadata>(`${base}/metadata.json`);
    if (!metadata?.directory) {
      throw new Error(`iFactor metadata.json missing directory for ${this.meta.utility_id}`);
    }

    const dirUrl = `${base}/${metadata.directory}`;
    const [summary, ...stateReports] = await Promise.all([
      fetchJson<IFactorSummary>(`${dirUrl}/data.json`, { allow404: true }),
      ...(this.cfg.stateFilter
        ? EVERSOURCE_REPORT_FILES.map((fn) =>
            fetchJson<IFactorReportFile>(`${dirUrl}/${fn}`, {
              allow404: true,
              retries: 0,
              timeoutMs: 8000,
            }).catch(() => null)
          )
        : []),
    ]);

    const stateTotals = mergeStateTotals(stateReports);

    const sf = summary?.summaryFileData;
    const customersServed =
      typeof sf?.total_cust_s === 'number' && sf.total_cust_s > 0 ? sf.total_cust_s : null;
    const customersAffectedReported =
      typeof sf?.total_cust_a?.val === 'number' ? sf.total_cust_a.val : null;
    const outagesReported =
      typeof sf?.total_outages === 'number' ? sf.total_outages : null;
    const sourceUpdatedAt = toIsoUtc(sf?.date_generated);

    if (outagesReported === 0) {
      return {
        sourceUpdatedAt,
        customersServed,
        customersAffectedReported: 0,
        outagesReported: 0,
        rawItems: [],
        stateTotals,
      };
    }

    const initialQuadkeys = bboxToQuadkeys(crawlBbox, this.cfg.startZoom);
    const rawItems = await this.collectLeafOutages(dirUrl, initialQuadkeys);

    return {
      sourceUpdatedAt,
      customersServed,
      customersAffectedReported,
      outagesReported,
      rawItems,
      stateTotals,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const crawl = await this.getSharedOrDirectCrawl();

    const outages = this.normalizeItems(
      crawl.rawItems,
      crawl.sourceUpdatedAt,
      ingestedAt
    );

    if (this.cfg.stateFilter) {
      const st = crawl.stateTotals[this.cfg.stateFilter];
      const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
      return {
        source_updated_at: crawl.sourceUpdatedAt,
        customers_served: st && st.served > 0 ? st.served : null,
        customers_affected_reported: st ? Math.max(st.out, extractedCust) : extractedCust,
        outages_reported: outages.length,
        outages,
      };
    }

    return {
      source_updated_at: crawl.sourceUpdatedAt,
      customers_served: crawl.customersServed,
      customers_affected_reported: crawl.customersAffectedReported,
      outages_reported: crawl.outagesReported,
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

      if (this.cfg.stateFilter) {
        if (!location) continue;
        if (classifyNewEnglandState(location.lat, location.lng) !== this.cfg.stateFilter) {
          continue;
        }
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
