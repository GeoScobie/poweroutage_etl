#!/usr/bin/env tsx
/**
 * Power Outage ETL CLI
 *
 * Examples:
 *   npm run etl -- --country=CA
 *   npm run etl -- --region=CA-ON,CA-QC --format=json,geojson,ndjson,csv --out=./output
 *   npm run etl -- --utility=ca-bc-bchydro --stdout
 *   npm run etl -- --country=CA --unplanned-only --watch=300
 *   npm run etl -- --list
 */

import 'dotenv/config';
import path from 'node:path';
import { runOutageEtl } from './pipeline.ts';
import { getAllAdapters, getRegionCoverage, selectAdapters } from './registry/index.ts';
import {
  serializeCsv,
  serializeGeoJson,
  serializeJson,
  serializeNdjson,
  writeFeedOutputs,
  writeServiceTerritories,
  writeSummaryOutput,
  type OutputFormat,
} from './sinks/writers.ts';
import { processHistoryAndChanges } from './sinks/history.ts';
import { writePmtiles } from './sinks/pmtiles.ts';
import { writeChangesGeoJson } from './sinks/changesPmtiles.ts';
import { publishOutagesToBunny } from './sinks/bunnyPublish.ts';
import { writeShards } from './sinks/shards.ts';
import { publishShardsToBunny } from './sinks/shardsPublish.ts';
import { writeAreasLayer } from './areas/areasPmtiles.ts';
import { syncBoundaryTiles } from './areas/boundaryTiles.ts';
import { getJapanEgressProxyUrl, redactProxyUrl, validateProxyUrl } from './utils/http.ts';

interface CliArgs {
  countries?: string[];
  regions?: string[];
  utilities?: string[];
  formats: OutputFormat[];
  outDir: string;
  stdout: boolean;
  includePlanned: boolean;
  watchSeconds: number | null;
  list: boolean;
  coverage: boolean;
  help: boolean;
  jpProxy?: string;
  jpProxyAll: boolean;
  concurrency?: number;
}

const VALID_FORMATS = new Set<OutputFormat>(['json', 'ndjson', 'geojson', 'csv']);

function parseList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    formats: ['json', 'ndjson', 'geojson', 'csv'],
    outDir: 'output',
    stdout: false,
    includePlanned: true,
    watchSeconds: null,
    list: false,
    coverage: false,
    help: false,
    jpProxyAll: false,
  };

  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      args.help = true;
    } else if (raw === '--list') {
      args.list = true;
    } else if (raw === '--coverage') {
      args.coverage = true;
    } else if (raw === '--stdout') {
      args.stdout = true;
    } else if (raw === '--unplanned-only') {
      args.includePlanned = false;
    } else if (raw === '--jp-proxy-all') {
      args.jpProxyAll = true;
    } else if (raw.startsWith('--jp-proxy=')) {
      const val = raw.slice('--jp-proxy='.length).trim();
      if (val) args.jpProxy = validateProxyUrl(val);
    } else if (raw.startsWith('--country=')) {
      args.countries = parseList(raw.slice('--country='.length));
    } else if (raw.startsWith('--region=')) {
      args.regions = parseList(raw.slice('--region='.length));
    } else if (raw.startsWith('--utility=')) {
      args.utilities = parseList(raw.slice('--utility='.length));
    } else if (raw.startsWith('--out=')) {
      args.outDir = raw.slice('--out='.length) || 'output';
    } else if (raw.startsWith('--format=')) {
      const requested = parseList(raw.slice('--format='.length)) ?? [];
      const valid = requested.filter((f): f is OutputFormat =>
        VALID_FORMATS.has(f as OutputFormat)
      );
      if (valid.length === 0) {
        throw new Error(
          `Invalid --format value. Allowed: ${Array.from(VALID_FORMATS).join(', ')}`
        );
      }
      args.formats = valid;
    } else if (raw.startsWith('--concurrency=')) {
      const n = Number(raw.slice('--concurrency='.length));
      if (!Number.isFinite(n) || n < 1) {
        throw new Error('--concurrency must be a number >= 1');
      }
      args.concurrency = Math.floor(n);
    } else if (raw.startsWith('--watch=')) {
      const sec = Number(raw.slice('--watch='.length));
      if (!Number.isFinite(sec) || sec < 10) {
        throw new Error('--watch must be a number of seconds >= 10');
      }
      args.watchSeconds = sec;
    }
  }

  return args;
}

function printHelp(): void {
  console.log(`Power Outage Consolidated ETL Feed

Usage:
  npx tsx etl/run.ts [options]

Options:
  --country=CA,US        Filter by ISO 3166-1 alpha-2 country code(s)
  --region=CA-ON,CA-QC   Filter by ISO 3166-2 region/province code(s)
  --utility=<id>         Filter by utility_id(s) (see --list)
  --format=json,ndjson,geojson,csv
                         Output format(s) to write (default: all four)
  --out=<dir>            Output directory (default: ./output)
  --stdout               Emit the first selected format directly to stdout (logs go to stderr)
  --unplanned-only       Exclude scheduled/planned maintenance outages
  --jp-proxy=<url>       Japan egress proxy URL (overrides JAPAN_EGRESS_PROXY_URL; enables TEPCO, Chubu, Okinawa)
  --jp-proxy-all         Route all 10 Japan utilities through the Japan egress proxy
  --concurrency=<n>      Max utility adapters fetched in parallel (default: ETL_CONCURRENCY or 20)
  --watch=<seconds>      Continuously poll every N seconds (>= 10)
  --list                 List all registered utilities and exit
  --coverage             Show regional coverage matrix and known gaps
  --help, -h             Show this help message
`);
}

function printCoverageReport(args: CliArgs): void {
  const rows = getRegionCoverage({
    countries: args.countries,
    regions: args.regions,
  });
  console.table(
    rows.map((r) => ({
      region: r.region,
      name: r.region_name,
      status: r.status,
      est_cov: `${r.estimated_customer_coverage_pct}%`,
      utilities: r.covered_utilities.join(', ') || '—',
      gaps: r.known_gaps.join('; ') || 'None',
    }))
  );
}

function printRegistryList(): void {
  const adapters = getAllAdapters();
  console.table(
    adapters.map((a) => ({
      utility_id: a.meta.utility_id,
      utility_name: a.meta.utility_name,
      country: a.meta.country,
      region: a.meta.region,
      platform: a.meta.source_platform,
    }))
  );
}

async function executeOnce(args: CliArgs): Promise<void> {
  const log = (msg: string) => {
    if (args.stdout) {
      process.stderr.write(msg + '\n');
    } else {
      console.log(msg);
    }
  };

  const jpProxy = getJapanEgressProxyUrl();
  log(
    `[ETL] Starting power outage extraction (${new Date().toISOString()})${
      jpProxy ? ` [JP egress proxy: ${redactProxyUrl(jpProxy)}]` : ''
    }...`
  );

  const carryForwardDir = args.stdout ? null : path.join(args.outDir, '.last-good');

  const feed = await runOutageEtl({
    countries: args.countries,
    regions: args.regions,
    utilities: args.utilities,
    includePlanned: args.includePlanned,
    concurrency: args.concurrency,
    carryForwardDir,
    onUtilityComplete: (snap) => {
      if (snap.status === 'error') {
        log(
          `  [ERR] ${snap.region} | ${snap.utility_name} (${snap.duration_ms}ms) -> ${snap.error}`
        );
      } else if (snap.status === 'partial') {
        log(
          `  [CF ] ${snap.region} | ${snap.utility_name.padEnd(20)} | ` +
            `${String(snap.records_extracted).padStart(4)} outages | ` +
            `${String(snap.customers_affected_reported ?? snap.customers_affected_extracted).padStart(6)} cust out | ` +
            `carried forward (${snap.error})`
        );
      } else {
        log(
          `  [OK ] ${snap.region} | ${snap.utility_name.padEnd(20)} | ` +
            `${String(snap.records_extracted).padStart(4)} outages | ` +
            `${String(snap.customers_affected_reported ?? snap.customers_affected_extracted).padStart(6)} cust out | ` +
            `${snap.duration_ms}ms`
        );
      }
    },
  });

  const carriedCount = feed.utilities.filter((u) => u.status === 'partial').length;
  log(
    `\n[etl] cycle=${feed.generated_at} publish=ok duration_ms=${feed.duration_ms} ` +
      `utilities=${feed.totals.utilities_succeeded}/${feed.totals.utilities_queried} ` +
      `failed=${feed.totals.utilities_failed} carried_forward=${carriedCount} ` +
      `outages=${feed.totals.outages_extracted} customers_out=${feed.totals.customers_affected_reported} ` +
      `customers_tracked=${feed.totals.customers_tracked}`
  );

  if (args.stdout) {
    const fmt = args.formats[0];
    const payload =
      fmt === 'json'
        ? serializeJson(feed, true)
        : fmt === 'ndjson'
          ? serializeNdjson(feed.outages)
          : fmt === 'geojson'
            ? serializeGeoJson(feed)
            : serializeCsv(feed.outages);
    process.stdout.write(payload);
    return;
  }

  const baseName = args.countries?.length === 1
    ? `outages-${args.countries[0].toLowerCase()}-latest`
    : 'outages-latest';

  // The published outages-latest.* set always includes csv (and the other three formats), so a run
  // started with a --format that omits csv cannot leave output/outages-latest.csv frozen.
  // Formats selected on the command line are still honoured for --stdout.
  const publishFormats = Array.from(new Set<OutputFormat>([...args.formats, 'json', 'geojson', 'ndjson', 'csv']));
  const files = await writeFeedOutputs(feed, args.outDir, publishFormats, baseName);
  log(`[ETL] Wrote ${files.length} file(s):`);
  for (const f of files) {
    log(`  - ${f}`);
  }

  // Lightweight summary feed (totals + rollups, no incidents/polygons) -> outages-summary.json
  const summaryFile = await writeSummaryOutput(feed, args.outDir);
  log(`  - ${summaryFile}`);

  // Phase 2: history rollups + change diffs (best-effort)
  try {
    const hist = await processHistoryAndChanges(feed, args.outDir);
    log(`[history] changes=${hist.changesWritten} hourlyUpdated=${hist.hourlyUpdated}`);
  } catch (err) {
    console.error('[history] failed:', err instanceof Error ? err.message : err);
  }

  // Phase 3: PMTiles vector tiles of outage points (best-effort; never fails the cycle)
  try {
    const pm = await writePmtiles(feed, args.outDir);
    if (pm) {
      log(`[pmtiles] wrote ${pm.tiles} tiles (${pm.points} points, ${pm.bytes} bytes) -> ${pm.file}`);
    }
  } catch (err) {
    console.error('[pmtiles] failed:', err instanceof Error ? err.message : err);
  }

  // 24h change events as viewable GeoJSON points
  try {
    const cg = await writeChangesGeoJson(feed, args.outDir);
    if (cg) log(`[changes-geojson] wrote ${cg.points} points -> ${cg.file}`);
  } catch (err) {
    console.error('[changes-geojson] failed:', err instanceof Error ? err.message : err);
  }

  // County / sub-county areas layer: static OSM boundary tiles (published when rebuilt) +
  // per-cycle stats JSON joined by area_key (best-effort; never fails the cycle)
  try {
    const bt = await syncBoundaryTiles(args.outDir);
    if (bt) log('[areas] ' + bt);
    const ar = await writeAreasLayer(feed, args.outDir);
    if (ar) {
      const m = ar.match;
      const pct = (a: number, b: number) => (b > 0 ? ((a / b) * 100).toFixed(1) : '100.0');
      log(
        `[areas] wrote ${ar.areasWithOutages} areas with outages (${ar.bytes} bytes) in ${ar.durationMs}ms; ` +
          `matched ${m.matched_areas}/${m.total_areas} by_county areas (${pct(m.matched_areas, m.total_areas)}%), ` +
          `${m.matched_customers_out}/${m.total_customers_out} customers_out (${pct(m.matched_customers_out, m.total_customers_out)}%) -> ${ar.statsFile}`
      );
    }
  } catch (err) {
    console.error('[areas] failed:', err instanceof Error ? err.message : err);
  }

  // Optional service-territory polygons (adapters implementing fetchCoverageArea, e.g. BKW).
  // Best-effort: never fails the cycle. Adapters cache the polygon on disk and refresh daily.
  try {
    const areas = (
      await Promise.all(
        selectAdapters({
          countries: args.countries,
          regions: args.regions,
          utilities: args.utilities,
        }).map((a) =>
          a.fetchCoverageArea
            ? a.fetchCoverageArea(path.join(args.outDir, '.cache')).catch(() => null)
            : Promise.resolve(null)
        )
      )
    ).filter((a): a is NonNullable<typeof a> => a !== null);
    const terrFile = await writeServiceTerritories(areas, args.outDir);
    if (terrFile) log('[ETL] Service territories: ' + terrFile + ' (' + areas.length + ' utility polygon(s))');
  } catch (err) {
    console.error('[etl] service territory output failed:', err instanceof Error ? err.message : err);
  }

  // v2 scope shards for SEO pages and lists (best-effort; full runs only)
  try {
    const sh = await writeShards(feed, args.outDir);
    if (sh) {
      log(
        `[shards] wrote ${sh.files} files (${sh.bytes} bytes; global=${sh.counts.global} countries=${sh.counts.country} ` +
          `regions=${sh.counts.region} utilities=${sh.counts.utility} stamped=${sh.counts.stamped}; ` +
          `largest scope shard ${sh.maxScopeBytes} bytes) in ${sh.durationMs}ms`
      );
    }
  } catch (err) {
    console.error('[shards] failed:', err instanceof Error ? err.message : err);
  }

  // Mirror to Bunny Storage (best-effort, non-blocking for local success)
  void publishOutagesToBunny(args.outDir, baseName).catch((err) => {
    console.error('[bunny] publish failed:', err);
  });
  void publishShardsToBunny(args.outDir).catch((err) => {
    console.error('[shards-bunny] publish failed:', err);
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.jpProxy) {
    process.env.JAPAN_EGRESS_PROXY_URL = args.jpProxy;
  }
  if (args.jpProxyAll) {
    process.env.JAPAN_EGRESS_PROXY_ALL_JP = 'true';
  }

  if (args.help) {
    printHelp();
    return;
  }

  if (args.list) {
    printRegistryList();
    return;
  }

  if (args.coverage) {
    printCoverageReport(args);
    return;
  }

  await executeOnce(args);

  if (args.watchSeconds !== null) {
    const intervalMs = args.watchSeconds * 1000;
    let running = false;
    console.error(`[etl] watch mode active: polling every ${args.watchSeconds}s...`);
    setInterval(() => {
      if (running) {
        console.error('[etl] previous cycle still in flight; skipping overlapping tick');
        return;
      }
      running = true;
      executeOnce(args)
        .catch((err) => {
          console.error('[etl] scheduled run failed:', err);
        })
        .finally(() => {
          running = false;
        });
    }, intervalMs);
  }
}

main().catch((err) => {
  console.error('[ETL] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
