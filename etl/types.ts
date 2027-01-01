/**
 * Canonical Global Power Outage ETL Schema
 * Designed to normalize heterogeneous utility outage feeds worldwide into one uniform schema.
 */

export type OutageType = 'unplanned' | 'planned' | 'unknown';

export type NormalizedCauseCategory =
  | 'weather'
  | 'equipment'
  | 'vegetation'
  | 'wildlife'
  | 'vehicle'
  | 'planned_maintenance'
  | 'grid_supply'
  | 'public_safety'
  | 'under_investigation'
  | 'other'
  | 'unknown';

export type CrewStatusCategory =
  | 'unassigned'
  | 'assigned'
  | 'en_route'
  | 'on_site'
  | 'restoring'
  | 'unknown';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface GeoPolygon {
  type: 'Polygon';
  /** GeoJSON coordinate rings: [[[lng, lat], ...]] */
  coordinates: number[][][];
}

export interface GeoMultiPolygon {
  type: 'MultiPolygon';
  /** GeoJSON coordinates: [[[[lng, lat], ...]]] (polygons > rings > positions) */
  coordinates: number[][][][];
}

/**
 * Single normalized power outage incident.
 */
export interface NormalizedOutage {
  /** Deterministic global ID: "<utility_id>:<source_outage_id>" */
  id: string;
  /** Raw incident/outage identifier from the utility */
  source_outage_id: string;
  /** Utility identifier from registry (e.g., "ca-bc-bchydro") */
  utility_id: string;
  /** Human-readable utility name (e.g., "BC Hydro") */
  utility_name: string;
  /** Platform/protocol used by the adapter (e.g., "kubra-v2", "arcgis", "bc-hydro-json") */
  source_platform: string;
  /** ISO 3166-1 alpha-2 country code (e.g., "CA", "US", "GB") */
  country: string;
  /** ISO 3166-2 subdivision code (e.g., "CA-BC", "CA-ON", "CA-QC") */
  region: string;
  /** Sub-region / district / municipality if provided */
  municipality: string | null;
  /** Street / area / neighborhood description if provided */
  area: string | null;
  /** Unplanned vs planned maintenance outage */
  outage_type: OutageType;
  /** Number of affected customers (null if not disclosed) */
  customers_affected: number | null;
  /** True when utility masks exact count (e.g. "<5" reported as 1 or 4) */
  customers_affected_masked: boolean;
  /** Standardized global cause category for cross-utility analytics */
  cause_category: NormalizedCauseCategory;
  /** Raw cause description from the utility */
  cause_raw: string | null;
  /** Standardized crew dispatch status */
  crew_status: CrewStatusCategory;
  /** Raw crew status text from the utility */
  crew_status_raw: string | null;
  /** Outage start timestamp in ISO-8601 UTC */
  start_time: string | null;
  /** Estimated time of restoration (ETR) in ISO-8601 UTC */
  etr: string | null;
  /** Last updated timestamp reported by the utility in ISO-8601 UTC */
  source_updated_at: string | null;
  /** ETL ingestion timestamp in ISO-8601 UTC */
  ingested_at: string;
  /** Point coordinate (WGS84) */
  location: GeoPoint | null;
  /** Affected area polygon if available (WGS84 GeoJSON Polygon) */
  polygon: GeoPolygon | null;
  /** Optional DisasterDB reverse-geocoder enrichment fields */
  municipality_id?: string | null;
  municipality_type?: string | null;
  census_division?: string | null;
  census_division_id?: string | null;
  geocode_source?: string | null;
  /** Optional provider-specific extra fields */
  metadata?: Record<string, unknown>;
  /**
   * Germany bilingual SEO fields (only set by de-netze-bw, de-swm-munich, de-bbk-nina).
   * Omitted entirely on all other feeds.
   */
  /** Verbatim German outage title/headline from the official feed */
  title_de?: string | null;
  /** Verbatim German description/instruction/status text (null when the feed supplies none) */
  description_de?: string | null;
  /** Verbatim German locality/area/district name from the official feed */
  area_de?: string | null;
  /** English title: official English text when the feed supplies it, otherwise cached de -> en translation */
  title_en?: string | null;
  /** Existing by_county[].id / county change event id, e.g. "US:US-CA:altadena". Omitted when unknown. */
  area_id?: string;
}

/**
 * Utility-level rollup summary returned alongside individual incidents.
 * Especially important for utilities that publish authoritative customer-served
 * and total-customers-out metrics (like Kubra & iFactor) in addition to point data.
 */
export interface UtilitySnapshot {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  source_platform: string;
  status: 'ok' | 'partial' | 'error';
  error?: string;
  duration_ms: number;
  source_updated_at: string | null;
  ingested_at: string;
  /** Total customers served by this utility (live API or registry baseline) */
  customers_served: number | null;
  /** Origin of customers_served value */
  customers_served_source?: 'live_api' | 'registry_baseline' | null;
  /** Authoritative utility-reported total customers out (falls back to sum of records) */
  customers_affected_reported: number | null;
  /** Authoritative utility-reported outage count (falls back to record count) */
  outages_reported: number | null;
  /** Number of individual outage records extracted */
  records_extracted: number;
  /** Sum of customers_affected across extracted records */
  customers_affected_extracted: number;
  /**
   * Planned outages excluded from active totals because their reliable start
   * time is still in the future (omitted when zero).
   */
  upcoming_planned_outages?: number;
  /** Customers attached to upcoming planned outages excluded from active totals (omitted when zero) */
  upcoming_planned_customers?: number;
  outages: NormalizedOutage[];
}

export interface CountyAreaSummary {
  /** Deterministic key: "<country>:<region>:<normalized_name>" */
  id: string;
  country: string;
  region: string;
  name: string;
  area_type: 'county' | 'municipality' | 'area';
  outages_count: number;
  customers_affected: number;
  customers_served: number | null;
  percent_out: number | null;
  utilities: string[];
  location: GeoPoint | null;
  /** Bounding box [minLat, minLng, maxLat, maxLng] */
  bbox?: [number, number, number, number] | null;
  polygon?: GeoPolygon | null;
}

export interface UtilityBreakdownRow {
  utility_id: string;
  utility_name: string;
  parent_utility_id: string | null;
  country: string;
  region: string;
  region_name: string;
  source_platform: string;
  status: 'ok' | 'partial' | 'error';
  error?: string;
  duration_ms: number;
  source_updated_at: string | null;
  outages_count: number;
  customers_out: number;
  customers_tracked: number | null;
  customers_tracked_source: 'live_api' | 'registry_baseline' | null;
  percent_out: number | null;
  /**
   * Planned outages excluded from active totals because their start is in the
   * future. Both upcoming fields are omitted when there are none.
   */
  upcoming_planned_outages?: number;
  /** Customers attached to those upcoming planned outages (separate from customers_out). */
  upcoming_planned_customers?: number;
}

export interface RegionSummary {
  country: string;
  region: string;
  region_name: string;
  utilities_total: number;
  utilities_succeeded: number;
  outages_count: number;
  customers_affected: number;
  customers_served: number | null;
  percent_out: number | null;
  counties_count: number;
  location: GeoPoint | null;
}

export interface RegionCoverage {
  country: string;
  region: string;
  region_name: string;
  status: 'full' | 'partial' | 'uncovered';
  estimated_customer_coverage_pct: number;
  covered_utilities: string[];
  known_gaps: string[];
}

export interface ConsolidatedFeed {
  schema_version: '1.0.0';
  run_id: string;
  generated_at: string;
  duration_ms: number;
  filters: {
    countries?: string[];
    regions?: string[];
    utilities?: string[];
  };
  totals: {
    utilities_queried: number;
    utilities_succeeded: number;
    utilities_failed: number;
    outages_extracted: number;
    customers_affected_extracted: number;
    customers_affected_reported: number;
    customers_tracked: number;
    percent_out: number | null;
  };
  coverage: RegionCoverage[];
  by_region: RegionSummary[];
  by_county: CountyAreaSummary[];
  by_utility: UtilityBreakdownRow[];
  utilities: Omit<UtilitySnapshot, 'outages'>[];
  outages: NormalizedOutage[];
}

export interface AdapterMetadata {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  source_platform: string;
  /** Approximate service territory bounding box [minLat, minLng, maxLat, maxLng] */
  bbox?: [number, number, number, number];
  /** Country exit to use, e.g. "US". Resolved via EGRESS_PROXY_<CC>. */
  egress?: string;
}

export interface AdapterCountyArea {
  country: string;
  region: string;
  name: string;
  area_type: 'county' | 'municipality' | 'area';
  outages_count: number;
  customers_affected: number;
  customers_served: number | null;
  location: GeoPoint | null;
  bbox?: [number, number, number, number] | null;
  polygon?: GeoPolygon | null;
}

export interface AdapterExtractResult {
  source_updated_at: string | null;
  customers_served: number | null;
  customers_affected_reported: number | null;
  outages_reported: number | null;
  outages: NormalizedOutage[];
  county_areas?: AdapterCountyArea[];
  /** Internal: HEDNO prefectures whose feed has not been loaded yet (gradual cache fill). */
  hedno_unloaded?: { planned: string[]; faults: string[] };
  /** Internal ODIN records held back until the pipeline knows which direct adapters succeeded. */
  odin_fallback_candidates?: NormalizedOutage[];
}

/**
 * Optional utility service-territory polygon published by an adapter.
 * Kept out of the outage snapshots / consolidated feed (it can be MBs) and written
 * as a separate service-territories GeoJSON file by the CLI.
 */
export interface CoverageAreaResult {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  source_platform: string;
  /** ISO-8601 UTC time the polygon was downloaded from the source */
  fetched_at: string;
  /** True when served from the on-disk daily cache */
  from_cache: boolean;
  properties?: Record<string, unknown>;
  geometry: GeoMultiPolygon;
}

export interface OutageAdapter {
  readonly meta: AdapterMetadata;
  fetch(): Promise<AdapterExtractResult>;
  /** Optional: service territory polygon, cached under cacheDir (refreshed daily by the adapter) */
  fetchCoverageArea?(cacheDir: string): Promise<CoverageAreaResult | null>;
}
