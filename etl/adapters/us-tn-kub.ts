/**
 * Knoxville Utilities Board (KUB) — Direct Electric Outage JSON Adapter
 *
 * Official public JSON feed powering https://www.kub.org/outage/map:
 *   GET https://www.kub.org/outage-data/data.json
 *
 * Strictly electric-only (reads electricOutages & electricOutageInfo; KUB also
 * operates gas, water, and wastewater systems which are excluded from this feed).
 * Outage point coordinates (x, y) are published in WKID 2915
 * (NAD83(HARN) / Tennessee, US survey feet) and projected to WGS84.
 *
 * Always poll the official utility source directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const KUB_DATA_URL = 'https://www.kub.org/outage-data/data.json';

// EPSG:2915 — NAD83(HARN) / Tennessee (ftUS), Lambert Conformal Conic (2SP)
const GRS80_A = 6_378_137.0;
const GRS80_F = 1 / 298.257222101;
const GRS80_E = Math.sqrt(2 * GRS80_F - GRS80_F * GRS80_F);
const DEG = Math.PI / 180;
const FT_US_TO_M = 1200 / 3937;
const PHI1 = 35.25 * DEG;             // 35°15'N
const PHI2 = (36 + 25 / 60) * DEG;    // 36°25'N
const PHI0 = (34 + 20 / 60) * DEG;    // 34°20'N
const LAM0 = -86.0 * DEG;             // 86°00'W
const FALSE_E_M = 600_000.0;
const FALSE_N_M = 0.0;

function lccM(phi: number): number {
  const s = Math.sin(phi);
  return Math.cos(phi) / Math.sqrt(1 - GRS80_E * GRS80_E * s * s);
}

function lccT(phi: number): number {
  const s = Math.sin(phi);
  const es = GRS80_E * s;
  return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - es) / (1 + es), GRS80_E / 2);
}

const LCC_M1 = lccM(PHI1);
const LCC_M2 = lccM(PHI2);
const LCC_T1 = lccT(PHI1);
const LCC_T2 = lccT(PHI2);
const LCC_T0 = lccT(PHI0);
const LCC_N = (Math.log(LCC_M1) - Math.log(LCC_M2)) / (Math.log(LCC_T1) - Math.log(LCC_T2));
const LCC_F = LCC_M1 / (LCC_N * Math.pow(LCC_T1, LCC_N));
const LCC_RHO0 = GRS80_A * LCC_F * Math.pow(LCC_T0, LCC_N);

export function epsg2915ToWgs84(xFtUs: number, yFtUs: number): GeoPoint | null {
  if (!Number.isFinite(xFtUs) || !Number.isFinite(yFtUs)) return null;
  // Fallback if feed ever returns WGS84 directly
  if (Math.abs(xFtUs) <= 180 && Math.abs(yFtUs) <= 90 && !(xFtUs === 0 && yFtUs === 0)) {
    return { lat: Number(yFtUs.toFixed(6)), lng: Number(xFtUs.toFixed(6)) };
  }
  const xM = xFtUs * FT_US_TO_M - FALSE_E_M;
  const yM = yFtUs * FT_US_TO_M - FALSE_N_M;
  const dy = LCC_RHO0 - yM;
  const rho = Math.sign(LCC_N) * Math.hypot(xM, dy);
  if (rho === 0) return null;
  const theta = Math.atan2(xM, dy);
  const t = Math.pow(rho / (GRS80_A * LCC_F), 1 / LCC_N);
  let phi = Math.PI / 2 - 2 * Math.atan(t);
  for (let i = 0; i < 8; i++) {
    const es = GRS80_E * Math.sin(phi);
    const next = Math.PI / 2 - 2 * Math.atan(t * Math.pow((1 - es) / (1 + es), GRS80_E / 2));
    if (Math.abs(next - phi) < 1e-11) {
      phi = next;
      break;
    }
    phi = next;
  }
  const lam = theta / LCC_N + LAM0;
  const lat = phi / DEG;
  const lng = lam / DEG;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

interface KubElectricOutage {
  id?: string | number | null;
  customerCount?: number | string | null;
  x?: number | string | null;
  y?: number | string | null;
  reportedDateTime?: string | null;
  estimatedRestoreTime?: string | null;
  statusMessage?: string | null;
  outageMapMessage?: string | null;
  ertProvided?: boolean | null;
}

interface KubDataResponse {
  electricOutages?: KubElectricOutage[] | null;
  electricOutageInfo?: {
    lastUpdated?: string | null;
    totalElectricCustomers?: number | null;
    electricCustomersWithoutPower?: number | null;
  } | null;
  stormMode?: string | null;
}

export interface KubAdapterConfig {
  bbox?: [number, number, number, number];
}

export class KubOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;

  constructor(cfg: KubAdapterConfig = {}) {
    this.meta = {
      utility_id: 'us-tn-kub',
      utility_name: 'Knoxville Utilities Board (KUB)',
      country: 'US',
      region: 'US-TN',
      source_platform: 'kub-json',
      bbox: cfg.bbox ?? [35.7973, -84.1222, 36.3776, -83.5089],
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<KubDataResponse>(KUB_DATA_URL, { timeoutMs: 15_000 });
    if (!data || !Array.isArray(data.electricOutages)) {
      throw new Error('KUB data.json did not return an electricOutages array');
    }

    const sourceUpdatedAt = toIsoUtc(data.electricOutageInfo?.lastUpdated) ?? ingestedAt;
    const bbox = this.meta.bbox;
    const dedup = new Map<string, NormalizedOutage>();

    for (const item of data.electricOutages) {
      if (!item || typeof item !== 'object') continue;
      const x = Number(item.x);
      const y = Number(item.y);
      const location =
        item.x !== undefined && item.x !== null && item.y !== undefined && item.y !== null
          ? epsg2915ToWgs84(x, y)
          : null;

      if (bbox && location) {
        const [minLat, minLng, maxLat, maxLng] = bbox;
        if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) {
          continue;
        }
      }

      const custNum = Number(item.customerCount);
      const customers =
        item.customerCount !== undefined && item.customerCount !== null && Number.isFinite(custNum)
          ? Math.max(0, Math.round(custNum))
          : null;

      const rawId = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
      const sourceOutageId = rawId || stableHash([item.x, item.y, item.reportedDateTime, item.customerCount].join('|'));
      if (dedup.has(sourceOutageId)) continue;

      const statusRaw = cleanText(item.outageMapMessage) ?? cleanText(item.statusMessage);
      const outageType = 'unplanned';

      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Knoxville',
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(statusRaw, outageType),
        cause_raw: statusRaw,
        crew_status: statusRaw ? normalizeCrewStatus(statusRaw) : 'unknown',
        crew_status_raw: statusRaw,
        start_time: toIsoUtc(item.reportedDateTime),
        etr: item.ertProvided === false ? null : toIsoUtc(item.estimatedRestoreTime),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          storm_mode: data.stormMode ?? null,
        },
      });
    }

    const outages = Array.from(dedup.values());
    const totalServed = data.electricOutageInfo?.totalElectricCustomers;
    const summaryCustOut = data.electricOutageInfo?.electricCustomersWithoutPower;

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served:
        typeof totalServed === 'number' && Number.isFinite(totalServed) && totalServed > 0
          ? Math.round(totalServed)
          : null,
      customers_affected_reported:
        typeof summaryCustOut === 'number' && Number.isFinite(summaryCustOut) && summaryCustOut >= 0
          ? Math.round(summaryCustOut)
          : outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
      outages,
    };
  }
}
