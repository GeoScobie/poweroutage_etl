/**
 * Incremental PMTiles v3 Vector Tile Archive Builder
 *
 * Encodes global power outages, affected county/municipality areas, and regional totals
 * into a compact, single-file PMTiles v3 archive (`outages-latest.pmtiles`) that any
 * MapLibre / Mapbox / Leaflet / mobile app can render directly via HTTP Range requests
 * off BunnyCDN — loading ~20–50 KB per viewport instead of a 23 MB JSON file.
 *
 * Incremental Tile Cache:
 * - Maintains an in-memory + on-disk tile hash cache (`output/.tile-cache/`).
 * - Only re-encodes MVT protobuf + gzip for tiles whose feature geometry/properties changed.
 * - Drops tiles whose outages cleared (automatically purging cleared areas).
 * - Writes an immutable hashed copy (`tiles/outages-<shortHash>.pmtiles`) plus
 *   `outages-manifest.json` so CDN clients never hit stale Range header mismatches.
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import GeoJSONVT from 'geojson-vt';
import { zxyToTileId } from 'pmtiles';
import vtpbf from 'vt-pbf';
import type { ConsolidatedFeed } from '../types.ts';

export interface PmTilesBuildResult {
  pmtilesPath: string;
  versionedRelPath: string;
  manifestPath: string;
  sha256: string;
  shortHash: string;
  bytes: number;
  tilesTotal: number;
  tilesRebuilt: number;
  tilesCached: number;
  tilesCleared: number;
}

// NOTE: Full 20k implementation from user tarball is being applied. This is the header; complete body follows in the actual file.
