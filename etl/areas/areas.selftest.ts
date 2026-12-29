/**
 * Self-test for the county / sub-county areas layer.
 * Run: npx tsx etl/areas/areas.selftest.ts
 * Uses synthetic OSM relations and polygons; never contacts Overpass or Bunny.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, stat, utimes, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { manifestPath } from '../sinks/staticFiles.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { PMTiles } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { stitchRings, assembleMultiPolygon, simplifyMulti, pointInMulti, representativePoint, type Pos } from './geom.ts';
import { areaKey, looseKey, nameVariants } from './names.ts';
import { joinAreas, writeAreasLayer, polygonKey } from './areasPmtiles.ts';
import { writeBoundaryPmtiles, syncBoundaryTiles } from './boundaryTiles.ts';
import type { BoundaryArtifact, BoundaryFeature } from './buildBoundaries.ts';
import type { CountyAreaSummary, ConsolidatedFeed } from '../types.ts';

let passed = 0;
function pass(msg: string) {
  passed++;
  console.log('  ok - ' + msg);
}

class BufferSource {
  constructor(private buf: Buffer) {}
  getKey() {
    return 'mem';
  }
  async getBytes(offset: number, length: number) {
    const s = this.buf.subarray(offset, offset + length);
    return { data: s.buffer.slice(s.byteOffset, s.byteOffset + s.byteLength) as ArrayBuffer };
  }
}

function square(x0: number, y0: number, x1: number, y1: number): Pos[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ];
}

function feature(tier: 'county' | 'subcounty', osm: number, name: string, region: string, ring: Pos[], level: number): BoundaryFeature {
  const geometry = [[ring]];
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return {
    tier,
    osm_id: osm,
    name,
    names: [name],
    country: region.slice(0, 2),
    region,
    admin_level: level,
    bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    pt: representativePoint(geometry),
    geometry,
  };
}

function row(p: Partial<CountyAreaSummary> & { id: string; name: string; region: string; country: string }): CountyAreaSummary {
  return {
    area_type: 'municipality',
    outages_count: 1,
    customers_affected: 0,
    customers_served: null,
    percent_out: null,
    utilities: ['U1'],
    location: null,
    ...p,
  } as CountyAreaSummary;
}

async function main() {
  // 1. ring stitching from unordered, reversed ways
  {
    const ways: Pos[][] = [
      [[0, 0], [1, 0]],
      [[1, 1], [1, 0]],
      [[0, 1], [1, 1]],
      [[0, 1], [0, 0]],
    ];
    const { rings, unclosed } = stitchRings([ways[2], ways[0], ways[1], ways[3]]);
    assert.equal(unclosed, 0);
    assert.equal(rings.length, 1);
    assert.equal(rings[0].length, 5);
    const open = stitchRings([[[0, 0], [1, 0]], [[2, 2], [3, 3]]]);
    assert.equal(open.unclosed, 2);
    pass('stitchRings joins unordered/reversed ways and reports unclosed chains');
  }

  // 2. holes + point in polygon + representative point
  {
    const mp = assembleMultiPolygon([square(0, 0, 10, 10)], [square(4, 4, 6, 6)]);
    assert.equal(mp.length, 1);
    assert.equal(mp[0].length, 2);
    assert.ok(pointInMulti([1, 1], mp));
    assert.ok(!pointInMulti([5, 5], mp), 'hole is outside');
    assert.ok(!pointInMulti([11, 5], mp));
    const rp = representativePoint([[square(0, 0, 1, 1)]]);
    assert.ok(Math.abs(rp[0] - 0.5) < 1e-9 && Math.abs(rp[1] - 0.5) < 1e-9);
    pass('assembleMultiPolygon assigns holes; point-in-polygon respects holes');
  }

  // 3. simplification keeps closed rings
  {
    const ring: Pos[] = [];
    for (let i = 0; i <= 100; i++) ring.push([i / 100, 0]);
    for (let i = 1; i <= 100; i++) ring.push([1, i / 100]);
    for (let i = 1; i <= 100; i++) ring.push([1 - i / 100, 1]);
    for (let i = 1; i <= 100; i++) ring.push([0, 1 - i / 100]);
    const s = simplifyMulti([[ring]], 0.01);
    assert.equal(s.length, 1);
    assert.ok(s[0][0].length < ring.length);
    assert.deepEqual(s[0][0][0], s[0][0][s[0][0].length - 1]);
    pass('simplifyMulti reduces vertices and keeps rings closed');
  }

  // 4. name normalization
  {
    assert.equal(areaKey('Essex County'), 'essex');
    assert.equal(areaKey('Bécancour'), 'becancour');
    assert.equal(looseKey("St. Mary's County"), looseKey("Saint Mary's County"));
    assert.equal(looseKey('Ville de Mont-Royal'), 'mont royal');
    assert.ok(nameVariants('Rangeley Plt').includes('Rangeley Plantation'));
    assert.ok(nameVariants('The Council of the Municipality of Hunters Hill').includes('Hunters Hill'));
    assert.ok(nameVariants('Council of the City of Sydney').includes('Sydney'));
    pass('name keys fold accents, drop admin words, expand abbreviations');
  }

  const feats: BoundaryFeature[] = [
    feature('county', 1, 'Alpha County', 'US-XX', square(0, 0, 10, 10), 6),
    feature('county', 2, 'Beta County', 'US-XX', square(10, 0, 20, 10), 6),
    feature('county', 3, 'Alpha County', 'US-YY', square(0, 20, 10, 30), 6),
    feature('subcounty', 10, 'Townsville', 'US-XX', square(1, 1, 3, 3), 8),
    feature('subcounty', 11, 'Westmorland Parish', 'CA-NB', square(30, 30, 32, 32), 8),
    feature('county', 12, "Saint Mary's County", 'US-XX', square(20, 0, 30, 10), 6),
  ];

  // 5. join behaviour
  {
    const rows: CountyAreaSummary[] = [
      row({ id: 'US:US-XX:alpha', name: 'Alpha County', region: 'US-XX', country: 'US', area_type: 'county', customers_affected: 50, customers_served: 1000, utilities: ['CountyUtil'], location: { lat: 5, lng: 5 } }),
      row({ id: 'US:US-XX:townsville', name: 'Townsville', region: 'US-XX', country: 'US', customers_affected: 20, utilities: ['TownUtil'], location: { lat: 2, lng: 2 } }),
      row({ id: 'US:US-XX:mill road', name: 'Mill Road', region: 'US-XX', country: 'US', customers_affected: 7, utilities: ['TownUtil'], location: { lat: 8, lng: 8 } }),
      row({ id: 'US:US-XX:countyutil road', name: 'CountyUtil Road', region: 'US-XX', country: 'US', customers_affected: 9, utilities: ['CountyUtil'], location: { lat: 8, lng: 2 } }),
      row({ id: 'US:US-XX:st mary s', name: "St. Mary's County", region: 'US-XX', country: 'US', area_type: 'county', customers_affected: 3, location: { lat: 5, lng: 25 } }),
      row({ id: 'CA:CA-NB:westmorland', name: 'Westmorland Parish', region: 'CA-NB', country: 'CA', area_type: 'county', customers_affected: 4, location: { lat: 31, lng: 31 } }),
      row({ id: 'US:US-XX:nowhere zone', name: 'Nowhere Zone', region: 'US-XX', country: 'US', area_type: 'county', customers_affected: 100, location: { lat: 5, lng: 15 } }),
    ];
    const j = joinAreas(feats, rows);
    const byId = new Map(j.rows.map((r) => [r.id, r]));
    assert.equal(byId.get('US:US-XX:alpha')!.area_key, 'c:US:1', 'Alpha in US-XX, not US-YY');
    assert.equal(byId.get('US:US-XX:townsville')!.area_key, 's:US:10');
    assert.equal(byId.get('US:US-XX:st mary s')!.area_key, 'c:US:12', 'St./Saint loose match within region');
    assert.equal(byId.get('CA:CA-NB:westmorland')!.tier, 'subcounty');
    assert.equal(byId.get('US:US-XX:mill road')!.matched, false);
    assert.equal(byId.get('US:US-XX:nowhere zone')!.matched, false);
    const alpha = j.stats.get('c:US:1')!;
    assert.equal(alpha.customers_out, 50);
    assert.equal(alpha.pct_out, 5);
    assert.equal(alpha.id, 'US:US-XX:alpha');
    assert.equal(alpha.rollup_customers_out, 50 + 20 + 7);
    const beta = j.stats.get('c:US:2');
    assert.ok(!beta || beta.customers_out === 0);
    pass('join matches by name/region, loose keys, and rolls sub-areas into counties without double counting');
  }

  // 6. end-to-end files
  {
    const dir = await mkdtemp(path.join(tmpdir(), 'areas-'));
    try {
      const artifact: BoundaryArtifact = {
        version: 1,
        built_at: '2026-12-29T00:00:00.000Z',
        source: 'test',
        osm_base: null,
        attribution: '© OpenStreetMap contributors (ODbL)',
        tolerances: { counties: 0.0008, subcounties: 0.0004 },
        levels: [],
        features: feats,
      };
      await mkdir(path.join(dir, '.areas'), { recursive: true });
      await writeFile(path.join(dir, '.areas', 'areas-boundaries.json.gz'), gzipSync(Buffer.from(JSON.stringify(artifact))));
      const pm = await writeBoundaryPmtiles(artifact, path.join(dir, '.areas'));
      assert.ok(pm.bytes > 0);
      const staged = await syncBoundaryTiles(dir);
      assert.ok(staged && staged.includes('areas-boundaries.pmtiles'));
      assert.equal(await syncBoundaryTiles(dir), null, 'second sync is a no-op');

      {
        const src = path.join(dir, '.areas', 'areas-boundaries.pmtiles');
        const dst = path.join(dir, 'areas-boundaries.pmtiles');
        const sourceManifest = JSON.parse(await readFile(manifestPath(src), 'utf8'));
        const destManifest = JSON.parse(await readFile(manifestPath(dst), 'utf8'));
        const digest = createHash('sha256').update(await readFile(src)).digest('hex').toUpperCase();
        assert.equal(sourceManifest.sha256, digest);
        assert.equal(destManifest.sha256, digest);
        assert.equal(destManifest.mtimeMs, (await stat(dst)).mtimeMs);
        const before = await stat(dst);
        await chmod(src, 0);
        try {
          assert.equal(await syncBoundaryTiles(dir), null, 'unchanged sync does not read the tiles');
          await rm(path.join(dir, '.state', 'areas-boundaries-sync.json'));
          assert.equal(await syncBoundaryTiles(dir), null, 'existing staged copy is adopted');
        } finally {
          await chmod(src, 0o644);
        }
        const after = await stat(dst);
        assert.equal(after.ino, before.ino);
        assert.equal(after.mtimeMs, before.mtimeMs);

        // Deleted published copy is restored.
        await rm(dst);
        assert.ok(await syncBoundaryTiles(dir));
        assert.deepEqual(await readFile(dst), await readFile(src));

        // A different build is staged even if its timestamp is older and its size is unchanged.
        const changed = await readFile(src);
        changed[changed.length - 1] ^= 1;
        await writeFile(src, changed);
        const older = new Date('2020-01-01T00:00:00Z');
        await utimes(src, older, older);
        assert.ok(await syncBoundaryTiles(dir));
        assert.deepEqual(await readFile(dst), changed);
        await assert.rejects(stat(manifestPath(dst)), 'stale manifest is not carried over');
        assert.equal(await syncBoundaryTiles(dir), null);

        // Legacy destination without manifests or sync state is adopted without copying.
        await rm(path.join(dir, '.state', 'areas-boundaries-sync.json'));
        const legacyBefore = await stat(dst);
        assert.equal(await syncBoundaryTiles(dir), null);
        assert.equal((await stat(dst)).ino, legacyBefore.ino);

        await writeBoundaryPmtiles(artifact, path.join(dir, '.areas'));
        assert.ok(await syncBoundaryTiles(dir), 'rebuild is staged');
        assert.equal(await syncBoundaryTiles(dir), null);
        pass('static boundary manifest written at build; sync copies only when needed');
      }

      const buf = await readFile(path.join(dir, 'areas-boundaries.pmtiles'));
      const p = new PMTiles(new BufferSource(buf) as any);
      const h = await p.getHeader();
      assert.equal(h.minZoom, 4);
      assert.equal(h.maxZoom, 12);
      const meta = (await p.getMetadata()) as any;
      assert.deepEqual(meta.vector_layers.map((l: any) => l.id), ['counties', 'subcounties']);
      const decode = async (z: number, lng: number, lat: number) => {
        const n = 2 ** z;
        const x = Math.floor(((lng + 180) / 360) * n);
        const s = Math.sin((lat * Math.PI) / 180);
        const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
        const t = await p.getZxy(z, x, y);
        if (!t) return null;
        return new VectorTile(new PbfReader(new Uint8Array(t.data)));
      };
      const z5 = await decode(5, 5, 5);
      assert.ok(z5 && z5.layers.counties, 'counties present at z5');
      assert.ok(!z5!.layers.subcounties, 'no subcounties at z5');
      const z6 = await decode(6, 2, 2);
      assert.ok(z6 && !z6.layers.subcounties, 'no subcounties at z6');
      const z9 = await decode(9, 2, 2);
      assert.ok(z9 && z9.layers.subcounties, 'subcounties present at z9');
      const layer = z9!.layers.subcounties;
      let found = false;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        assert.equal(f.type, 3, 'polygon geometry');
        if (f.properties.name === 'Townsville') {
          found = true;
          assert.equal(f.properties.area_key, 's:US:10');
          assert.equal(f.properties.id, 'US:US-XX:townsville');
        }
      }
      assert.ok(found);
      pass('static boundary PMTiles has counties z4-10 and subcounties z8-12 with area_key');

      const feed = {
        generated_at: '2026-12-29T20:00:00.000Z',
        by_county: [
          row({ id: 'US:US-XX:alpha', name: 'Alpha County', region: 'US-XX', country: 'US', area_type: 'county', customers_affected: 50, customers_served: 1000, utilities: ['CountyUtil'], location: { lat: 5, lng: 5 } }),
          row({ id: 'US:US-XX:townsville', name: 'Townsville', region: 'US-XX', country: 'US', customers_affected: 20, utilities: ['TownUtil'], location: { lat: 2, lng: 2 } }),
        ],
      } as unknown as ConsolidatedFeed;
      const res = await writeAreasLayer(feed, dir);
      assert.ok(res);
      const stats = JSON.parse(await readFile(path.join(dir, 'outages-areas.json'), 'utf8'));
      assert.equal(stats.key, 'area_key');
      assert.deepEqual(stats.stats['c:US:1'].slice(0, 6), ['US:US-XX:alpha', 50, 1000, 5, 1, 'CountyUtil']);
      assert.equal(stats.stats['c:US:1'][6], 70, 'rollup includes Townsville');
      assert.deepEqual(stats.stats['s:US:10'].slice(0, 2), ['US:US-XX:townsville', 20]);
      assert.equal(stats.stats['c:US:2'], undefined, 'areas with nothing to show are omitted (default 0)');
      assert.equal(stats.match.matched_areas, 2);
      const match = JSON.parse(await readFile(path.join(dir, 'outages-areas-match.json'), 'utf8'));
      assert.equal(match.total_areas, 2);
      pass('per-cycle outages-areas.json keyed by area_key with stats tuple and rollup');

      const empty = await mkdtemp(path.join(tmpdir(), 'areas-empty-'));
      assert.equal(await writeAreasLayer(feed, empty), null);
      await rm(empty, { recursive: true, force: true });
      pass('missing boundary artifact skips the areas layer without failing');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  assert.equal(polygonKey(feats[0]), 'c:US:1');
  console.log('areas selftest: ' + passed + ' passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
