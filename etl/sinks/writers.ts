/**
 * Output Sink Writers
 *
 * Serializes the consolidated outage feed into:
 * - json     : Full ConsolidatedFeed document (summary + rollups + incidents) — minified by default
 * - ndjson   : Newline-delimited NormalizedOutage records (for warehouses / streams)
 * - geojson  : RFC 7946 FeatureCollection (for GIS / mapping / PostGIS) — minified
 * - csv      : Flat tabular CSV for spreadsheet & BI analytics
 * - summary  : Lightweight outages-summary.json (totals + rollups, no heavy polygons/incidents)
 */

import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, CoverageAreaResult, NormalizedOutage } from '../types.ts';

export type OutputFormat = 'json' | 'ndjson' | 'geojson' | 'csv';

export function serializeJson(feed: ConsolidatedFeed, pretty = false): string {
  return JSON.stringify(feed, null, pretty ? 2 : 0);
}

export function serializeNdjson(outages: NormalizedOutage[]): string {
  return outages.map((o) => JSON.stringify(o)).join('\n') + (outages.length ? '\n' : '');
}

export function serializeGeoJson(feed: ConsolidatedFeed): string {
  const features = feed.outages
    .filter((o) => o.polygon !== null || o.location !== null)
    .map((o) => {
      const geometry = o.polygon
        ? o.polygon
        : {
            type: 'Point' as const,
            coordinates: [o.location!.lng, o.location!.lat],
          };

      const { polygon: _poly, ...properties } = o;
      return {
        type: 'Feature' as const,
        id: o.id,
        geometry,
        properties,
      };
    });

  return JSON.stringify({
    type: 'FeatureCollection',
    name: 'power_outages_consolidated',
    generated_at: feed.generated_at,
    totals: feed.totals,
    features,
  });
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_COLUMNS = [
  'id',
  'source_outage_id',
  'country',
  'region',
  'utility_id',
  'utility_name',
  'source_platform',
  'outage_type',
  'customers_affected',
  'customers_affected_masked',
  'cause_category',
  'cause_raw',
  'crew_status',
  'crew_status_raw',
  'municipality',
  'area',
  'lat',
  'lng',
  'start_time',
  'etr',
  'source_updated_at',
  'ingested_at',
  'area_id',
] as const;

export function serializeCsv(outages: NormalizedOutage[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const o of outages) {
    const row = [
      o.id,
      o.source_outage_id,
      o.country,
      o.region,
      o.utility_id,
      o.utility_name,
      o.source_platform,
      o.outage_type,
      o.customers_affected,
      o.customers_affected_masked,
      o.cause_category,
      o.cause_raw,
      o.crew_status,
      o.crew_status_raw,
      o.municipality,
      o.area,
      o.location?.lat ?? '',
      o.location?.lng ?? '',
      o.start_time,
      o.etr,
      o.source_updated_at,
      o.ingested_at,
      o.area_id ?? '',
    ];
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
}

/**
 * Lightweight summary feed for dashboards — totals + rollups only, no incident polygons or full outage list.
 */
export function serializeSummary(feed: ConsolidatedFeed): string {
  const summary = {
    generated_at: feed.generated_at,
    duration_ms: feed.duration_ms,
    totals: feed.totals,
    by_region: feed.by_region,
    by_county: feed.by_county?.map((c) => ({
      ...c,
      // strip heavy county geometry from the lightweight summary only
      geometry: undefined,
      polygon: undefined,
    })),
    by_utility: feed.by_utility,
    utilities: feed.utilities.map((u) => ({
      utility_id: u.utility_id,
      utility_name: u.utility_name,
      country: u.country,
      region: u.region,
      status: u.status,
      records_extracted: u.records_extracted,
      customers_affected_reported: u.customers_affected_reported,
      customers_affected_extracted: u.customers_affected_extracted,
      duration_ms: u.duration_ms,
      error: u.error,
    })),
  };
  return JSON.stringify(summary);
}

export async function writeSummaryOutput(
  feed: ConsolidatedFeed,
  outDir: string,
  baseName = 'outages-summary'
): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const filePath = path.join(outDir, `${baseName}.json`);
  const content = serializeSummary(feed);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
  return filePath;
}

export async function writeFeedOutputs(
  feed: ConsolidatedFeed,
  outDir: string,
  formats: OutputFormat[],
  baseName = 'outages-latest'
): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const written: string[] = [];

  for (const fmt of formats) {
    let filePath: string;
    let content: string;

    switch (fmt) {
      case 'json':
        filePath = path.join(outDir, `${baseName}.json`);
        content = serializeJson(feed, false); // minified
        break;
      case 'ndjson':
        filePath = path.join(outDir, `${baseName}.ndjson`);
        content = serializeNdjson(feed.outages);
        break;
      case 'geojson':
        filePath = path.join(outDir, `${baseName}.geojson`);
        content = serializeGeoJson(feed); // minified
        break;
      case 'csv':
        filePath = path.join(outDir, `${baseName}.csv`);
        content = serializeCsv(feed.outages);
        break;
    }

    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, filePath);
    written.push(filePath);
  }

  return written;
}

/**
 * Writes utility service-territory polygons (adapters that implement fetchCoverageArea)
 * as one GeoJSON FeatureCollection of MultiPolygon features.
 */
export async function writeServiceTerritories(
  areas: CoverageAreaResult[],
  outDir: string,
  baseName = 'service-territories'
): Promise<string | null> {
  if (areas.length === 0) return null;
  await mkdir(outDir, { recursive: true });
  const filePath = path.join(outDir, baseName + '.geojson');
  // All polygons came from the daily cache and the output already exists: nothing changed
  if (areas.every((a) => a.from_cache) && (await stat(filePath).catch(() => null))) {
    return filePath;
  }
  const content = JSON.stringify({
    type: 'FeatureCollection',
    name: 'utility_service_territories',
    features: areas.map((a) => ({
      type: 'Feature' as const,
      id: a.utility_id,
      geometry: a.geometry,
      properties: {
        utility_id: a.utility_id,
        utility_name: a.utility_name,
        country: a.country,
        region: a.region,
        source_platform: a.source_platform,
        fetched_at: a.fetched_at,
        from_cache: a.from_cache,
        ...(a.properties ?? {}),
      },
    })),
  });
  const tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
  return filePath;
}
