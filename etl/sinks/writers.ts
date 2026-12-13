/**
 * Output Sink Writers
 *
 * Serializes the consolidated outage feed into:
 * - json     : Full ConsolidatedFeed document (summary + rollups + incidents)
 * - ndjson   : Newline-delimited NormalizedOutage records (for warehouses / streams)
 * - geojson  : RFC 7946 FeatureCollection (for GIS / mapping / PostGIS)
 * - csv      : Flat tabular CSV for spreadsheet & BI analytics
 */

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, NormalizedOutage } from '../types.ts';

export type OutputFormat = 'json' | 'ndjson' | 'geojson' | 'csv';

export function serializeJson(feed: ConsolidatedFeed, pretty = true): string {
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

  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: 'power_outages_consolidated',
      generated_at: feed.generated_at,
      totals: feed.totals,
      features,
    },
    null,
    2
  );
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
    ];
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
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
        content = serializeJson(feed, true);
        break;
      case 'ndjson':
        filePath = path.join(outDir, `${baseName}.ndjson`);
        content = serializeNdjson(feed.outages);
        break;
      case 'geojson':
        filePath = path.join(outDir, `${baseName}.geojson`);
        content = serializeGeoJson(feed);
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
