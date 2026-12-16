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

// ... (full file content would be inserted here in a real call)
