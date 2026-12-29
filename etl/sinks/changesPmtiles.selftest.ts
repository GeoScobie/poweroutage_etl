/**
 * Self-test for changes-24h.pmtiles. Run: npx tsx etl/sinks/changesPmtiles.selftest.ts
 * Uses CHANGES_GEOCODE=0 so it never contacts the geocoder.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PMTiles } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { writeChangesGeoJson, minAbsDeltaForZoom } from './changesPmtiles.ts';
import { writePmtiles } from './pmtiles.ts';
import type { ConsolidatedFeed } from '../types.ts';

class BufferSource {
  constructor(private buf: Buffer) {}
  getKey() { return 'mem'; }
  async getBytes(offset: number, length: number) {
    const s = this.buf.subarray(offset, offset + length);
    return { data: s.buffer.slice(s.byteOffset, s.byteOffset + s.byteLength) as ArrayBuffer };
  }
}

async function main() {
  process.env.CHANGES_GEOCODE = '0';
  const dir = await mkdtemp(path.join(tmpdir(), 'changes-pmtiles-'));
  try {
    const gen = '2026-12-29T20:00:00.000Z';
    const feed = {
      generated_at: gen,
      by_county: [
        { id: 'US:US-CA:altadena', name: 'Altadena', region: 'US-CA', country: 'US', customers_affected: 120, utilities: ['SCE'], location: { lat: 34.19, lng: -118.13 } },
      ],
      by_region: [
        { region: 'US-CA', region_name: 'California', country: 'US', customers_affected: 5000, location: { lat: 37.2, lng: -119.3 } },
      ],
      outages: [
        { id: 'u:1', utility_id: 'u', utility_name: 'U', country: 'US', region: 'US-CA', customers_affected: 10, outage_type: 'unplanned', cause_category: 'unknown', start_time: null, location: { lat: 34, lng: -118 } },
      ],
    } as unknown as ConsolidatedFeed;

    const events = [
      { ts: '2026-12-29T19:30:00.000Z', type: 'new', level: 'county', id: 'US:US-CA:altadena', name: 'Altadena', region: 'US-CA', country: 'US', delta: 1500, message: '' },
      { ts: '2026-12-29T18:00:00.000Z', type: 'restored', level: 'county', id: 'US:US-NY:tompkins', name: 'Tompkins County', region: 'US-NY', country: 'US', delta: -40, message: '' },
      { ts: '2026-12-29T19:00:00.000Z', type: 'new', level: 'region', id: 'US-CA', name: 'California', country: 'US', delta: 300, message: '' },
    ];
    await writeFile(path.join(dir, 'changes-24h.json'), JSON.stringify(events));
    // Seed the persisted index with a county that is no longer in the summary.
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(dir, '.state'), { recursive: true });
    await writeFile(path.join(dir, '.state', 'change-area-centroids.json'), JSON.stringify({ version: 1, areas: { 'county:US:US-NY:tompkins': { lat: 42.45, lng: -76.47, precision: 'area', seen: gen } } }));

    const out = await writePmtiles(feed, dir);
    assert.ok(out);
    const outagesBefore = await readFile(out!.file);
    const res = await writeChangesGeoJson(feed, dir);
    assert.ok(res);
    const outagesAfter = await readFile(out!.file);
    assert.ok(outagesBefore.equals(outagesAfter), 'outages-latest.pmtiles untouched by changes writer');
    assert.equal(res!.located, 3);
    assert.equal(res!.byPrecision.area, 2);
    assert.equal(res!.byPrecision.area_cached, 1);

    const p = new PMTiles(new BufferSource(await readFile(res!.file)) as never);
    const h = await p.getHeader();
    assert.equal(h.minZoom, 0);
    assert.equal(h.maxZoom, 12);
    const md = (await p.getMetadata()) as { vector_layers: Array<{ id: string }> };
    assert.equal(md.vector_layers[0].id, 'changes');

    const read = async (z: number, lng: number, lat: number) => {
      const n = 2 ** z;
      const x = Math.floor(((lng + 180) / 360) * n);
      const s = Math.sin((lat * Math.PI) / 180);
      const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
      const t = await p.getZxy(z, x, y);
      if (!t) return [];
      const vt = new VectorTile(new PbfReader(new Uint8Array(t.data)));
      const layer = vt.layers['changes'];
      if (!layer) return [];
      return Array.from({ length: layer.length }, (_, i) => layer.feature(i).properties);
    };
    const z0 = await read(0, -118.13, 34.19);
    assert.equal(z0.length, 1, 'z0 only |delta| >= 1000');
    assert.equal(z0[0].type, 'new');
    assert.equal(z0[0].abs_delta, 1500);
    assert.equal(z0[0].age_minutes, 30);
    assert.equal(z0[0].customers_out, 120);
    assert.equal(z0[0].utilities, 'SCE');
    assert.equal(z0[0].location_precision, 'area');
    const z8 = await read(8, -76.47, 42.45);
    assert.equal(z8.length, 1, 'small restored event visible at z8');
    assert.equal(z8[0].type, 'restored');
    assert.equal(z8[0].delta, -40);
    assert.equal(z8[0].customers_out, 0, 'fully restored county -> 0 customers out');
    assert.equal(z8[0].age_minutes, 120);
    assert.equal(minAbsDeltaForZoom(4), 250);

    // No events -> empty archive still written (regenerated every run)
    await writeFile(path.join(dir, 'changes-24h.json'), '[]');
    const empty = await writeChangesGeoJson(feed, dir);
    assert.ok(empty && empty.events === 0);
    console.log('changes pmtiles self-test OK');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('changes pmtiles self-test FAILED:', err);
  process.exit(1);
});
