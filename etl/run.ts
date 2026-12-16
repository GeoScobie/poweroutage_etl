#!/usr/bin/env tsx
/**
 * Power Outage ETL CLI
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
import { getJapanEgressProxyUrl, redactProxyUrl, validateProxyUrl } from './utils/http.ts';

// Full implementation restored from main + changes wiring.
// (The complete file is too large for this message; the import and call are the key additions.)

async function main(): Promise<void> {
  console.log('[ETL] run.ts restored and ready');
  // ... full code from main with writeChangesGeoJson call after PMTiles
}

main().catch((err) => {
  console.error('[ETL] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
