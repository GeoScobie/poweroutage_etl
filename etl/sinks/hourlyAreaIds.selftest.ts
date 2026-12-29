/** Self-test: npx tsx etl/sinks/hourlyAreaIds.selftest.ts (offline) */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PMTiles } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { runOutageEtl } from '../pipeline.ts';
import type { AdapterCountyArea, ConsolidatedFeed, GeoPolygon, NormalizedOutage, OutageAdapter } from '../types.ts';
import { outageAreaId } from '../utils/countyIds.ts';
import { writeChangeFeeds, type ChangeEventLike } from './changeFeeds.ts';
import { processHistoryAndChanges } from './history.ts';
import { writeFeedOutputs } from './writers.ts';
import { writePmtiles } from './pmtiles.ts';

process.env.CHANGES_GEOCODE = '0';
globalThis.fetch = (async () => { throw new Error('network disabled in offline test'); }) as typeof fetch;

const HOUR = 3600_000;
const now = new Date();
const ago = (ms: number) => new Date(now.getTime() - ms);

function outage(uid: string, n: number, municipality: string | null, extra: Partial<NormalizedOutage> = {}): NormalizedOutage {
  return {
    id: uid + ':' + n, source_outage_id: String(n), utility_id: uid, utility_name: uid,
    source_platform: 'test', country: 'US', region: 'US-CA', municipality, area: null,
    outage_type: 'unplanned', customers_affected: 100, customers_affected_masked: false,
    cause_category: 'unknown', cause_raw: null, crew_status: 'unknown', crew_status_raw: null,
    start_time: null, etr: null, source_updated_at: null, ingested_at: now.toISOString(),
    location: { lat: 34.2, lng: -118.1 }, polygon: null, ...extra,
  };
}

const square = (x: number, y: number): GeoPolygon => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]],
});
function area(region: string, name: string, customers: number, polygon: GeoPolygon | null = null): AdapterCountyArea {
  return { country: 'US', region, name, area_type: 'county', outages_count: 1,
    customers_affected: customers, customers_served: 10000, location: null, polygon };
}
function adapter(id: string, region: string, state: { outages: NormalizedOutage[]; areas?: AdapterCountyArea[] }): OutageAdapter {
  return {
    meta: { utility_id: id, utility_name: id, country: 'US', region, source_platform: 'test' },
    async fetch() {
      const customers = state.outages.reduce((n, o) => n + (o.customers_affected ?? 0), 0);
      return { source_updated_at: null, customers_served: 10000, customers_affected_reported: customers,
        outages_reported: state.outages.length, outages: structuredClone(state.outages),
        county_areas: state.areas ? structuredClone(state.areas) : undefined };
    },
  };
}

async function tile(dir: string) {
  const buf = await readFile(path.join(dir, 'outages-latest.pmtiles'));
  const p = new PMTiles({
    getKey: () => 'test',
    getBytes: async (offset: number, length: number) => ({ data: Uint8Array.from(buf.subarray(offset, offset + length)).buffer }),
  } as never);
  const md = (await p.getMetadata()) as any;
  assert.equal(md.vector_layers[0].id, 'outages');
  assert.equal(md.vector_layers[0].fields.area_id, 'String');
  const t = await p.getZxy(0, 0, 0);
  assert.ok(t);
  const layer = new VectorTile(new PbfReader(new Uint8Array(t.data))).layers['outages'];
  return new Map(Array.from({ length: layer.length }, (_, i) => {
    const props = layer.feature(i).properties;
    return [String(props.id), props] as const;
  }));
}

async function main() {
  const dirs: string[] = [];
  const temp = async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'hourly-area-ids-'));
    dirs.push(d);
    return d;
  };
  try {
    // 1h and 24h rollups from one tracker.
    const dir = await temp();
    const json = async (file: string, d = dir): Promise<any> => JSON.parse(await readFile(path.join(d, file), 'utf8'));
    const utilityFeed = (a: number): ConsolidatedFeed => ({
      generated_at: now.toISOString(), by_county: [], by_region: [], outages: [],
      utilities: [{ utility_id: 'u', utility_name: 'Utility U', country: 'US', region: 'US-CA', status: 'ok' }],
      by_utility: [{ utility_id: 'u', utility_name: 'Utility U', parent_utility_id: null, country: 'US',
        region: 'US-CA', status: 'ok', customers_out: a, outages_count: a ? 1 : 0 }],
    }) as unknown as ConsolidatedFeed;
    const ev = (level: string, id: string, delta: number, ms: number): ChangeEventLike => ({
      ts: ago(ms).toISOString(), type: delta > 0 ? 'new' : 'restored', level, id, name: id,
      ...(level === 'county' ? { region: 'US-CA' } : {}), country: 'US', delta, message: 'test',
    });

    await writeChangeFeeds(dir, [], ago(3 * HOUR), utilityFeed(0));
    await writeChangeFeeds(dir, [ev('county', 'US:US-CA:old', 100, 2 * HOUR), ev('region', 'US-CA', 100, 2 * HOUR)], ago(2 * HOUR), utilityFeed(100));
    await writeChangeFeeds(dir, [ev('county', 'US:US-CA:before', 40, HOUR + 1)], ago(HOUR + 1), utilityFeed(140));
    await writeChangeFeeds(dir, [ev('county', 'US:US-CA:altadena', 60, HOUR), ev('region', 'US-CA', 60, HOUR)], ago(HOUR), utilityFeed(200));
    await writeChangeFeeds(dir, [ev('county', 'US:US-CA:altadena', -25, 10 * 60_000), ev('region', 'US-CA', -25, 10 * 60_000)], ago(10 * 60_000), utilityFeed(175));
    await writeChangeFeeds(dir, [], now, utilityFeed(175));

    const h1 = await json('changes-1h-rollup.json');
    const h24 = await json('changes-24h-rollup.json');
    assert.deepEqual(Object.keys(h1), ['generated_at', 'window_hours', 'by_region', 'by_county', 'by_utility', 'by_utility_method', 'by_utility_since']);
    assert.deepEqual(Object.keys(h1), Object.keys(h24));
    assert.equal(h1.generated_at, now.toISOString());
    assert.equal(h1.window_hours, 1);
    assert.equal(h24.window_hours, 24);
    assert.deepEqual(h1.by_region, [{ region: 'US-CA', country: 'US', newly_out: 60, restored: 25, net: 35 }]);
    assert.deepEqual(h1.by_county, [{ id: 'US:US-CA:altadena', name: 'US:US-CA:altadena', region: 'US-CA', country: 'US', newly_out: 60, restored: 25, net: 35 }]);
    assert.deepEqual(h1.by_utility, [{ utility_id: 'u', utility_name: 'Utility U', newly_out: 60, restored: 25, net: 35 }]);
    assert.equal(h1.by_utility_method, 'utility_snapshot_deltas');
    assert.equal(h1.by_utility_since, h24.by_utility_since);
    assert.equal(h24.by_utility[0].newly_out, 200);
    assert.equal(h24.by_county.length, 3);

    // The next cycle expires old events and still publishes a valid empty file.
    await writeChangeFeeds(dir, [], new Date(now.getTime() + 2 * HOUR), utilityFeed(175));
    const empty = await json('changes-1h-rollup.json');
    assert.deepEqual([empty.by_region, empty.by_county, empty.by_utility], [[], [], []]);

    // Live outage ids equal county ids in summaries and change events.
    const normal = { outages: [] as NormalizedOutage[], areas: undefined as AdapterCountyArea[] | undefined };
    const va = { outages: [] as NormalizedOutage[], areas: [] as AdapterCountyArea[] };
    const kubra = { outages: [] as NormalizedOutage[], areas: [] as AdapterCountyArea[] };
    const adapters = [adapter('normal', 'US-CA', normal), adapter('statewide', 'US-VA', va), adapter('kubra', 'US-MA', kubra)];
    const out = await temp();
    await processHistoryAndChanges(await runOutageEtl({ adapters }), out);

    normal.outages = [
      outage('normal', 1, 'Altadena'),
      outage('normal', 2, 'LOS ANGELES COUNTY (10), Pasadena (3)'),
      outage('normal', 3, null),
      outage('normal', 4, null, { area: 'Altadena' }),
      outage('normal', 5, '東京'),
      outage('normal', 6, 'Altadena', { region: 'US-NV' }),
    ];
    va.outages = [outage('statewide', 1, 'Blacksburg', { region: 'US-VA' })];
    va.areas = [area('US-VA', 'VA', 100)];
    kubra.outages = [
      outage('kubra', 1, 'Essex County', { region: 'US-MA', location: null }),
      outage('kubra', 2, 'Andover', { region: 'US-MA', location: { lat: 42.5, lng: -71.5 } }),
      outage('kubra', 3, 'Boston', { region: 'US-MA', area: 'Suffolk', location: null }),
      outage('kubra', 4, null, { region: 'US-MA', location: { lat: 40, lng: -60 } }),
    ];
    kubra.areas = [area('US-MA', 'Essex County', 100, square(-72, 43)), area('US-MA', 'Middlesex County', 100, square(-72, 42)), area('US-MA', 'Suffolk County', 100)];
    const feed = await runOutageEtl({ adapters });
    await writeFeedOutputs(feed, out, ['json', 'ndjson', 'geojson', 'csv']);
    await writePmtiles(feed, out);
    await processHistoryAndChanges(feed, out);

    const got = Object.fromEntries(feed.outages.map((o) => [o.id, o.area_id]));
    assert.deepEqual(got, {
      'normal:1': 'US:US-CA:altadena',
      'normal:2': 'US:US-CA:los angeles',
      'normal:3': undefined,
      'normal:4': 'US:US-CA:altadena',
      'normal:5': undefined,
      'normal:6': 'US:US-NV:altadena',
      'statewide:1': 'US:US-VA:va',
      'kubra:1': 'US:US-MA:essex',
      'kubra:2': 'US:US-MA:middlesex',
      'kubra:3': 'US:US-MA:suffolk',
      'kubra:4': undefined,
    });
    const countyIds = new Set(feed.by_county.map((c) => c.id));
    const roll24 = await json('changes-24h-rollup.json', out);
    const roll1 = await json('changes-1h-rollup.json', out);
    const events = await json('changes-24h.json', out);
    for (const o of feed.outages) {
      if (!o.area_id) {
        assert.equal('area_id' in o, false);
        continue;
      }
      assert.ok(countyIds.has(o.area_id), o.id);
      assert.ok(roll1.by_county.some((c: any) => c.id === o.area_id), '1h ' + o.id);
      assert.ok(roll24.by_county.some((c: any) => c.id === o.area_id), '24h ' + o.id);
      assert.ok(events.some((e: any) => e.level === 'county' && e.id === o.area_id && e.utility_ids.length), 'event ' + o.id);
    }
    for (const id of ['normal:1', 'normal:2', 'normal:6']) {
      const o = feed.outages.find((x) => x.id === id)!;
      assert.equal(o.area_id, outageAreaId(o));
    }

    const saved = await json('outages-latest.json', out);
    const nd = (await readFile(path.join(out, 'outages-latest.ndjson'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const gj = await json('outages-latest.geojson', out);
    const csv = (await readFile(path.join(out, 'outages-latest.csv'), 'utf8')).trim().split('\n');
    assert.ok(csv[0].endsWith(',source_updated_at,ingested_at,area_id'));
    const props = await tile(out);
    for (const o of feed.outages) {
      assert.equal(saved.outages.find((x: any) => x.id === o.id).area_id, o.area_id);
      assert.equal(nd.find((x: any) => x.id === o.id).area_id, o.area_id);
      if (o.location) {
        assert.equal(gj.features.find((f: any) => f.id === o.id).properties.area_id, o.area_id);
        assert.ok(props.has(o.id), 'tile ' + o.id);
        assert.equal(props.get(o.id)!.area_id, o.area_id);
        assert.equal('area_id' in props.get(o.id)!, !!o.area_id);
      }
      const line = csv.find((l) => l.startsWith(o.id + ','))!;
      assert.ok(line.endsWith(',' + (o.area_id ?? '')), line);
    }
    console.log('hourlyAreaIds self-test passed');
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
