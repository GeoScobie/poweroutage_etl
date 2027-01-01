/**
 * Core Power Outage ETL Pipeline Orchestrator
 *
 * Extract  : Runs selected utility adapters concurrently with per-utility fault isolation.
 * Transform: Deduplicates records, optionally excludes planned outages, sorts by severity,
 *            and computes authoritative regional (State/Province), county/municipality,
 *            and per-utility rollups including Customers Out & Customers Tracked.
 * Load     : Returns a canonical ConsolidatedFeed ready for file sinks, queues, or DB loaders.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CUSTOMERS_TRACKED_BASELINE,
  getRegionCentroid,
  getRegionName,
} from './registry/customers-tracked.ts';
import { getRegionCoverage, selectAdapters, type RegistryFilter } from './registry/index.ts';
import type {
  AdapterCountyArea,
  ConsolidatedFeed,
  CountyAreaSummary,
  NormalizedOutage,
  OutageAdapter,
  RegionSummary,
  UtilityBreakdownRow,
  UtilitySnapshot,
} from './types.ts';
import { mapWithConcurrency } from './utils/http.ts';
import { runWithAdapterEgress } from './utils/egress.ts';
import { setCountyUtilityIds, utilityRowId } from './utils/feedUtilityIds.ts';
import { assignOutageAreaIds, countyAreaId, outageAreaId, primaryLocality } from './utils/countyIds.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility, OdinAdapter } from './adapters/odin.ts';
import {
  evaluateOutageStatus,
  normalizeOutageStatuses,
  statusStatsChanged,
  type StatusNormalizationStats,
} from './utils/outage-status.ts';
import { assignPepcoRegions, pepcoFallbackServed } from './adapters/us-md-pepco.ts';
import { enrichMissingMunicipalities } from './utils/geocode-canada.ts';
import { applyGermanTitleTranslations } from './utils/translate-de.ts';

export interface PipelineOptions extends RegistryFilter {
  /**
   * Maximum number of utility adapters to run simultaneously
   * (default: ETL_CONCURRENCY env var, else 20)
   */
  concurrency?: number;
  /**
   * Hard timeout in ms for each adapter's fetch() (default: ETL_ADAPTER_TIMEOUT_MS
   * env var, else 30_000). A timed-out adapter is treated like a fetch error
   * (carry-forward applies when available).
   */
  adapterTimeoutMs?: number;
  /** Whether to include planned maintenance outages (default: true) */
  includePlanned?: boolean;
  /** Optional custom adapter list (overrides registry selection) */
  adapters?: OutageAdapter[];
  /** Directory for per-utility last-known-good snapshots (enables 30-min carry-forward on transient fetch errors) */
  carryForwardDir?: string | null;
  /** Max age in ms for carried-forward utility snapshots (default: 30 minutes) */
  carryForwardMaxAgeMs?: number;
  /** Optional progress callback invoked as each utility completes */
  onUtilityComplete?: (snapshot: UtilitySnapshot) => void;
}

interface InternalSnapshot extends UtilitySnapshot {
  county_areas?: AdapterCountyArea[];
  carried_forward?: boolean;
  odin_fallback_candidates?: NormalizedOutage[];
  /** Internal attribution for feeds whose breakdown is split into several rows. */
  upcoming_planned_breakdown?: UpcomingBreakdownItem[];
  replaced_by_odin?: boolean;
}

interface UpcomingBreakdownItem {
  id: string;
  utility_id: string;
  region: string;
  customers: number;
  eia_id: string | null;
}

function upcomingFields(
  outages?: number,
  customers?: number
): Pick<UtilityBreakdownRow, 'upcoming_planned_outages' | 'upcoming_planned_customers'> {
  if (typeof outages !== 'number' || !(outages > 0)) return {};
  // Match the source snapshot: a positive outage count retains its customer
  // count, even when the provider reported no customer numbers (0).
  return {
    upcoming_planned_outages: outages,
    upcoming_planned_customers: typeof customers === 'number' && customers > 0 ? customers : 0,
  };
}

function sumUpcoming(items: UpcomingBreakdownItem[]): ReturnType<typeof upcomingFields> {
  return upcomingFields(
    items.length,
    items.reduce((n, item) => n + item.customers, 0)
  );
}

function groupUpcoming(snap: InternalSnapshot): Map<string, ReturnType<typeof upcomingFields>> {
  const groups = new Map<string, UpcomingBreakdownItem[]>();
  for (const item of snap.upcoming_planned_breakdown ?? []) {
    const list = groups.get(item.utility_id);
    if (list) list.push(item);
    else groups.set(item.utility_id, [item]);
  }
  return new Map(Array.from(groups, ([id, items]) => [id, sumUpcoming(items)]));
}

function getLastGoodPath(dir: string, utilityId: string): string {
  const safeId = utilityId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(dir, `${safeId}.json`);
}

async function saveLastGoodSnapshot(dir: string, snap: InternalSnapshot): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
    const target = getLastGoodPath(dir, snap.utility_id);
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    await writeFile(tmp, JSON.stringify(snap), 'utf8');
    await rename(tmp, target);
  } catch {
    // Non-fatal: cache write failure should never abort ETL cycle
  }
}

async function loadLastGoodSnapshot(
  dir: string,
  utilityId: string,
  maxAgeMs: number
): Promise<InternalSnapshot | null> {
  try {
    const raw = await readFile(getLastGoodPath(dir, utilityId), 'utf8');
    const parsed = JSON.parse(raw) as InternalSnapshot;
    const savedAt = Date.parse(parsed.ingested_at);
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > maxAgeMs) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function calcPercentOut(out: number, tracked: number | null): number | null {
  if (tracked === null || tracked <= 0) return null;
  return Number(((out / tracked) * 100).toFixed(4));
}

function toTitleCaseIfUpper(name: string): string {
  return name.replace(/\b[A-Z]{3,}\b/g, (word) =>
    word.charAt(0) + word.slice(1).toLowerCase()
  );
}

const DEFAULT_ADAPTER_CONCURRENCY = 20;
const DEFAULT_ADAPTER_TIMEOUT_MS = 30_000;

function positiveNumber(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/** Explicit option > ETL_CONCURRENCY env > 20. */
export function resolveAdapterConcurrency(explicit?: number): number {
  const chosen =
    positiveNumber(explicit) ??
    positiveNumber(process.env.ETL_CONCURRENCY) ??
    DEFAULT_ADAPTER_CONCURRENCY;
  return Math.max(1, Math.floor(chosen));
}

/** Explicit option > ETL_ADAPTER_TIMEOUT_MS env > 30_000 ms. */
export function resolveAdapterTimeoutMs(explicit?: number): number {
  return (
    positiveNumber(explicit) ??
    positiveNumber(process.env.ETL_ADAPTER_TIMEOUT_MS) ??
    DEFAULT_ADAPTER_TIMEOUT_MS
  );
}

/**
 * Reject if `promise` has not settled within `timeoutMs`. The timer is always
 * cleared once either side settles, and a late rejection from the abandoned
 * adapter promise is swallowed so it cannot become an unhandled rejection.
 */
function withAdapterTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms (per-adapter cap)`));
    }, timeoutMs);
  });
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Apply pipeline-wide status normalization to a utility snapshot (fresh or
 * carried forward). When records are excluded, an authoritative reported total
 * that simply mirrors the extracted records is recomputed from the kept
 * records; a reported total that differs from the extracted sum (independent
 * utility rollup) is reduced by the excluded records' customers instead.
 */
function normalizeSnapshotStatuses<T extends InternalSnapshot>(snap: T, now: number): T {
  const before = snap.outages;
  const { outages, stats } = normalizeOutageStatuses(before, now);
  let candidates = snap.odin_fallback_candidates;
  let candidateStats: StatusNormalizationStats | null = null;
  if (candidates) {
    const res = normalizeOutageStatuses(candidates, now);
    candidates = res.outages;
    candidateStats = res.stats;
  }
  const upcomingOutages =
    stats.upcoming_planned_outages + (candidateStats?.upcoming_planned_outages ?? 0);
  const upcomingCustomers =
    stats.upcoming_planned_customers + (candidateStats?.upcoming_planned_customers ?? 0);
  const upcoming =
    upcomingOutages > 0
      ? {
          upcoming_planned_outages: upcomingOutages,
          upcoming_planned_customers: upcomingCustomers,
        }
      : {};

  if (
    (snap.utility_id === 'us-ca-caloes' ||
      snap.utility_id === 'us-odin' ||
      snap.utility_id === 'us-md-pepco') &&
    upcomingOutages > 0
  ) {
    const details: UpcomingBreakdownItem[] = [];
    const seen = new Set<string>();
    const isOdin = snap.utility_id === 'us-odin';
    const covered = isOdin ? new Set(getOdinCoveredEiaIds()) : new Set<string>();
    for (const o of [...before, ...(snap.odin_fallback_candidates ?? [])]) {
      if (evaluateOutageStatus(o, now).reason !== 'future_planned') continue;
      if (isOdin) {
        const eia = typeof o.metadata?.eia_id === 'string' ? o.metadata.eia_id : null;
        if (eia && covered.has(eia)) {
          if (seen.has(o.id)) continue;
          seen.add(o.id);
        }
      }
      details.push({
        id: o.id,
        utility_id: o.utility_id,
        region: o.region || snap.region,
        customers: o.customers_affected ?? 0,
        eia_id: typeof o.metadata?.eia_id === 'string' ? o.metadata.eia_id : null,
      });
    }
    snap = { ...snap, upcoming_planned_breakdown: details };
  }

  if (!statusStatsChanged(stats)) {
    return {
      ...snap,
      ...upcoming,
      ...(candidates ? { odin_fallback_candidates: candidates } : {}),
    };
  }

  const kept = new Set(outages.map((o) => o.id));
  const removed = before.filter((o) => !kept.has(o.id));
  const sum = (rows: NormalizedOutage[]) =>
    rows.reduce((acc, o) => acc + (o.customers_affected ?? 0), 0);
  const beforeCust = sum(before);
  const afterCust = sum(outages);
  const removedCust = sum(removed);

  let reported = snap.customers_affected_reported;
  if (reported !== null) {
    reported =
      reported === beforeCust ? afterCust : Math.max(0, reported - removedCust);
  }
  let reportedOutages = snap.outages_reported;
  if (reportedOutages !== null) {
    reportedOutages =
      reportedOutages === before.length
        ? outages.length
        : Math.max(0, reportedOutages - removed.length);
  }

  return {
    ...snap,
    ...upcoming,
    outages,
    records_extracted: outages.length,
    customers_affected_extracted: afterCust,
    customers_affected_reported: reported,
    outages_reported: reportedOutages,
    ...(candidates ? { odin_fallback_candidates: candidates } : {}),
  };
}

/** Re-apply the --unplanned-only filter to a carried-forward snapshot. */
function applyPlannedFilter<T extends InternalSnapshot>(snap: T, includePlanned: boolean): T {
  if (includePlanned) return snap;
  const outages = snap.outages.filter((o) => o.outage_type !== 'planned');
  if (outages.length === snap.outages.length) return snap;
  const customers = outages.reduce((acc, o) => acc + (o.customers_affected ?? 0), 0);
  return {
    ...snap,
    outages,
    records_extracted: outages.length,
    customers_affected_extracted: customers,
    customers_affected_reported: customers,
    outages_reported: outages.length,
    ...(snap.odin_fallback_candidates
      ? {
          odin_fallback_candidates: snap.odin_fallback_candidates.filter(
            (o) => o.outage_type !== 'planned'
          ),
        }
      : {}),
  };
}

async function runSingleAdapter(
  adapter: OutageAdapter,
  includePlanned: boolean,
  carryForwardDir: string | null,
  carryForwardMaxAgeMs: number,
  adapterTimeoutMs: number
): Promise<InternalSnapshot> {
  const started = Date.now();
  const ingestedAt = new Date().toISOString();
  const { meta } = adapter;

  try {
    const result = await withAdapterTimeout(
      runWithAdapterEgress(adapter.meta, () =>
        adapter instanceof OdinAdapter ? adapter.fetchWithFallbackCandidates() : adapter.fetch()
      ),
      adapterTimeoutMs,
      `adapter ${meta.utility_id}`
    );
    const hasLiveServed =
      typeof result.customers_served === 'number' && result.customers_served > 0;
    const baselineServed = CUSTOMERS_TRACKED_BASELINE[meta.utility_id] ?? null;
    const customersServed = hasLiveServed ? result.customers_served : baselineServed;
    const customersServedSource = hasLiveServed
      ? 'live_api'
      : baselineServed !== null
        ? 'registry_baseline'
        : null;

    // If HEDNO lost its cache, an unloaded prefecture is unknown, not restored.
    // Retain the previously published records for those feeds until they are fetched.
    if (carryForwardDir && result.hedno_unloaded) {
      const previous = await loadLastGoodSnapshot(carryForwardDir, meta.utility_id, Infinity);
      if (previous) {
        const missingPlanned = new Set(result.hedno_unloaded.planned);
        const missingFaults = new Set(result.hedno_unloaded.faults);
        const ids = new Set(result.outages.map((o) => o.id));
        const retained: NormalizedOutage[] = [];
        for (const old of previous.outages) {
          const pref = old.metadata?.prefecture;
          if (typeof pref !== 'string' || ids.has(old.id)) continue;
          const fromPlanned = old.source_outage_id.startsWith('planned-');
          const fromFault = old.source_outage_id.startsWith('fault-');
          if ((fromPlanned && missingPlanned.has(pref)) || (fromFault && missingFaults.has(pref))) {
            retained.push(old);
            ids.add(old.id);
          }
        }
        if (retained.length > 0) {
          const outages = [...result.outages, ...retained];
          result.outages_reported =
            result.outages_reported === result.outages.length || result.outages_reported === null
              ? outages.length
              : result.outages_reported;
          result.outages = outages;
          console.log('[gr-hedno] retained ' + retained.length + ' previous outages for prefectures not loaded yet');
        }
      }
    }

    // Raw (pre-normalization) snapshot is what gets cached for carry-forward, so a
    // replay re-evaluates time-dependent rules (future planned becoming active,
    // planned windows ending) against the replay time.
    const rawSnap: InternalSnapshot = {
      utility_id: meta.utility_id,
      utility_name: meta.utility_name,
      country: meta.country,
      region: meta.region,
      source_platform: meta.source_platform,
      status: 'ok',
      duration_ms: Date.now() - started,
      source_updated_at: result.source_updated_at,
      ingested_at: ingestedAt,
      customers_served: customersServed,
      customers_served_source: customersServedSource,
      customers_affected_reported: result.customers_affected_reported,
      outages_reported: result.outages_reported,
      records_extracted: result.outages.length,
      customers_affected_extracted: result.outages.reduce(
        (sum, o) => sum + (o.customers_affected ?? 0),
        0
      ),
      outages: result.outages,
      county_areas: result.county_areas,
      ...(result.odin_fallback_candidates
        ? { odin_fallback_candidates: result.odin_fallback_candidates }
        : {}),
    };
    if (carryForwardDir) {
      await saveLastGoodSnapshot(carryForwardDir, rawSnap);
    }

    const normalized = normalizeSnapshotStatuses(rawSnap, Date.now());
    const outages = includePlanned
      ? normalized.outages
      : normalized.outages.filter((o) => o.outage_type !== 'planned');

    const extractedCust = outages.reduce(
      (sum, o) => sum + (o.customers_affected ?? 0),
      0
    );

    const reportedCust =
      includePlanned && normalized.customers_affected_reported !== null
        ? normalized.customers_affected_reported
        : extractedCust;

    const reportedOutages =
      includePlanned && normalized.outages_reported !== null
        ? normalized.outages_reported
        : outages.length;

    const okSnap: InternalSnapshot = {
      ...normalized,
      duration_ms: Date.now() - started,
      customers_served: customersServed,
      customers_served_source: customersServedSource,
      customers_affected_reported: reportedCust,
      outages_reported: reportedOutages,
      records_extracted: outages.length,
      customers_affected_extracted: extractedCust,
      outages,
      ...(normalized.odin_fallback_candidates
        ? {
            odin_fallback_candidates: includePlanned
              ? normalized.odin_fallback_candidates
              : normalized.odin_fallback_candidates.filter((o) => o.outage_type !== 'planned'),
          }
        : {}),
    };
    return okSnap;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (carryForwardDir) {
      const cached = await loadLastGoodSnapshot(
        carryForwardDir,
        meta.utility_id,
        carryForwardMaxAgeMs
      );
      if (cached) {
        const replayed = meta.utility_id === 'us-md-pepco' ? assignPepcoRegions(cached) : cached;
        const carried = applyPlannedFilter(
          normalizeSnapshotStatuses(replayed, Date.now()),
          includePlanned
        );
        return {
          ...carried,
          status: 'partial',
          error: `carried forward after fetch error: ${errMsg}`,
          duration_ms: Date.now() - started,
          carried_forward: true,
        };
      }
    }

    const baselineServed = CUSTOMERS_TRACKED_BASELINE[meta.utility_id] ?? null;
    return {
      utility_id: meta.utility_id,
      utility_name: meta.utility_name,
      country: meta.country,
      region: meta.region,
      source_platform: meta.source_platform,
      status: 'error',
      error: errMsg,
      duration_ms: Date.now() - started,
      source_updated_at: null,
      ingested_at: ingestedAt,
      customers_served: baselineServed,
      customers_served_source: baselineServed !== null ? 'registry_baseline' : null,
      customers_affected_reported: null,
      outages_reported: null,
      records_extracted: 0,
      customers_affected_extracted: 0,
      outages: [],
      county_areas: [],
    };
  }
}

function buildCountySummaries(
  snapshots: InternalSnapshot[],
  outages: NormalizedOutage[]
): CountyAreaSummary[] {
  const byKey = new Map<
    string,
    CountyAreaSummary & {
      _latSum: number;
      _lngSum: number;
      _ptCount: number;
      _utilSet: Set<string>;
      _utilIdSet: Set<string>;
      _hasOfficialReport: boolean;
    }
  >();

  // 1. Ingest authoritative county/municipality tables from adapters (e.g. Kubra county reports)
  for (const snap of snapshots) {
    if (snap.status === 'error' || !snap.county_areas?.length) continue;
    for (const area of snap.county_areas) {
      const id = countyAreaId(area.country, area.region, area.name);
      if (!id) continue;
      let entry = byKey.get(id);
      if (!entry) {
        entry = {
          id,
          country: area.country,
          region: area.region,
          name: toTitleCaseIfUpper(area.name),
          area_type: area.area_type,
          outages_count: 0,
          customers_affected: 0,
          customers_served: null,
          percent_out: null,
          utilities: [],
          location: area.location,
          bbox: area.bbox ?? null,
          polygon: area.polygon ?? null,
          _latSum: 0,
          _lngSum: 0,
          _ptCount: 0,
          _utilSet: new Set<string>(),
          _utilIdSet: new Set<string>(),
          _hasOfficialReport: true,
        };
        byKey.set(id, entry);
      }

      entry.outages_count += area.outages_count;
      entry.customers_affected += area.customers_affected;
      if (area.customers_served !== null) {
        entry.customers_served = (entry.customers_served ?? 0) + area.customers_served;
      }
      if (!entry.location && area.location) entry.location = area.location;
      if (!entry.bbox && area.bbox) entry.bbox = area.bbox;
      if (!entry.polygon && area.polygon) entry.polygon = area.polygon;
      entry._utilSet.add(snap.utility_name);
      if (snap.utility_id === 'us-odin' || snap.utility_id === 'us-ca-caloes') {
        const children = snap.outages.filter(
          (o) =>
            o.country === area.country &&
            o.region === area.region &&
            !!o.municipality &&
            outageAreaId(o) === id
        );
        if (children.length) {
          for (const child of children) entry._utilIdSet.add(utilityRowId(child.utility_id, child.region));
        } else {
          entry._utilIdSet.add(snap.utility_id);
        }
      } else {
        entry._utilIdSet.add(utilityRowId(snap.utility_id, area.region));
      }
    }
  }

  // 2. Roll up outages with municipality/county fields from all non-Kubra feeds
  //    (CalOES California Counties, BC Hydro, SaskPower, PSE, Energex, Powercor, AusNet, UKPN, NGED, Liander, Monitor OSD)
  const utilitiesWithOfficialCounties = new Set(
    snapshots
      .filter((s) => (s.county_areas?.length ?? 0) > 0)
      .map((s) => s.utility_id)
  );

  for (const o of outages) {
    if (utilitiesWithOfficialCounties.has(o.utility_id)) continue;
    const rawMuni = o.municipality?.trim();
    if (!rawMuni) continue;

    // Some Australian feeds concatenate suburbs with commas + counts like "CRANBOURNE (2108), CLYDE (68)"
    // Use the primary locality before any comma/parenthesis for clean grouping
    const primaryName = primaryLocality(rawMuni);
    const id = outageAreaId(o);
    if (!id) continue;

    let entry = byKey.get(id);
    if (!entry) {
      const isCounty = /county|parish|borough/i.test(primaryName);
      entry = {
        id,
        country: o.country,
        region: o.region,
        name: toTitleCaseIfUpper(primaryName),
        area_type: isCounty ? 'county' : 'municipality',
        outages_count: 0,
        customers_affected: 0,
        customers_served: null,
        percent_out: null,
        utilities: [],
        location: null,
        bbox: null,
        polygon: null,
        _latSum: 0,
        _lngSum: 0,
        _ptCount: 0,
        _utilSet: new Set<string>(),
        _utilIdSet: new Set<string>(),
        _hasOfficialReport: false,
      };
      byKey.set(id, entry);
    }

    // Do not double-count if this county already came from an official report for the same utility
    if (!entry._hasOfficialReport) {
      entry.outages_count += 1;
      entry.customers_affected += o.customers_affected ?? 0;
    }
    entry._utilSet.add(o.utility_name);
    entry._utilIdSet.add(utilityRowId(o.utility_id, o.region));

    if (o.location) {
      entry._latSum += o.location.lat;
      entry._lngSum += o.location.lng;
      entry._ptCount += 1;
    }
  }

  const summaries: CountyAreaSummary[] = [];
  for (const entry of byKey.values()) {
    const location =
      entry.location ??
      (entry._ptCount > 0
        ? {
            lat: Number((entry._latSum / entry._ptCount).toFixed(5)),
            lng: Number((entry._lngSum / entry._ptCount).toFixed(5)),
          }
        : null);

    const summary: CountyAreaSummary = {
      id: entry.id,
      country: entry.country,
      region: entry.region,
      name: entry.name,
      area_type: entry.area_type,
      outages_count: entry.outages_count,
      customers_affected: entry.customers_affected,
      customers_served: entry.customers_served,
      percent_out: calcPercentOut(entry.customers_affected, entry.customers_served),
      utilities: Array.from(entry._utilSet),
      location,
      bbox: entry.bbox,
      polygon: entry.polygon,
    };
    setCountyUtilityIds(summary, entry._utilIdSet);
    summaries.push(summary);
  }

  return summaries.sort(
    (a, b) =>
      b.customers_affected - a.customers_affected ||
      b.outages_count - a.outages_count ||
      (b.customers_served ?? 0) - (a.customers_served ?? 0)
  );
}

// These feeds publish official per-state (Appalachian Power) or per-county
// (FirstEnergy MD/WV, Pepco DC/MD) totals. Use them instead of assigning the whole utility
// to its registry home state.
const AUTHORITATIVE_WV_MULTISTATE = new Set(['us-wv-appalachianpower', 'us-md-firstenergy', 'us-md-pepco']);

function buildRegionSummaries(
  snapshots: InternalSnapshot[],
  counties: CountyAreaSummary[],
  includePlanned: boolean
): RegionSummary[] {
  const map = new Map<string, RegionSummary>();

  for (const snap of snapshots) {
    // Expand multi-state aggregators (e.g. ODIN) into each outage's true state/region
    if (snap.region.endsWith('-MULTI')) {
      if (snap.status === 'error') continue;
      const byState = new Map<string, { outages: number; customers: number; utils: Set<string> }>();
      for (const o of snap.outages) {
        const key = `${o.country}:${o.region}`;
        const cur = byState.get(key) ?? { outages: 0, customers: 0, utils: new Set<string>() };
        cur.outages += 1;
        cur.customers += o.customers_affected ?? 0;
        cur.utils.add(o.utility_id);
        byState.set(key, cur);
      }
      for (const [key, stats] of byState.entries()) {
        const [country, region] = key.split(':');
        let entry = map.get(key);
        if (!entry) {
          entry = {
            country,
            region,
            region_name: getRegionName(region),
            utilities_total: 0,
            utilities_succeeded: 0,
            outages_count: 0,
            customers_affected: 0,
            customers_served: null,
            percent_out: null,
            counties_count: 0,
            location: getRegionCentroid(region),
          };
          map.set(key, entry);
        }
        entry.utilities_total += stats.utils.size;
        entry.utilities_succeeded += stats.utils.size;
        entry.outages_count += stats.outages;
        entry.customers_affected += stats.customers;
      }
      continue;
    }

    if (AUTHORITATIVE_WV_MULTISTATE.has(snap.utility_id)) {
      const areas = snap.county_areas ?? [];
      const useAreas = includePlanned && areas.length > 0;
      type StateStats = { outages: number; customers: number; served: number | null };
      const byState = new Map<string, StateStats>();
      const get = (region: string): StateStats => {
        let cur = byState.get(region);
        if (!cur) {
          cur = { outages: 0, customers: 0, served: null };
          byState.set(region, cur);
        }
        return cur;
      };

      if (snap.utility_id === 'us-md-pepco') {
        // D.C. and Maryland remain present even when either has no active outages.
        get('US-DC');
        get('US-MD');
      }

      for (const area of areas) {
        const cur = get(area.region);
        if (area.customers_served !== null) cur.served = (cur.served ?? 0) + area.customers_served;
        if (useAreas) {
          cur.outages += area.outages_count;
          cur.customers += area.customers_affected;
        }
      }
      if (!useAreas) {
        for (const o of snap.outages) {
          const cur = get(o.region || snap.region);
          cur.outages += 1;
          cur.customers += o.customers_affected ?? 0;
        }
        if (areas.length === 0) {
          if (snap.utility_id === 'us-md-pepco') {
            const served = pepcoFallbackServed(snap.customers_served);
            get('US-DC').served = served['US-DC'];
            get('US-MD').served = served['US-MD'];
          } else {
            const home = get(snap.region);
            if (snap.customers_served !== null) home.served = snap.customers_served;
          }
        }
      }

      for (const [region, stats] of byState) {
        const stateKey = `${snap.country}:${region}`;
        let stateEntry = map.get(stateKey);
        if (!stateEntry) {
          stateEntry = {
            country: snap.country,
            region,
            region_name: getRegionName(region),
            utilities_total: 0,
            utilities_succeeded: 0,
            outages_count: 0,
            customers_affected: 0,
            customers_served: null,
            percent_out: null,
            counties_count: 0,
            location: getRegionCentroid(region),
          };
          map.set(stateKey, stateEntry);
        }
        stateEntry.utilities_total += 1;
        if (snap.status !== 'error') {
          stateEntry.utilities_succeeded += 1;
          stateEntry.outages_count += stats.outages;
          stateEntry.customers_affected += stats.customers;
          if (stats.served !== null) {
            stateEntry.customers_served = (stateEntry.customers_served ?? 0) + stats.served;
          }
        }
      }
      continue;
    }

    const key = `${snap.country}:${snap.region}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        country: snap.country,
        region: snap.region,
        region_name: getRegionName(snap.region),
        utilities_total: 0,
        utilities_succeeded: 0,
        outages_count: 0,
        customers_affected: 0,
        customers_served: null,
        percent_out: null,
        counties_count: 0,
        location: getRegionCentroid(snap.region),
      };
      map.set(key, entry);
    }

    entry.utilities_total += 1;
    if (snap.status !== 'error') {
      entry.utilities_succeeded += 1;
      if (snap.customers_served !== null) {
        entry.customers_served = (entry.customers_served ?? 0) + snap.customers_served;
      }

      const hasCrossRegion = snap.outages.some((o) => o.region && o.region !== snap.region);
      if (!hasCrossRegion) {
        entry.outages_count += snap.records_extracted;
        entry.customers_affected +=
          snap.customers_affected_reported ?? snap.customers_affected_extracted;
      } else {
        const bySubRegion = new Map<string, { outages: number; customers: number }>();
        for (const o of snap.outages) {
          const rKey = `${o.country}:${o.region || snap.region}`;
          const cur = bySubRegion.get(rKey) ?? { outages: 0, customers: 0 };
          cur.outages += 1;
          cur.customers += o.customers_affected ?? 0;
          bySubRegion.set(rKey, cur);
        }
        for (const [rKey, stats] of bySubRegion.entries()) {
          if (rKey === key) {
            entry.outages_count += stats.outages;
            entry.customers_affected += stats.customers;
          } else {
            const [country, region] = rKey.split(':');
            let subEntry = map.get(rKey);
            if (!subEntry) {
              subEntry = {
                country,
                region,
                region_name: getRegionName(region),
                utilities_total: 0,
                utilities_succeeded: 0,
                outages_count: 0,
                customers_affected: 0,
                customers_served: null,
                percent_out: null,
                counties_count: 0,
                location: getRegionCentroid(region),
              };
              map.set(rKey, subEntry);
            }
            subEntry.utilities_total += 1;
            subEntry.utilities_succeeded += 1;
            subEntry.outages_count += stats.outages;
            subEntry.customers_affected += stats.customers;
          }
        }
      }
    }
  }

  // Attach county counts & compute centroid fallback + percent_out
  const countyCounts = new Map<string, number>();
  for (const c of counties) {
    const key = `${c.country}:${c.region}`;
    countyCounts.set(key, (countyCounts.get(key) ?? 0) + 1);
  }

  for (const [key, entry] of map.entries()) {
    entry.counties_count = countyCounts.get(key) ?? 0;
    entry.percent_out = calcPercentOut(entry.customers_affected, entry.customers_served);
  }

  return Array.from(map.values()).sort(
    (a, b) => b.customers_affected - a.customers_affected || a.region.localeCompare(b.region)
  );
}

function buildUtilityBreakdown(snapshots: InternalSnapshot[], includePlanned: boolean): UtilityBreakdownRow[] {
  const rows: UtilityBreakdownRow[] = [];

  for (const snap of snapshots) {
    // Expand multi-utility statewide aggregators (e.g. CalOES -> PG&E, SCE, SDG&E, SMUD, LADWP)
    if (snap.utility_id === 'us-ca-caloes' && snap.status !== 'error') {
      const bySubUtil = new Map<
        string,
        { utility_id: string; utility_name: string; outages: number; customers: number }
      >();

      // Ensure major California IOUs always appear in the utility breakdown even with 0 active outages
      const majorCaUtilities: Array<[string, string]> = [
        ['us-ca-pge', 'PG&E'],
        ['us-ca-sce', 'Southern California Edison'],
        ['us-ca-sdge', 'San Diego Gas & Electric'],
        ['us-ca-smud', 'SMUD'],
        ['us-ca-ladwp', 'LADWP'],
      ];
      for (const [uid, uname] of majorCaUtilities) {
        bySubUtil.set(uid, { utility_id: uid, utility_name: uname, outages: 0, customers: 0 });
      }

      for (const o of snap.outages) {
        const cur = bySubUtil.get(o.utility_id) ?? {
          utility_id: o.utility_id,
          utility_name: o.utility_name,
          outages: 0,
          customers: 0,
        };
        cur.outages += 1;
        cur.customers += o.customers_affected ?? 0;
        bySubUtil.set(o.utility_id, cur);
      }

      const upcomingBySub = groupUpcoming(snap);
      for (const sub of bySubUtil.values()) {
        const tracked = CUSTOMERS_TRACKED_BASELINE[sub.utility_id] ?? null;
        rows.push({
          utility_id: sub.utility_id,
          utility_name: sub.utility_name,
          parent_utility_id: snap.utility_id,
          country: snap.country,
          region: snap.region,
          region_name: getRegionName(snap.region),
          source_platform: snap.source_platform,
          status: snap.status,
          duration_ms: snap.duration_ms,
          source_updated_at: snap.source_updated_at,
          outages_count: sub.outages,
          customers_out: sub.customers,
          customers_tracked: tracked,
          customers_tracked_source: tracked !== null ? 'registry_baseline' : null,
          percent_out: calcPercentOut(sub.customers, tracked),
          ...upcomingBySub.get(sub.utility_id),
        });
      }
      continue;
    }

    // Expand multi-utility national ODIN feed into per-utility rows
    if (snap.utility_id === 'us-odin' && snap.status !== 'error') {
      const bySubUtil = new Map<
        string,
        {
          utility_id: string;
          utility_name: string;
          region: string;
          outages: number;
          customers: number;
        }
      >();
      for (const o of snap.outages) {
        const cur = bySubUtil.get(o.utility_id) ?? {
          utility_id: o.utility_id,
          utility_name: o.utility_name,
          region: o.region,
          outages: 0,
          customers: 0,
        };
        cur.outages += 1;
        cur.customers += o.customers_affected ?? 0;
        bySubUtil.set(o.utility_id, cur);
      }
      const upcomingBySub = groupUpcoming(snap);
      for (const sub of bySubUtil.values()) {
        const tracked = CUSTOMERS_TRACKED_BASELINE[sub.utility_id] ?? null;
        rows.push({
          utility_id: sub.utility_id,
          utility_name: sub.utility_name,
          parent_utility_id: snap.utility_id,
          country: snap.country,
          region: sub.region,
          region_name: getRegionName(sub.region),
          source_platform: snap.source_platform,
          status: snap.status,
          duration_ms: snap.duration_ms,
          source_updated_at: snap.source_updated_at,
          outages_count: sub.outages,
          customers_out: sub.customers,
          customers_tracked: tracked,
          customers_tracked_source: tracked !== null ? 'registry_baseline' : null,
          percent_out: calcPercentOut(sub.customers, tracked),
          ...upcomingBySub.get(sub.utility_id),
        });
      }
      continue;
    }

    // One Pepco poll feeds two disjoint utility rows, one for each jurisdiction.
    if (snap.utility_id === 'us-md-pepco') {
      const areas = snap.county_areas ?? [];
      const useAreas = includePlanned && areas.length > 0;
      const fallback = pepcoFallbackServed(snap.customers_served);
      for (const region of ['US-MD', 'US-DC'] as const) {
        const regionAreas = areas.filter((a) => a.region === region);
        const regionOutages = snap.outages.filter((o) => (o.region || snap.region) === region);
        const upcomingDetails = (snap.upcoming_planned_breakdown ?? []).filter(
          (item) => item.region === region
        );
        const outagesCount = useAreas
          ? regionAreas.reduce((n, a) => n + a.outages_count, 0)
          : regionOutages.length;
        const customersOut = useAreas
          ? regionAreas.reduce((n, a) => n + a.customers_affected, 0)
          : regionOutages.reduce((n, o) => n + (o.customers_affected ?? 0), 0);
        const tracked = areas.length > 0
          ? regionAreas.reduce((n, a) => n + (a.customers_served ?? 0), 0)
          : fallback[region];
        rows.push({
          utility_id: region === 'US-DC' ? 'us-dc-pepco' : snap.utility_id,
          utility_name: region === 'US-DC' ? 'Pepco (District of Columbia)' : 'Pepco (Maryland)',
          parent_utility_id: region === 'US-DC' ? snap.utility_id : null,
          country: snap.country,
          region,
          region_name: getRegionName(region),
          source_platform: snap.source_platform,
          status: snap.status,
          duration_ms: snap.duration_ms,
          source_updated_at: snap.source_updated_at,
          outages_count: snap.status === 'error' ? 0 : outagesCount,
          customers_out: snap.status === 'error' ? 0 : customersOut,
          customers_tracked: tracked,
          customers_tracked_source: areas.length > 0
            ? (snap.customers_served_source ?? 'live_api')
            : 'registry_baseline',
          percent_out: calcPercentOut(snap.status === 'error' ? 0 : customersOut, tracked),
          ...(snap.status === 'error' ? {} : sumUpcoming(upcomingDetails)),
        });
      }
      continue;
    }

    // Default: one row per utility snapshot
    const tracked = snap.customers_served;
    const trackedSource = snap.customers_served_source;
    rows.push({
      utility_id: snap.utility_id,
      utility_name: snap.utility_name,
      parent_utility_id: null,
      country: snap.country,
      region: snap.region,
      region_name: getRegionName(snap.region),
      source_platform: snap.source_platform,
      status: snap.status,
      duration_ms: snap.duration_ms,
      source_updated_at: snap.source_updated_at,
      outages_count: snap.records_extracted,
      customers_out: snap.customers_affected_reported ?? snap.customers_affected_extracted,
      customers_tracked: tracked,
      customers_tracked_source: trackedSource ?? null,
      percent_out: calcPercentOut(
        snap.customers_affected_reported ?? snap.customers_affected_extracted,
        tracked
      ),
      ...(snap.replaced_by_odin
        ? {}
        : upcomingFields(snap.upcoming_planned_outages, snap.upcoming_planned_customers)),
    });
  }

  return rows.sort(
    (a, b) =>
      b.customers_out - a.customers_out ||
      b.outages_count - a.outages_count ||
      (b.customers_tracked ?? 0) - (a.customers_tracked ?? 0)
  );
}

/**
 * Reconcile ODIN against this cycle's direct results. Adapters not selected by a
 * filtered run retain the original static suppression.
 */
function reconcileOdinFallback(snapshots: InternalSnapshot[]): void {
  const odin = snapshots.find((s) => s.utility_id === 'us-odin');
  if (!odin || odin.status === 'error') return;

  const covered = new Set(getOdinCoveredEiaIds());
  const eiaOf = (o: NormalizedOutage): string | null => {
    const value = o.metadata?.eia_id;
    return typeof value === 'string' ? value : null;
  };
  const directById = new Map(
    snapshots.filter((s) => s.utility_id !== 'us-odin').map((s) => [s.utility_id, s])
  );

  const base: NormalizedOutage[] = [];
  const candidates = new Map<string, NormalizedOutage>();
  for (const o of odin.outages) {
    const eia = eiaOf(o);
    if (eia && covered.has(eia)) candidates.set(o.id, o);
    else base.push(o);
  }
  for (const o of odin.odin_fallback_candidates ?? []) candidates.set(o.id, o);

  const fallback: NormalizedOutage[] = [];
  const replacedCarryForward = new Set<string>();
  for (const o of candidates.values()) {
    const eia = eiaOf(o);
    if (!eia) continue;
    const directId = getOdinDirectUtility(eia, o.region);
    if (!directId) continue;
    const direct = directById.get(directId);
    if (!direct || direct.status === 'ok') continue;
    fallback.push(o);
    if (direct.status === 'partial') replacedCarryForward.add(directId);
  }

  // Replace stale carried-forward direct data only when ODIN actually supplies
  // fallback records. Otherwise retain the recent direct snapshot.
  if (odin.upcoming_planned_breakdown) {
    odin.upcoming_planned_breakdown = odin.upcoming_planned_breakdown.filter((item) => {
      if (!item.eia_id || !covered.has(item.eia_id)) return true;
      const directId = getOdinDirectUtility(item.eia_id, item.region);
      if (!directId) return false;
      const direct = directById.get(directId);
      return Boolean(direct && direct.status !== 'ok');
    });
  }

  for (let i = 0; i < snapshots.length; i++) {
    const direct = snapshots[i];
    if (!replacedCarryForward.has(direct.utility_id)) continue;
    const originalError = (direct.error ?? 'fetch error').replace(
      /^carried forward after fetch error: /,
      ''
    );
    snapshots[i] = {
      ...direct,
      status: 'error',
      error: originalError + '; replaced by ODIN fallback',
      source_updated_at: null,
      customers_affected_reported: null,
      outages_reported: null,
      records_extracted: 0,
      customers_affected_extracted: 0,
      outages: [],
      county_areas: [],
      carried_forward: false,
      replaced_by_odin: true,
    };
  }

  const outages = [...base, ...fallback];
  const total = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
  if (fallback.length > 0 || base.length !== odin.outages.length) {
    let latest = odin.source_updated_at ? Date.parse(odin.source_updated_at) : NaN;
    for (const o of fallback) {
      const ms = o.start_time ? Date.parse(o.start_time) : NaN;
      if (Number.isFinite(ms) && (!Number.isFinite(latest) || ms > latest)) latest = ms;
    }
    odin.outages = outages;
    odin.customers_affected_reported = total;
    odin.customers_affected_extracted = total;
    odin.outages_reported = outages.length;
    odin.records_extracted = outages.length;
    if (Number.isFinite(latest)) odin.source_updated_at = new Date(latest).toISOString();
  }
  delete odin.odin_fallback_candidates;
}

export async function runOutageEtl(
  options: PipelineOptions = {}
): Promise<ConsolidatedFeed> {
  const runStarted = Date.now();
  const includePlanned = options.includePlanned ?? true;
  const concurrency = resolveAdapterConcurrency(options.concurrency);
  const adapterTimeoutMs = resolveAdapterTimeoutMs(options.adapterTimeoutMs);
  const carryForwardDir = options.carryForwardDir ?? null;
  const carryForwardMaxAgeMs = options.carryForwardMaxAgeMs ?? 30 * 60 * 1000;
  const adapters =
    options.adapters ??
    selectAdapters({
      countries: options.countries,
      regions: options.regions,
      utilities: options.utilities,
    });

  if (adapters.length === 0) {
    throw new Error('No utility adapters matched the provided filter criteria.');
  }

  const deferredOdin: InternalSnapshot[] = [];
  const snapshots = await mapWithConcurrency(
    adapters,
    concurrency,
    async (adapter) => {
      const snap = await runSingleAdapter(
        adapter,
        includePlanned,
        carryForwardDir,
        carryForwardMaxAgeMs,
        adapterTimeoutMs
      );
      // ODIN's final contents depend on every direct adapter in this cycle.
      if (adapter instanceof OdinAdapter) {
        deferredOdin.push(snap);
      } else {
        options.onUtilityComplete?.(snap);
      }
      return snap;
    }
  );

  reconcileOdinFallback(snapshots);
  for (const snap of deferredOdin) options.onUtilityComplete?.(snap);

  // Deduplicate globally by canonical outage ID and sort by customers affected desc
  const dedup = new Map<string, NormalizedOutage>();
  for (const snap of snapshots) {
    for (const outage of snap.outages) {
      if (!dedup.has(outage.id)) {
        dedup.set(outage.id, outage);
      }
    }
  }

  const outages = Array.from(dedup.values()).sort(
    (a, b) => (b.customers_affected ?? -1) - (a.customers_affected ?? -1)
  );

  // Enrich missing municipalities globally via internal DisasterDB geocoder
  await enrichMissingMunicipalities(outages);

  // Germany bilingual SEO: cached de -> en translation of title_de -> title_en (never fails the cycle)
  await applyGermanTitleTranslations(outages);

  const succeeded = snapshots.filter((s) => s.status !== 'error');
  const failed = snapshots.filter((s) => s.status === 'error');

  const customersExtracted = outages.reduce(
    (sum, o) => sum + (o.customers_affected ?? 0),
    0
  );
  const customersReported = succeeded.reduce(
    (sum, s) =>
      sum + (s.customers_affected_reported ?? s.customers_affected_extracted),
    0
  );
  const customersTracked = succeeded.reduce(
    (sum, s) => sum + (s.customers_served ?? 0),
    0
  );

  const byCounty = buildCountySummaries(snapshots, outages);
  assignOutageAreaIds(snapshots, outages, byCounty);
  const byRegion = buildRegionSummaries(snapshots, byCounty, includePlanned);
  const byUtility = buildUtilityBreakdown(snapshots, includePlanned);

  const utilitySummaries = snapshots.map(
    ({
      outages: _outages,
      county_areas: _counties,
      carried_forward: _cf,
      odin_fallback_candidates: _fallback,
      upcoming_planned_breakdown: _upcomingBreakdown,
      replaced_by_odin: _replacedByOdin,
      ...summary
    }) => summary
  );

  return {
    schema_version: '1.0.0',
    run_id: randomUUID(),
    generated_at: new Date().toISOString(),
    duration_ms: Date.now() - runStarted,
    filters: {
      countries: options.countries,
      regions: options.regions,
      utilities: options.utilities,
    },
    totals: {
      utilities_queried: snapshots.length,
      utilities_succeeded: succeeded.length,
      utilities_failed: failed.length,
      outages_extracted: outages.length,
      customers_affected_extracted: customersExtracted,
      customers_affected_reported: customersReported,
      customers_tracked: customersTracked,
      percent_out: calcPercentOut(customersReported, customersTracked),
    },
    coverage: getRegionCoverage({
      countries: options.countries,
      regions: options.regions,
    }),
    by_region: byRegion,
    by_county: byCounty,
    by_utility: byUtility,
    utilities: utilitySummaries,
    outages,
  };
}
