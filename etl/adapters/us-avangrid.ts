/**
 * Avangrid Operating Companies (NYSEG, RG&E) — Direct Outage Map API Adapter
 *
 * Official spatial JSON feed behind Avangrid's outage maps
 * (https://portal.nyseg.com/outages/map, https://portal.rge.com/outages/map,
 * micro-frontend app-mfe-outage-list-map):
 *   GET https://apim.avangrid.com/{opco}/v1/public/outagedata?filter=town
 *   Header: Ocp-Apim-Subscription-Key (public key embedded in the portal bundle)
 *
 * Returns GeoJSON FeatureCollection with town-level point coordinates, customers
 * served, customers out, incident count, county, and estimated restoration.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { localDateTimeToIsoUtc, stableHash } from '../utils/normalize.ts';

export interface AvangridAdapterConfig {
  utility_id: string;
  utility_name: string;
  region: string;
  /** Avangrid operating company path segment (e.g. 'nyseg', 'rge') */
  opco: string;
  /** Public Azure APIM subscription key from the utility's portal bundle */
  apiKey: string;
  /** Optional environment variable name that can override apiKey */
  apiKeyEnvVar?: string;
  /** Public outage map URL for attribution */
  sourceUrl: string;
  /** IANA timezone for local timestamps (default: America/New_York) */
  timezone?: string;
  /** Valid WGS84 bounding box [minLat, minLng, maxLat, maxLng] */
  bbox: [number, number, number, number];
}

interface AvangridFeature {
  type?: string;
  id?: string;
  properties?: {
    level?: string;
    opco?: string;
    county?: string;
    town?: string;
    customers?: number | string;
    Outages?: number | string;
    outages?: number | string;
    incidents?: number | string;
    EstRest?: string;
  };
  geometry?: { type?: string; coordinates?: unknown } | null;
}

interface AvangridApiResponse {
  lastUpdated?: string;
  customers?: number | string;
  outages?: number | string | null;
  incidents?: number | string;
  features?: AvangridFeature[];
}

function toCount(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[^0-9]/g, '');
    return cleaned ? Number.parseInt(cleaned, 10) : 0;
  }
  return 0;
}

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function parseAvangridTimestamp(raw: string | null | undefined, tz: string): string | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    return localDateTimeToIsoUtc(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] ?? '00'}`, tz);
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
  if (m) {
    let h = Number(m[4]);
    const ap = (m[7] ?? '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return localDateTimeToIsoUtc(
      `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
      tz,
    );
  }
  return null;
}

export class AvangridAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: AvangridAdapterConfig;
  private readonly apiUrl: string;
  private readonly tz: string;

  constructor(cfg: AvangridAdapterConfig) {
    this.cfg = cfg;
    this.apiUrl = `https://apim.avangrid.com/${cfg.opco}/v1/public/outagedata?filter=town`;
    this.tz = cfg.timezone ?? 'America/New_York';
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      source_platform: 'avangrid-apim',
      bbox: cfg.bbox,
    };
  }

  private validPoint(geom: AvangridFeature['geometry']): GeoPoint | null {
    if (!geom || geom.type !== 'Point' || !Array.isArray(geom.coordinates)) return null;
    const [lng, lat] = geom.coordinates as unknown[];
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;
    const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
    if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) return null;
    return { lat, lng };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const subKey = (this.cfg.apiKeyEnvVar && process.env[this.cfg.apiKeyEnvVar]) || this.cfg.apiKey;

    const payload = await fetchJson<AvangridApiResponse>(this.apiUrl, {
      timeoutMs: 12_000,
      headers: {
        'Ocp-Apim-Subscription-Key': subKey,
        Accept: 'application/json',
      },
    });

    if (!payload) {
      throw new Error(`Avangrid API returned empty response for ${this.cfg.opco}`);
    }

    const sourceUpdatedAt = parseAvangridTimestamp(payload.lastUpdated, this.tz) ?? ingestedAt;
    const features = Array.isArray(payload.features) ? payload.features : [];
    const outages: NormalizedOutage[] = [];
    const countyMap = new Map<string, { served: number; out: number; incidents: number; sumLat: number; sumLng: number; pts: number }>();

    for (const feat of features) {
      const p = feat.properties;
      if (!p) continue;
      if (p.level && p.level.toLowerCase() !== 'town') continue;

      const countyRaw = (p.county ?? '').trim();
      const townRaw = (p.town ?? '').trim();
      const served = toCount(p.customers);
      const custOut = toCount(p.Outages ?? p.outages);
      const incCount = toCount(p.incidents);
      const loc = this.validPoint(feat.geometry);

      if (countyRaw) {
        const key = titleCase(countyRaw);
        const cur = countyMap.get(key) ?? { served: 0, out: 0, incidents: 0, sumLat: 0, sumLng: 0, pts: 0 };
        cur.served += served;
        cur.out += custOut;
        cur.incidents += incCount || (custOut > 0 ? 1 : 0);
        if (loc) {
          cur.sumLat += loc.lat;
          cur.sumLng += loc.lng;
          cur.pts += 1;
        }
        countyMap.set(key, cur);
      }

      if (custOut <= 0 || !loc) continue;

      const countyLabel = countyRaw ? `${titleCase(countyRaw)} County` : null;
      const townLabel = townRaw ? titleCase(townRaw) : countyLabel;
      const estRestRaw = (p.EstRest ?? '').trim();
      const etr = estRestRaw && !/assessing/i.test(estRestRaw)
        ? parseAvangridTimestamp(estRestRaw, this.tz)
        : null;

      const rawId = feat.id || `${countyRaw || 'unknown'}:${townRaw || 'town'}`;
      outages.push({
        id: `${this.cfg.utility_id}:${stableHash(rawId)}`,
        source_outage_id: rawId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: this.cfg.region,
        municipality: townLabel,
        area: countyLabel,
        outage_type: 'unplanned',
        customers_affected: custOut,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: estRestRaw || null,
        start_time: null,
        etr,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: loc,
        polygon: null,
      });
    }

    const countyAreas: AdapterCountyArea[] = [];
    for (const [county, totals] of countyMap.entries()) {
      countyAreas.push({
        country: 'US',
        region: this.cfg.region,
        name: `${county} County`,
        area_type: 'county',
        outages_count: totals.incidents,
        customers_affected: totals.out,
        customers_served: totals.served > 0 ? totals.served : null,
        location: totals.pts > 0 ? { lat: totals.sumLat / totals.pts, lng: totals.sumLng / totals.pts } : null,
      });
    }

    const customersServed = toCount(payload.customers);
    const customersOutReported = toCount(payload.outages);
    const incidentsReported = toCount(payload.incidents);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: customersServed > 0 ? customersServed : null,
      customers_affected_reported: customersOutReported,
      outages_reported: incidentsReported || outages.length,
      outages,
      county_areas: countyAreas.length > 0 ? countyAreas : undefined,
    };
  }
}
