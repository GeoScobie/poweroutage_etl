/**
 * Self-contained check for the PMTiles writer (no test framework).
 * Run: npm run test:pmtiles
 *
 * Builds archives from a synthetic feed (and a large synthetic tile set to force leaf directories),
 * reads them back with the `pmtiles` reader and decodes a tile with @mapbox/vector-tile + pbf.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { PMTiles, TileType, Compression, tileIdToZxy, zxyToTileId, type Source, type RangeResponse } from 'pmtiles';
import { assembleArchive, PMTILES_FILENAME, writePmtiles } from './pmtiles.ts';
import type { ConsolidatedFeed } from '../types.ts';

class BufferSource implements Source {
  constructor(private buf: Buffer, private key = 'mem') {}
  getKey(): string {
    return this.key;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const slice = this.buf.subarray(offset, offset + length);
    return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer };
  }
}

function fakeFeed(points: Array<[number, number, number]>): ConsolidatedFeed {
  return {
    generated_at: '2026-12-14T18:00:00.000Z',
    outages: points.map(([lng, lat, cust], i) => ({
      id: 'u:' + i,
      utility_id: 'u',
      utility_name: 'Test Utility',
      country: 'CA',
      region: 'CA-BC',
      customers_affected: cust,
      outage_type: 'unplanned',
      cause_category: 'weather',
      start_time: '2026-12-14T17:00:00Z',
      location: { lat, lng },
    })),
  } as unknown as ConsolidatedFeed;
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pmtiles-selftest-'));
  try {
    // 1. Real feed -> archive -> read back
    const pts: Array<[number, number, number]> = [
      [-123.1, 49.28, 120],
      [-123.11, 49.281, 5],
      [-114.07, 51.05, 900],
      [-79.38, 43.65, 40],
      [-73.57, 45.5, 2500],
    ];
    const res = await writePmtiles(fakeFeed(pts), dir);
    assert.ok(res, 'archive written');
    assert.equal(res.points, pts.length);
    assert.equal(path.basename(res.file), PMTILES_FILENAME);
    const buf = await readFile(res.file);
    assert.equal(buf.length, res.bytes);
    assert.equal(buf.subarray(0, 7).toString('latin1'), 'PMTiles');
    assert.equal(buf[7], 3);

    const pm = new PMTiles(new BufferSource(buf));
    const header = await pm.getHeader();
    assert.equal(header.specVersion, 3);
    assert.equal(header.tileType, TileType.Mvt);
    assert.equal(header.tileCompression, Compression.Gzip);
    assert.equal(header.internalCompression, Compression.Gzip);
    assert.equal(header.clustered, true);
    assert.equal(header.numAddressedTiles, res.tiles);
    assert.ok(header.minLon <= -123.1 && header.maxLon >= -73.57, 'bounds cover data');
    const meta = (await pm.getMetadata()) as { vector_layers: Array<{ id: string }> };
    assert.equal(meta.vector_layers[0].id, 'outages');

    const t0 = await pm.getZxy(0, 0, 0);
    assert.ok(t0, 'z0 tile exists');
    const vt = new VectorTile(new PbfReader(new Uint8Array(t0.data)));
    const layer = vt.layers['outages'];
    assert.ok(layer, 'outages layer present in z0 tile');
    assert.equal(layer.length, pts.length);
    const f0 = layer.feature(0);
    assert.equal(f0.properties.utility_name, 'Test Utility');
    assert.ok(typeof f0.properties.customers_affected === 'number');

    // z12 tile for Vancouver exists and contains its points
    const n = 2 ** 12;
    const x = Math.floor(((-123.1 + 180) / 360) * n);
    const sin = Math.sin((49.28 * Math.PI) / 180);
    const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
    const tz = await pm.getZxy(12, x, y);
    assert.ok(tz, 'z12 tile exists');
    const layerZ = new VectorTile(new PbfReader(new Uint8Array(tz.data))).layers['outages'];
    assert.ok(layerZ && layerZ.length >= 1);

    // 2. Empty feed -> valid empty archive
    const empty = await writePmtiles(fakeFeed([]), dir);
    assert.ok(empty && empty.tiles === 0);
    const pe = new PMTiles(new BufferSource(await readFile(empty.file)));
    assert.equal((await pe.getHeader()).numAddressedTiles, 0);
    assert.equal(await pe.getZxy(0, 0, 0), undefined);

    // 3. Many tiles -> leaf directories, every tile retrievable, identical tiles deduplicated
    const tiles = [] as Array<{ tileId: number; data: Uint8Array }>;
    const total = 30000;
    const payload = (i: number) => 'tile-' + (i % 20000) + '-' + 'x'.repeat(((i % 20000) * 7919) % 97);
    let seed = 12345;
    let tileId = 100000;
    for (let i = 0; i < total; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      tileId += 1 + (seed % 5000); // sparse, irregular ids so the directory does not compress away
      tiles.push({ tileId, data: Buffer.from(payload(i)) });
    }
    const big = assembleArchive(tiles, { name: 'big' }, [-180, -85, 180, 85], [0, 0], 0);
    const pb = new PMTiles(new BufferSource(big.archive));
    const bh = await pb.getHeader();
    assert.ok((bh.leafDirectoryLength ?? 0) > 0, 'leaf directories used');
    assert.equal(bh.numAddressedTiles, total);
    assert.ok(bh.numTileContents < total, 'identical tiles deduplicated');
    for (const i of [0, 1, 4999, 5000, 14999, 20000, 29999]) {
      const [z, x2, y2] = tileIdToZxy(tiles[i].tileId);
      const got = await pb.getZxy(z, x2, y2);
      assert.ok(got, 'tile ' + i + ' found');
      assert.equal(Buffer.from(got.data).toString(), payload(i));
    }
    console.log('pmtiles self-test OK: ' + res.tiles + ' tiles / ' + res.bytes + ' bytes; leaf test ' + total + ' tiles');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('pmtiles self-test FAILED:', err);
  process.exit(1);
});
