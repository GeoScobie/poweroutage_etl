/**
 * Phase 3: pure-TypeScript PMTiles v3 writer for outage points.
 *
 * Builds <outDir>/outages-latest.pmtiles from the ConsolidatedFeed on every cycle (full rebuild,
 * atomic temp + rename). Tiles are cut with geojson-vt, encoded with vt-pbf (layer "outages")
 * and gzip-compressed with node:zlib. The npm `pmtiles` package is a reader only, so the archive
 * writer (header, directories, metadata) is implemented here; `pmtiles` provides zxyToTileId and
 * the enums, and is used to read the archive back in the self-test.
 *
 * Archive layout: header (127 bytes) | root directory | metadata JSON | leaf directories | tile data.
 * Internal compression and tile compression are gzip; tile type is MVT; the archive is clustered.
 */

import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { Compression, TileType, zxyToTileId } from 'pmtiles';
import type { ConsolidatedFeed } from '../types.ts';

export const PMTILES_FILENAME = 'outages-latest.pmtiles';
const LAYER_NAME = 'outages';
const MAX_ZOOM = 12;
const INDEX_MAX_ZOOM = 5; // deeper tiles are cut on demand by geojson-vt
const EXTENT = 4096;
const BUFFER = 64; // geojson-vt default tile buffer, in tile units
const HEADER_BYTES = 127;
const ROOT_BUDGET = 16384; // header + root directory + metadata should fit in the first 16 KiB
const MAX_LAT = 85.0511287798;

export interface PmtilesResult {
  file: string;
  tiles: number;
  points: number;
  bytes: number;
}

export interface BuiltTile {
  tileId: number;
  data: Uint8Array; // uncompressed MVT
}

// ---------------------------------------------------------------------------
// Varint / directory encoding (PMTiles v3 spec)
// ---------------------------------------------------------------------------

function pushVarint(out: number[], value: number): void {
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

export interface DirEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

/** Uncompressed v3 directory: count, tileId deltas, run lengths, lengths, offsets. */
export function serializeDirectory(entries: DirEntry[]): Buffer {
  const out: number[] = [];
  pushVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    pushVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) pushVarint(out, e.runLength);
  for (const e of entries) pushVarint(out, e.length);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) {
      pushVarint(out, 0);
    } else {
      pushVarint(out, e.offset + 1);
    }
  }
  return Buffer.from(out);
}

function buildRootAndLeaves(
  entries: DirEntry[],
  metadataLength: number
): { root: Buffer; leaves: Buffer } {
  const budget = ROOT_BUDGET - HEADER_BYTES - metadataLength;
  const flat = gzipSync(serializeDirectory(entries));
  if (entries.length === 0 || flat.length <= budget) {
    return { root: flat, leaves: Buffer.alloc(0) };
  }
  let leafSize = 4096;
  for (;;) {
    const rootEntries: DirEntry[] = [];
    const leafParts: Buffer[] = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = gzipSync(serializeDirectory(entries.slice(i, i + leafSize)));
      rootEntries.push({ tileId: entries[i].tileId, offset, length: chunk.length, runLength: 0 });
      leafParts.push(chunk);
      offset += chunk.length;
    }
    const root = gzipSync(serializeDirectory(rootEntries));
    if (root.length <= budget || leafSize >= entries.length) {
      return { root, leaves: Buffer.concat(leafParts) };
    }
    leafSize *= 2;
  }
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

interface HeaderFields {
  rootOffset: number;
  rootLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafOffset: number;
  leafLength: number;
  dataOffset: number;
  dataLength: number;
  addressedTiles: number;
  tileEntries: number;
  tileContents: number;
  minZoom: number;
  maxZoom: number;
  bounds: [number, number, number, number]; // minLon, minLat, maxLon, maxLat
  center: [number, number]; // lon, lat
  centerZoom: number;
}

function writeU64(buf: Buffer, value: number, offset: number): void {
  buf.writeBigUInt64LE(BigInt(value), offset);
}

function writeLonLat(buf: Buffer, deg: number, offset: number): void {
  buf.writeInt32LE(Math.round(deg * 1e7), offset);
}

function buildHeader(h: HeaderFields): Buffer {
  const buf = Buffer.alloc(HEADER_BYTES);
  buf.write('PMTiles', 0, 'latin1');
  buf.writeUInt8(3, 7);
  writeU64(buf, h.rootOffset, 8);
  writeU64(buf, h.rootLength, 16);
  writeU64(buf, h.metadataOffset, 24);
  writeU64(buf, h.metadataLength, 32);
  writeU64(buf, h.leafOffset, 40);
  writeU64(buf, h.leafLength, 48);
  writeU64(buf, h.dataOffset, 56);
  writeU64(buf, h.dataLength, 64);
  writeU64(buf, h.addressedTiles, 72);
  writeU64(buf, h.tileEntries, 80);
  writeU64(buf, h.tileContents, 88);
  buf.writeUInt8(1, 96); // clustered
  buf.writeUInt8(Compression.Gzip, 97); // internal compression
  buf.writeUInt8(Compression.Gzip, 98); // tile compression
  buf.writeUInt8(TileType.Mvt, 99);
  buf.writeUInt8(h.minZoom, 100);
  buf.writeUInt8(h.maxZoom, 101);
  writeLonLat(buf, h.bounds[0], 102);
  writeLonLat(buf, h.bounds[1], 106);
  writeLonLat(buf, h.bounds[2], 110);
  writeLonLat(buf, h.bounds[3], 114);
  buf.writeUInt8(h.centerZoom, 118);
  writeLonLat(buf, h.center[0], 119);
  writeLonLat(buf, h.center[1], 123);
  return buf;
}

// ---------------------------------------------------------------------------
// Archive assembly (pure function, also used by the self-test)
// ---------------------------------------------------------------------------

export function assembleArchive(
  tiles: BuiltTile[],
  metadata: Record<string, unknown>,
  bounds: [number, number, number, number],
  center: [number, number],
  centerZoom: number,
  /** Set when tile data is already gzip-compressed (saves memory for large static archives). */
  precompressed = false
): { archive: Buffer; tileCount: number; contentCount: number } {
  const sorted = [...tiles].sort((a, b) => a.tileId - b.tileId);

  // Tile data in tileId order; identical tiles are stored once and referenced by offset.
  const dataParts: Buffer[] = [];
  const seen = new Map<string, { offset: number; length: number }>();
  const entries: DirEntry[] = [];
  let dataLength = 0;
  let minZ = 255;
  let maxZ = 0;
  for (const t of sorted) {
    const gz = precompressed ? Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength) : gzipSync(t.data);
    const key = createHash('sha1').update(gz).digest('hex');
    let loc = seen.get(key);
    if (!loc) {
      loc = { offset: dataLength, length: gz.length };
      seen.set(key, loc);
      dataParts.push(gz);
      dataLength += gz.length;
    }
    const prev = entries[entries.length - 1];
    if (prev && prev.offset === loc.offset && prev.length === loc.length && prev.tileId + prev.runLength === t.tileId) {
      prev.runLength += 1;
    } else {
      entries.push({ tileId: t.tileId, offset: loc.offset, length: loc.length, runLength: 1 });
    }
    // zoom of a tileId is implied by its range; track via the cumulative counts below
  }
  for (const t of sorted) {
    const z = tileIdZoom(t.tileId);
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (sorted.length === 0) {
    minZ = 0;
    maxZ = 0;
  }

  const metadataBuf = gzipSync(Buffer.from(JSON.stringify(metadata), 'utf8'));
  const { root, leaves } = buildRootAndLeaves(entries, metadataBuf.length);

  const rootOffset = HEADER_BYTES;
  const metadataOffset = rootOffset + root.length;
  const leafOffset = metadataOffset + metadataBuf.length;
  const dataOffset = leafOffset + leaves.length;

  const header = buildHeader({
    rootOffset,
    rootLength: root.length,
    metadataOffset,
    metadataLength: metadataBuf.length,
    leafOffset,
    leafLength: leaves.length,
    dataOffset,
    dataLength,
    addressedTiles: sorted.length,
    tileEntries: entries.length,
    tileContents: seen.size,
    minZoom: minZ,
    maxZoom: maxZ,
    bounds,
    center,
    centerZoom,
  });

  return {
    archive: Buffer.concat([header, root, metadataBuf, leaves, ...dataParts]),
    tileCount: sorted.length,
    contentCount: seen.size,
  };
}

/** Zoom level encoded in a Hilbert tile id (tiles at zoom z start at (4^z - 1) / 3). */
function tileIdZoom(tileId: number): number {
  let z = 0;
  let acc = 0;
  for (;;) {
    const count = 4 ** z;
    if (tileId < acc + count) return z;
    acc += count;
    z++;
  }
}

// ---------------------------------------------------------------------------
// Feed -> tiles
// ---------------------------------------------------------------------------

const FIELD_TYPES: Record<string, string> = {
  id: 'String',
  utility_id: 'String',
  utility_name: 'String',
  country: 'String',
  region: 'String',
  customers_affected: 'Number',
  outage_type: 'String',
  cause_category: 'String',
  start_time: 'String',
  area_id: 'String',
};

function clampLat(lat: number): number {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Fractional tile coordinates of a lon/lat at zoom z. */
function lonLatToTile(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const sin = Math.sin((clampLat(lat) * Math.PI) / 180);
  const x = ((lng + 180) / 360) * n;
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
  return { x, y };
}

export async function writePmtiles(
  feed: ConsolidatedFeed,
  outDir: string
): Promise<PmtilesResult | null> {
  const features = feed.outages
    .filter(
      (o) =>
        o.location &&
        Number.isFinite(o.location.lat) &&
        Number.isFinite(o.location.lng) &&
        Math.abs(o.location.lat) <= 90 &&
        Math.abs(o.location.lng) <= 180
    )
    .map((o) => ({
      type: 'Feature' as const,
      geometry: {
        type: 'Point' as const,
        coordinates: [o.location!.lng, o.location!.lat],
      },
      properties: {
        id: o.id,
        utility_id: o.utility_id,
        utility_name: o.utility_name,
        country: o.country,
        region: o.region,
        customers_affected: o.customers_affected ?? 0,
        outage_type: o.outage_type,
        cause_category: o.cause_category,
        start_time: o.start_time ?? '',
        ...(o.area_id ? { area_id: o.area_id } : {}),
      },
    }));

  const tileList: BuiltTile[] = [];
  let bounds: [number, number, number, number] = [0, 0, 0, 0];
  let center: [number, number] = [0, 0];
  let centerZoom = 0;

  if (features.length > 0) {
    let minLng = 180;
    let maxLng = -180;
    let minLat = 90;
    let maxLat = -90;
    for (const f of features) {
      const [lng, lat] = f.geometry.coordinates;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    bounds = [minLng, minLat, maxLng, maxLat];
    center = [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
    const span = Math.max(maxLng - minLng, maxLat - minLat);
    centerZoom = Math.max(0, Math.min(MAX_ZOOM, span > 0 ? Math.floor(Math.log2(360 / span)) : 6));

    const index = geojsonvt(
      { type: 'FeatureCollection', features },
      { maxZoom: MAX_ZOOM, indexMaxZoom: INDEX_MAX_ZOOM, indexMaxPoints: 100000, tolerance: 3, extent: EXTENT, buffer: BUFFER }
    );

    // Candidate tiles: each point's tile at every zoom, plus neighbours when the point lies
    // within the tile buffer (so markers near a tile edge are not clipped).
    const edge = BUFFER / EXTENT;
    const candidates = new Set<string>();
    for (const f of features) {
      const [lng, lat] = f.geometry.coordinates;
      for (let z = 0; z <= MAX_ZOOM; z++) {
        const n = 2 ** z;
        const { x: fx, y: fy } = lonLatToTile(lng, lat, z);
        const tx = Math.min(n - 1, Math.max(0, Math.floor(fx)));
        const ty = Math.min(n - 1, Math.max(0, Math.floor(fy)));
        const dxs = [0];
        const dys = [0];
        if (fx - tx < edge) dxs.push(-1);
        if (tx + 1 - fx < edge) dxs.push(1);
        if (fy - ty < edge) dys.push(-1);
        if (ty + 1 - fy < edge) dys.push(1);
        for (const dx of dxs) {
          for (const dy of dys) {
            const x = tx + dx;
            const y = ty + dy;
            if (x < 0 || y < 0 || x >= n || y >= n) continue;
            candidates.add(z + '/' + x + '/' + y);
          }
        }
      }
    }

    for (const key of candidates) {
      const [z, x, y] = key.split('/').map(Number);
      const tile = index.getTile(z, x, y);
      if (!tile || !tile.features || tile.features.length === 0) continue;
      // @types/vt-pbf types the layer value as a whole GeoJSONVT index; at runtime it takes a tile.
      const layers = { [LAYER_NAME]: tile } as unknown as Parameters<typeof vtpbf.fromGeojsonVt>[0];
      const pbf = vtpbf.fromGeojsonVt(layers, { version: 2, extent: EXTENT });
      tileList.push({ tileId: zxyToTileId(z, x, y), data: pbf });
    }
  }

  const metadata = {
    name: 'Power Outages',
    description: 'Live power outage points (one feature per reported outage), rebuilt every ETL cycle',
    version: '1',
    type: 'overlay',
    format: 'pbf',
    generated_at: feed.generated_at,
    attribution: 'Utility outage maps; aggregated by DisasterDB (poweroutagemap.live)',
    minzoom: 0,
    maxzoom: MAX_ZOOM,
    bounds,
    center: [center[0], center[1], centerZoom],
    vector_layers: [
      {
        id: LAYER_NAME,
        description: 'Outage points',
        minzoom: 0,
        maxzoom: MAX_ZOOM,
        fields: FIELD_TYPES,
      },
    ],
    tilestats: { layerCount: 1, layers: [{ layer: LAYER_NAME, geometry: 'Point', count: features.length }] },
  };

  const { archive, tileCount } = assembleArchive(tileList, metadata, bounds, center, centerZoom);

  await mkdir(outDir, { recursive: true });
  const filePath = path.join(outDir, PMTILES_FILENAME);
  const tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmpPath, archive);
  await rename(tmpPath, filePath);

  return { file: filePath, tiles: tileCount, points: features.length, bytes: archive.length };
}
