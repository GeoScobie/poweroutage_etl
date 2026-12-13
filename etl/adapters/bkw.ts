/**
 * BKW Energie AG (Switzerland) Outage Adapter
 *
 * Public, unauthenticated JSON API behind https://outage.bkw.ch :
 *   - GET https://api-outage.bkw.ch/api/services/trafo/state?supplier=bkw
 *       -> [{ trafoNumber, trafoName, supplyState, affectedCustomers, latitude, longitude }]
 *       Only supplyState === 'FAILURE' entries are active outages (transformer stations).
 *   - GET https://api-outage.bkw.ch/api/services/supplier?supplier=bkw
 *       -> [{ eicx, name, coverageArea: MultiPolygon }]   (~2.2 MB, service territory)
 *       Fetched via fetchCoverageArea() and cached on disk, refreshed once per day.
 *   - GET https://api-outage.bkw.ch/api/services/supplyZone/state?supplier=bkw
 *       City / postcode level state. Intermittently answers HTTP 500 (and does so at the
 *       time of writing), so it is only probed on a best-effort basis: a failure is logged
 *       as a warning and never fails the run. Its payload is not mapped into records
 *       because the trafo points already carry the actual outage geometry.
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AdapterExtractResult,
  AdapterMetadata,
  CoverageAreaResult,
  GeoMultiPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, normalizeCrewStatus } from '../utils/normalize.ts';

const BKW_API_BASE = 'https://api-outage.bkw.ch/api/services';
const BKW_TRAFO_URL = BKW_API_BASE + '/trafo/state?supplier=bkw';
const BKW_SUPPLIER_URL = BKW_API_BASE + '/supplier?supplier=bkw';
const BKW_SUPPLY_ZONE_URL = BKW_API_BASE + '/supplyZone/state?supplier=bkw';

/** Coverage polygons change rarely: re-download at most once per day. */
export const BKW_COVERAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface BkwTrafoState {
  trafoNumber?: number | string | null;
  trafoName?: string | null;
  supplyState?: string | null;
  affectedCustomers?: number | null;
  latitude?: number | null;
  longitude?: number | null;
}

interface BkwSupplier {
  eicx?: string | null;
  name?: string | null;
  coverageArea?: { type?: string; coordinates?: unknown } | null;
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isMultiPolygon(v: BkwSupplier['coverageArea']): v is GeoMultiPolygon {
  return (
    !!v &&
    v.type === 'MultiPolygon' &&
    Array.isArray(v.coordinates) &&
    v.coordinates.length > 0
  );
}

export class BkwAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ch-bkw',
    utility_name: 'BKW Energie AG',
    country: 'CH',
    region: 'CH-ALL',
    source_platform: 'bkw-api',
    // Service territory is mostly canton Bern plus parts of neighbouring cantons
    bbox: [46.2, 6.9, 47.5, 8.3],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    // Best-effort probe: the supplyZone endpoint is flaky (HTTP 500) and optional.
    const supplyZoneProbe = fetchJson<unknown>(BKW_SUPPLY_ZONE_URL, {
      timeoutMs: 10_000,
      retries: 0,
    }).catch((err: unknown) => {
      console.warn(
        '[bkw] supplyZone/state unavailable (skipped): ' +
          (err instanceof Error ? err.message : String(err))
      );
      return null;
    });

    const [rawTrafos] = await Promise.all([
      fetchJson<BkwTrafoState[]>(BKW_TRAFO_URL, { timeoutMs: 15_000, retries: 2 }),
      supplyZoneProbe,
    ]);

    if (!Array.isArray(rawTrafos)) {
      throw new Error('BKW trafo/state returned a non-array payload');
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of rawTrafos) {
      if (String(item.supplyState ?? '').trim().toUpperCase() !== 'FAILURE') continue;

      const trafoNumber = cleanText(String(item.trafoNumber ?? ''));
      const lat = finiteNumber(item.latitude);
      const lng = finiteNumber(item.longitude);
      if (!trafoNumber) continue;

      const id = this.meta.utility_id + ':' + trafoNumber;
      if (dedup.has(id)) continue;

      const trafoName = cleanText(item.trafoName);
      const customers = finiteNumber(item.affectedCustomers);

      dedup.set(id, {
        id,
        source_outage_id: trafoNumber,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: trafoName,
        area: trafoName,
        outage_type: 'unplanned',
        customers_affected: customers !== null ? Math.max(0, Math.round(customers)) : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(null, 'unplanned'),
        cause_raw: null,
        crew_status: normalizeCrewStatus(null),
        crew_status_raw: null,
        start_time: null,
        etr: null,
        // The API publishes no timestamps; use fetch time as the observation time.
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location:
          lat !== null && lng !== null
            ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
            : null,
        polygon: null,
        metadata: {
          trafo_number: item.trafoNumber ?? null,
          trafo_name: trafoName,
          supply_state: item.supplyState ?? null,
          affected_customers_raw: item.affectedCustomers ?? null,
          level: 'transformer_station',
        },
      });
    }

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: extractedCust,
      outages_reported: outages.length,
      outages,
    };
  }

  /**
   * Returns BKW's service territory MultiPolygon. Cached on disk under cacheDir and
   * re-downloaded at most once per BKW_COVERAGE_MAX_AGE_MS. If the refresh fails the
   * stale cache (if any) is returned; null only when nothing is available.
   */
  async fetchCoverageArea(cacheDir: string): Promise<CoverageAreaResult | null> {
    const cacheFile = path.join(cacheDir, 'ch-bkw-coverage.json');

    let cached: CoverageAreaResult | null = null;
    try {
      cached = JSON.parse(await readFile(cacheFile, 'utf8')) as CoverageAreaResult;
      const age = Date.now() - (await stat(cacheFile)).mtimeMs;
      if (isMultiPolygon(cached.geometry) && age < BKW_COVERAGE_MAX_AGE_MS) {
        return { ...cached, from_cache: true };
      }
    } catch {
      cached = null;
    }

    try {
      const suppliers = await fetchJson<BkwSupplier[]>(BKW_SUPPLIER_URL, {
        timeoutMs: 60_000,
        retries: 2,
      });
      const supplier = Array.isArray(suppliers)
        ? (suppliers.find((s) => isMultiPolygon(s.coverageArea)) ?? null)
        : null;
      if (!supplier || !isMultiPolygon(supplier.coverageArea)) {
        throw new Error('BKW supplier payload has no MultiPolygon coverageArea');
      }

      const fresh: CoverageAreaResult = {
        utility_id: this.meta.utility_id,
        utility_name: cleanText(supplier.name) ?? this.meta.utility_name,
        country: this.meta.country,
        region: this.meta.region,
        source_platform: this.meta.source_platform,
        fetched_at: new Date().toISOString(),
        from_cache: false,
        properties: { eicx: supplier.eicx ?? null },
        geometry: {
          type: 'MultiPolygon',
          coordinates: supplier.coverageArea.coordinates as number[][][][],
        },
      };

      try {
        await mkdir(cacheDir, { recursive: true });
        const tmp = cacheFile + '.tmp.' + process.pid + '.' + Date.now();
        await writeFile(tmp, JSON.stringify(fresh), 'utf8');
        await rename(tmp, cacheFile);
      } catch {
        // Non-fatal: cache write failure must not drop the fresh polygon
      }
      return fresh;
    } catch (err) {
      console.warn(
        '[bkw] coverage refresh failed' +
          (cached && isMultiPolygon(cached.geometry) ? ' (using stale cache)' : '') +
          ': ' +
          (err instanceof Error ? err.message : String(err))
      );
      return cached && isMultiPolygon(cached.geometry) ? { ...cached, from_cache: true } : null;
    }
  }
}
