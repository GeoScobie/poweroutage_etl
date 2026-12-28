/**
 * Vermont municipal utilities — shared VTOutages adapter
 *
 * VTOutages (https://vtoutages.org/) is Vermont's joint utility-operated statewide
 * outage portal, linked by the Vermont Department of Public Service as the official
 * statewide outage map. The small municipal departments below do not publish their
 * own outage maps (their VTOutages `url` is null).
 *
 * Live endpoint (zero-auth JSON):
 *   GET https://api.vtoutages.com/outage/utility?expand=county
 *   -> [{ utilityId, name, code, totalCustomers, totalEvents, asOfDate,
 *         counties: [{ countyId, name, code, customerCount }] }]
 *   totalCustomers / totalEvents / customerCount are strings ("165", "0").
 *
 * The per-utility breakdown stops at counties[]; /outage/town is statewide only and
 * is not keyed to a utility, so county rows are the finest per-utility detail.
 *
 * Twelve adapter instances (one per municipal utility_id) share ONE cached,
 * in-flight-deduplicated fetch per ETL cycle.
 *
 * Matching is by VTOutages `code`, never by name/description: the VTOutages
 * /utility metadata labels code "johnson" as "Barton Electric".
 *
 * Excluded on purpose:
 *   - gmp, vec, wec, stowe: already covered by their own direct adapters.
 *   - ludlow: stale asOfDate (2024-08-05); stays on ODIN (EIA 11305 not suppressed).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, toIsoUtc } from '../utils/normalize.ts';

export const VTOUTAGES_UTILITY_URL = 'https://api.vtoutages.com/outage/utility?expand=county';

/** Shared-cache lifetime; shorter than the minimum watch interval (300 s) and longer than one cycle. */
export const VTOUTAGES_CACHE_TTL_MS = 120_000;

/** Reject utility rows whose asOfDate is older than this so ODIN fallback can take over. */
export const VTOUTAGES_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

const VT_BBOX: [number, number, number, number] = [42.72, -73.45, 45.02, -71.46];

/** US Census TIGERweb county internal points (WGS84), keyed by VTOutages county code. */
export const VT_COUNTY_POINTS: Readonly<Record<string, { name: string; lat: number; lng: number }>> = {
  addison: { name: 'Addison', lat: 44.031248, lng: -73.141581 },
  bennington: { name: 'Bennington', lat: 43.035328, lng: -73.111496 },
  caledonia: { name: 'Caledonia', lat: 44.468791, lng: -72.112168 },
  chittenden: { name: 'Chittenden', lat: 44.464859, lng: -73.069943 },
  essex: { name: 'Essex', lat: 44.724021, lng: -71.732736 },
  franklin: { name: 'Franklin', lat: 44.858964, lng: -72.909402 },
  grandisle: { name: 'Grand Isle', lat: 44.801787, lng: -73.300759 },
  lamoille: { name: 'Lamoille', lat: 44.611192, lng: -72.632659 },
  orange: { name: 'Orange', lat: 44.003373, lng: -72.369579 },
  orleans: { name: 'Orleans', lat: 44.828442, lng: -72.25163 },
  rutland: { name: 'Rutland', lat: 43.612399, lng: -73.060304 },
  washington: { name: 'Washington', lat: 44.288582, lng: -72.629292 },
  windham: { name: 'Windham', lat: 42.995278, lng: -72.721867 },
  windsor: { name: 'Windsor', lat: 43.572447, lng: -72.598814 },
};

export interface VtOutagesUtilityConfig {
  utility_id: string;
  utility_name: string;
  /** VTOutages utility `code` (matched exactly, case-insensitive). */
  code: string;
  /** HIFLD Electric Retail Service Territories extent [south, west, north, east]. */
  bbox: [number, number, number, number];
  eia: string;
}

/** The 12 active net-new Vermont municipal utilities (48,160 GridAudit tracked customers). */
export const VTOUTAGES_MUNICIPAL_UTILITIES: readonly VtOutagesUtilityConfig[] = [
  { utility_id: 'us-vt-burlington', utility_name: 'Burlington Electric Dept', code: 'bed', bbox: [44.437551, -73.276914, 44.538411, -73.178842], eia: '2548' },
  { utility_id: 'us-vt-lyndonville', utility_name: 'Lyndonville Electric Dept', code: 'lyndonville', bbox: [44.469205, -72.206276, 44.75834, -71.793843], eia: '11359' },
  { utility_id: 'us-vt-hardwick', utility_name: 'Hardwick Electric Dept', code: 'hardwick', bbox: [44.48937, -72.380623, 44.516618, -72.347429], eia: '8104' },
  { utility_id: 'us-vt-villagemorrisville', utility_name: 'Village of Morrisville Water & Light Dept', code: 'morrisville', bbox: [44.544492, -72.610706, 44.571544, -72.571962], eia: '12989' },
  { utility_id: 'us-vt-swantonvillage', utility_name: 'Swanton Village Electric', code: 'swanton', bbox: [44.912259, -73.189176, 45.011877, -73.007701], eia: '18371' },
  { utility_id: 'us-vt-bartonvillage', utility_name: 'Barton Village Electric Dept', code: 'barton', bbox: [44.739843, -72.1931, 44.756029, -72.158507], eia: '1299' },
  { utility_id: 'us-vt-villagenorthfield', utility_name: 'Village of Northfield Electric Dept', code: 'northfield', bbox: [44.109831, -72.708087, 44.199613, -72.620039], eia: '13789' },
  { utility_id: 'us-vt-enosburgfalls', utility_name: 'Enosburg Falls Electric & Water Dept', code: 'enosburg', bbox: [44.886684, -72.823146, 44.925162, -72.782148], eia: '5915' },
  { utility_id: 'us-vt-villagejacksonville', utility_name: 'Village of Jacksonville Electric Dept', code: 'jacksonville', bbox: [42.788248, -72.832392, 42.807324, -72.807098], eia: '9610' },
  { utility_id: 'us-vt-villagejohnson', utility_name: 'Village of Johnson Electric Dept', code: 'johnson', bbox: [44.628059, -72.691702, 44.644614, -72.664069], eia: '9806' },
  { utility_id: 'us-vt-villageorleans', utility_name: 'Village of Orleans', code: 'orleans', bbox: [44.801204, -72.212642, 44.818471, -72.186093], eia: '14261' },
  { utility_id: 'us-vt-villagehydepark', utility_name: 'Village of Hyde Park', code: 'hydepark', bbox: [44.585538, -72.629212, 44.608927, -72.594754], eia: '9144' },
];

interface VtCountyRow {
  countyId?: number | string | null;
  name?: string | null;
  code?: string | null;
  customerCount?: string | number | null;
}

export interface VtUtilityRow {
  utilityId?: number | string | null;
  name?: string | null;
  code?: string | null;
  totalCustomers?: string | number | null;
  totalEvents?: string | number | null;
  asOfDate?: string | null;
  counties?: VtCountyRow[] | null;
}

function parseCount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function inside(p: GeoPoint, b: [number, number, number, number]): boolean {
  return p.lat >= b[0] && p.lat <= b[2] && p.lng >= b[1] && p.lng <= b[3];
}

function territoryCentroid(b: [number, number, number, number]): GeoPoint {
  return {
    lat: Number(((b[0] + b[2]) / 2).toFixed(6)),
    lng: Number(((b[1] + b[3]) / 2).toFixed(6)),
  };
}

// ---- Shared fetch cache -----------------------------------------------------

let cached: { rows: VtUtilityRow[]; fetchedAt: number } | null = null;
let inflight: Promise<VtUtilityRow[]> | null = null;

/** Test helper: clears the shared VTOutages cache. */
export function resetVtOutagesCache(): void {
  cached = null;
  inflight = null;
}

export async function getVtOutagesUtilities(now = Date.now()): Promise<VtUtilityRow[]> {
  if (cached && now - cached.fetchedAt < VTOUTAGES_CACHE_TTL_MS) return cached.rows;
  if (inflight) return inflight;
  inflight = (async () => {
    const raw = await fetchJson<unknown>(VTOUTAGES_UTILITY_URL, { timeoutMs: 20_000 });
    if (!Array.isArray(raw)) throw new Error('VTOutages utility feed did not return an array');
    const rows = raw as VtUtilityRow[];
    cached = { rows, fetchedAt: Date.now() };
    return rows;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

// ---- Parsing ----------------------------------------------------------------

export function parseVtOutagesUtility(
  rows: VtUtilityRow[],
  cfg: VtOutagesUtilityConfig,
  ingestedAt: string,
  nowMs = Date.now()
): AdapterExtractResult {
  const code = cfg.code.toLowerCase();
  const row = rows.find((r) => typeof r?.code === 'string' && r.code.trim().toLowerCase() === code);
  if (!row) throw new Error(`VTOutages feed has no utility with code "${cfg.code}"`);

  const asOf = toIsoUtc(row.asOfDate);
  if (!asOf) throw new Error(`VTOutages ${cfg.code} has no valid asOfDate`);
  const ageMs = nowMs - Date.parse(asOf);
  if (ageMs > VTOUTAGES_MAX_AGE_MS) {
    throw new Error(`VTOutages ${cfg.code} is stale (asOfDate ${asOf})`);
  }

  const total = parseCount(row.totalCustomers);
  if (total === null) throw new Error(`VTOutages ${cfg.code} has an invalid totalCustomers`);
  const events = parseCount(row.totalEvents);

  const base = {
    utility_id: cfg.utility_id,
    utility_name: cfg.utility_name,
    source_platform: 'vtoutages',
    country: 'US',
    region: 'US-VT',
    outage_type: 'unplanned' as const,
    customers_affected_masked: false,
    cause_category: 'unknown' as const,
    cause_raw: null,
    crew_status: 'unknown' as const,
    crew_status_raw: null,
    start_time: null,
    etr: null,
    source_updated_at: asOf,
    ingested_at: ingestedAt,
    polygon: null,
  };

  const fallbackPoint = territoryCentroid(cfg.bbox);
  const byCounty = new Map<string, { name: string; customers: number; point: GeoPoint; placed: string }>();
  let countySum = 0;

  for (const c of Array.isArray(row.counties) ? row.counties : []) {
    const customers = parseCount(c?.customerCount);
    if (customers === null || customers <= 0) continue;
    const rawName = cleanText(c?.name);
    const key = (cleanText(c?.code) ?? rawName ?? '')
      .toLowerCase()
      .replace(/ county$/, '')
      .replace(/[^a-z]/g, '');
    if (!key) continue;
    const known = VT_COUNTY_POINTS[key];
    const countyPoint = known ? { lat: known.lat, lng: known.lng } : null;
    const useCounty = countyPoint !== null && inside(countyPoint, cfg.bbox) && inside(countyPoint, VT_BBOX);
    const point = useCounty ? countyPoint! : fallbackPoint;
    const existing = byCounty.get(key);
    if (existing) {
      existing.customers += customers;
    } else {
      byCounty.set(key, {
        name: known?.name ?? rawName ?? key,
        customers,
        point,
        placed: useCounty ? 'county_internal_point' : 'territory_centroid',
      });
    }
    countySum += customers;
  }

  const outages: NormalizedOutage[] = [];
  for (const [key, c] of byCounty) {
    const sourceId = `county-${key}`;
    outages.push({
      ...base,
      id: `${cfg.utility_id}:${sourceId}`,
      source_outage_id: sourceId,
      municipality: `${c.name} County`,
      area: `${c.name} County`,
      customers_affected: c.customers,
      location: c.point,
      metadata: { vtoutages_code: cfg.code, county_code: key, placement: c.placed, eia_id: cfg.eia },
    });
  }

  // Customers reported without a county breakdown (or a county shortfall) -> one territory record.
  const remainder = total - countySum;
  if (remainder > 0) {
    const sourceId = 'territory';
    outages.push({
      ...base,
      id: `${cfg.utility_id}:${sourceId}`,
      source_outage_id: sourceId,
      municipality: null,
      area: cfg.utility_name,
      customers_affected: remainder,
      location: fallbackPoint,
      metadata: { vtoutages_code: cfg.code, placement: 'territory_centroid', eia_id: cfg.eia },
    });
  }

  return {
    source_updated_at: asOf,
    customers_served: null,
    customers_affected_reported: total,
    outages_reported: events ?? outages.length,
    outages,
  };
}

export class VtOutagesUtilityAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: VtOutagesUtilityConfig;

  constructor(cfg: VtOutagesUtilityConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: 'US-VT',
      source_platform: 'vtoutages',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const rows = await getVtOutagesUtilities();
    return parseVtOutagesUtility(rows, this.cfg, ingestedAt);
  }
}

export function createVtOutagesMunicipalAdapters(): VtOutagesUtilityAdapter[] {
  return VTOUTAGES_MUNICIPAL_UTILITIES.map((cfg) => new VtOutagesUtilityAdapter(cfg));
}
