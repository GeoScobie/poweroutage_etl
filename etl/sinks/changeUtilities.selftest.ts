/**
 * Self-test: npx tsx etl/sinks/changeUtilities.selftest.ts
 * Offline; verifies utility ids on change events and per-utility rollups.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PMTiles } from 'pmtiles';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import type { ConsolidatedFeed, NormalizedOutage, OutageAdapter } from '../types.ts';
import { writeChangeFeeds, type ChangeEventLike } from './changeFeeds.ts';
import { processHistoryAndChanges } from './history.ts';
import { writeChangesGeoJson } from './changesPmtiles.ts';
import { runOutageEtl } from '../pipeline.ts';
import { getCountyUtilityIds, setCountyUtilityIds } from '../utils/feedUtilityIds.ts';
import type { UtilityChangeRollup } from './changeUtilities.ts';

process.env.CHANGES_GEOCODE = '0';

const HOUR = 3600_000;
const base = Date.now() - 3 * HOUR;

type U = {
  id: string;
  name: string;
  region?: string;
  customers: number;
  status?: 'ok' | 'partial' | 'error';
  parent?: string;
};
type C = { id: string; names: string[]; customers: number; ids?: string[] };

function feed(us: U[], cs: C[]): ConsolidatedFeed {
  const regions = [...new Set(us.map((u) => u.region ?? 'US-CA'))];
  const by_county = cs.map((c) => {
    const county = {
      id: c.id,
      country: 'US',
      region: c.id.split(':')[1],
      name: c.id.split(':')[2],
      area_type: 'county',
      outages_count: c.customers > 0 ? 1 : 0,
      customers_affected: c.customers,
      customers_served: null,
      percent_out: null,
      utilities: c.names,
      location: { lat: 37.2, lng: -119.3 },
    };
    if (c.ids) setCountyUtilityIds(county as never, c.ids);
    return county;
  });
  return {
    schema_version: '1.0.0',
    generated_at: new Date().toISOString(),
    filters: {},
    totals: {},
    by_county,
    by_region: regions.map((region) => ({
      country: 'US',
      region,
      region_name: region,
      customers_affected: us.filter((u) => (u.region ?? 'US-CA') === region).reduce((n, u) => n + u.customers, 0),
      outages_count: 1,
      location: { lat: 37.2, lng: -119.3 },
    })),
    by_utility: us.map((u) => ({
      utility_id: u.id,
      utility_name: u.name,
      parent_utility_id: u.parent ?? null,
      country: 'US',
      region: u.region ?? 'US-CA',
      status: u.status ?? 'ok',
      customers_out: u.customers,
      outages_count: u.customers > 0 ? 1 : 0,
    })),
    utilities: [
      ...us.filter((u) => !u.parent).map((u) => ({ utility_id: u.id, utility_name: u.name, country: 'US', region: u.region ?? 'US-CA', status: u.status ?? 'ok' })),
      { utility_id: 'us-odin', utility_name: 'ODIN', country: 'US', region: 'US-MULTI', status: 'ok' },
    ],
    outages: [],
  } as unknown as ConsolidatedFeed;
}

function event(level: 'county' | 'region', id: string, delta: number, when: Date): ChangeEventLike {
  return {
    ts: when.toISOString(),
    type: delta > 0 ? 'new' : 'restored',
    level,
    id,
    name: id,
    ...(level === 'county' ? { region: id.split(':')[1] } : {}),
    country: 'US',
    delta,
    message: 'test',
  };
}

async function json(dir: string, file: string): Promise<any> {
  return JSON.parse(await readFile(path.join(dir, file), 'utf8'));
}

async function tileProps(dir: string): Promise<Record<string, unknown>[]> {
  const buf = await readFile(path.join(dir, 'changes-24h.pmtiles'));
  const p = new PMTiles({
    getKey: () => 'test',
    getBytes: async (offset: number, length: number) => ({ data: Uint8Array.from(buf.subarray(offset, offset + length)).buffer }),
  } as never);
  const md = (await p.getMetadata()) as any;
  assert.equal(md.vector_layers[0].id, 'changes');
  assert.equal(md.vector_layers[0].fields.utility_ids, 'String');
  const z = 8, n = 2 ** z, lng = -119.3, lat = 37.2;
  const x = Math.floor(((lng + 180) / 360) * n);
  const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  const t = await p.getZxy(z, x, y);
  assert.ok(t);
  const layer = new VectorTile(new PbfReader(new Uint8Array(t.data))).layers['changes'];
  return Array.from({ length: layer.length }, (_, i) => layer.feature(i).properties);
}

async function main() {
  const dirs: string[] = [];
  const temp = async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'change-utilities-'));
    dirs.push(d);
    return d;
  };
  try {
    const dir = await temp();
    const A = 'US:US-CA:alpha';
    const B = 'US:US-CA:beta';
    const at = (h: number) => new Date(base + h * HOUR);
    const u = (a: number, b: number, status: 'ok' | 'error' = 'ok'): U[] => [
      { id: 'us-ca-a', name: 'Utility A', customers: a, status },
      { id: 'us-ca-b', name: 'Utility B', customers: b },
      { id: 'us-ca-zero', name: 'Zero Utility', customers: 0 },
      { id: 'us-or-central', name: 'Central Electric', region: 'US-OR', customers: 0 },
      { id: 'us-pa-central', name: 'Central Electric', region: 'US-PA', customers: 70 },
    ];

    await mkdir(path.join(dir, '.state'), { recursive: true });
    const legacy = event('county', 'US:US-PA:legacy', 60, at(-0.5));
    const unknown = event('county', 'US:US-CA:unknown', -30, at(-0.5));
    await writeFile(path.join(dir, '.state', 'change-log.json'), JSON.stringify([legacy, unknown]));

    let ev: ChangeEventLike[] = [];
    const load = async () => { ev = await json(dir, 'changes-24h.json'); };
    const find = (id: string, delta: number) => {
      const e = ev.find((x) => x.id === id && x.delta === delta);
      assert.ok(e, 'event ' + id + ' ' + delta);
      return e;
    };
    const row = (rows: UtilityChangeRollup[], id: string) => rows.find((x) => x.utility_id === id);

    const f1 = feed(u(100, 50), [
      { id: A, names: ['Utility A', 'Utility B'], customers: 150 },
      { id: B, names: ['Utility B'], customers: 50 },
      { id: 'US:US-PA:legacy', names: ['Central Electric'], customers: 70 },
    ]);
    await writeChangeFeeds(dir, [event('county', A, 150, at(0)), event('region', 'US-CA', 150, at(0))], at(0), f1);
    await load();
    assert.deepEqual(find(A, 150).utility_ids, ['us-ca-a', 'us-ca-b']);
    assert.deepEqual(find('US-CA', 150).utility_ids, ['us-ca-a', 'us-ca-b']);
    assert.deepEqual(find('US:US-PA:legacy', 60).utility_ids, ['us-pa-central'], 'duplicate names disambiguated by region');
    assert.deepEqual(find('US:US-CA:unknown', -30).utility_ids, [], 'do not guess between several utilities');
    assert.deepEqual((await json(dir, 'changes-24h-rollup.json')).by_utility, [], 'first cycle is a baseline');

    // A leaves area A while B remains: the restoration still names A.
    const f2 = feed(u(0, 50), [{ id: A, names: ['Utility B'], customers: 50 }, { id: B, names: ['Utility B'], customers: 50 }]);
    await writeChangeFeeds(dir, [event('county', A, -100, at(0.5))], at(0.5), f2);
    await load();
    assert.deepEqual(find(A, -100).utility_ids, ['us-ca-b', 'us-ca-a']);

    // Area B disappears completely; later cycles retain its cached ids.
    const bGone = u(0, 0);
    bGone[4].customers = 70;
    await writeChangeFeeds(dir, [event('county', B, -50, at(1)), event('region', 'US-CA', -50, at(1))], at(1), feed(bGone, []));
    await writeChangeFeeds(dir, [event('county', A, 200, at(1.5)), event('county', B, -26, at(1.5))], at(1.5),
      feed(u(200, 0), [{ id: A, names: ['Utility A'], customers: 200 }]));
    await load();
    assert.deepEqual(find(B, -50).utility_ids, ['us-ca-b'], 'restored-to-zero area keeps ids');
    assert.deepEqual(find(B, -26).utility_ids, ['us-ca-b'], 'cached area ids survive later cycles');
    assert.deepEqual(find('US-CA', -50).utility_ids, ['us-ca-b']);
    assert.deepEqual(find(A, 150).utility_ids, ['us-ca-a', 'us-ca-b'], 'event-time ids are immutable');
    const { utility_ids: _ids, ...original } = find(A, 150);
    assert.deepEqual(original, event('county', A, 150, at(0)), 'existing fields unchanged');

    let r = await json(dir, 'changes-24h-rollup.json');
    assert.deepEqual(row(r.by_utility, 'us-ca-a'), { utility_id: 'us-ca-a', utility_name: 'Utility A', newly_out: 200, restored: 100, net: 100 });
    assert.deepEqual(row(r.by_utility, 'us-ca-b'), { utility_id: 'us-ca-b', utility_name: 'Utility B', newly_out: 0, restored: 50, net: -50 });
    assert.equal(r.by_utility_method, 'utility_snapshot_deltas');
    assert.ok(Array.isArray(r.by_region) && Array.isArray(r.by_county));

    // Failed fetches and newly onboarded utilities do not create synthetic changes.
    await writeChangeFeeds(dir, [], at(2), feed([...u(0, 0, 'error'), { id: 'us-ca-new', name: 'New', customers: 900 }], []));
    r = await json(dir, 'changes-24h-rollup.json');
    assert.deepEqual(row(r.by_utility, 'us-ca-a'), { utility_id: 'us-ca-a', utility_name: 'Utility A', newly_out: 200, restored: 100, net: 100 });
    assert.equal(row(r.by_utility, 'us-ca-new'), undefined);

    await writeChangeFeeds(dir, [], at(2.5), feed([...u(180, 0), { id: 'us-odin-1', name: 'Odin One', customers: 40, parent: 'us-odin' }], []));
    await writeChangeFeeds(dir, [], at(2.6), feed(u(180, 0), []));
    r = await json(dir, 'changes-24h-rollup.json');
    assert.deepEqual(row(r.by_utility, 'us-ca-a'), { utility_id: 'us-ca-a', utility_name: 'Utility A', newly_out: 200, restored: 120, net: 80 });
    assert.deepEqual(row(r.by_utility, 'us-odin-1'), { utility_id: 'us-odin-1', utility_name: 'Odin One', newly_out: 40, restored: 40, net: 0 });

    // Rolling windows expire independently.
    const later = feed(u(180, 0), []);
    await writeChangeFeeds(dir, [], at(27), later);
    assert.equal((await json(dir, 'changes-24h-rollup.json')).by_utility.length, 0);
    assert.equal(row((await json(dir, 'changes-7d-rollup.json')).by_utility, 'us-ca-a')?.net, 80);
    await writeChangeFeeds(dir, [], at(24 * 8), later);
    assert.equal((await json(dir, 'changes-7d-rollup.json')).by_utility.length, 0);

    // End-to-end through history: JSON and PMTiles agree.
    const d2 = await temp();
    await processHistoryAndChanges(feed(
      [{ id: 'us-ca-b', name: 'Utility B', customers: 80 }, { id: 'us-ca-c', name: 'Utility C', customers: 40 }],
      [{ id: A, names: ['Utility B'], customers: 80 }, { id: B, names: ['Alias'], customers: 40, ids: ['us-ca-c'] }],
    ), d2);
    const grown = feed(
      [{ id: 'us-ca-b', name: 'Utility B', customers: 0 }, { id: 'us-ca-c', name: 'Utility C', customers: 300 }],
      [
        { id: A, names: ['Utility B'], customers: 0 },
        { id: B, names: ['Alias'], customers: 300, ids: ['us-ca-c'] },
      ],
    );
    await processHistoryAndChanges(grown, d2);
    const e2e: ChangeEventLike[] = await json(d2, 'changes-24h.json');
    assert.equal(e2e.length, 3, JSON.stringify(e2e));
    for (const e of e2e) assert.ok(Array.isArray(e.utility_ids) && e.utility_ids.length > 0, JSON.stringify(e));
    assert.deepEqual(e2e.find((e) => e.id === B)?.utility_ids, ['us-ca-c']);
    assert.ok(await writeChangesGeoJson(grown, d2));
    const props = await tileProps(d2);
    assert.equal(props.length, 3);
    for (const p of props) {
      const match = e2e.find((e) => e.id === p.id && e.ts === p.ts && e.delta === p.delta);
      assert.ok(match);
      assert.equal(p.utility_ids, match.utility_ids!.join(','));
    }
    assert.equal(props.find((p) => p.id === B)?.utilities, 'Alias', 'existing utility names remain');

    // Bootstrap once from existing shard history on first deployment.
    const d3 = await temp();
    await mkdir(path.join(d3, '.state'), { recursive: true });
    await writeFile(path.join(d3, '.state', 'shards-utility-history.json'), JSON.stringify({
      version: 1,
      samples: [],
      prev: { 'us-ca-a': 30 },
      prev_ts: at(1).toISOString(),
      events: [{ ts: at(1).toISOString(), utility_id: 'us-ca-a', before: 10, after: 30 }],
    }));
    await writeChangeFeeds(d3, [], at(2), feed([{ id: 'us-ca-a', name: 'Utility A', customers: 20 }], []));
    await writeChangeFeeds(d3, [], at(2.1), feed([{ id: 'us-ca-a', name: 'Utility A', customers: 20 }], []));
    assert.deepEqual((await json(d3, 'changes-24h-rollup.json')).by_utility, [
      { utility_id: 'us-ca-a', utility_name: 'Utility A', newly_out: 20, restored: 10, net: 10 },
    ]);

    // Pipeline captures exact ids even when outage display names differ from adapter names.
    const outage: NormalizedOutage = {
      id: 'test-direct:1',
      source_outage_id: '1',
      utility_id: 'test-direct',
      utility_name: 'Display Alias',
      source_platform: 'test',
      country: 'US',
      region: 'US-CA',
      municipality: 'Springfield',
      area: null,
      outage_type: 'unplanned',
      customers_affected: 50,
      customers_affected_masked: false,
      cause_category: 'unknown',
      cause_raw: null,
      crew_status: 'unassigned',
      crew_status_raw: null,
      start_time: null,
      etr: null,
      source_updated_at: null,
      ingested_at: new Date().toISOString(),
      location: null,
      polygon: null,
    };
    const adapters: OutageAdapter[] = [
      {
        meta: { utility_id: 'test-direct', utility_name: 'Adapter Name', country: 'US', region: 'US-CA', source_platform: 'test' },
        fetch: async () => ({ source_updated_at: null, customers_served: null, customers_affected_reported: null, outages_reported: null, outages: [outage] }),
      },
      {
        meta: { utility_id: 'us-md-pepco', utility_name: 'Pepco', country: 'US', region: 'US-MD', source_platform: 'test' },
        fetch: async () => ({
          source_updated_at: null, customers_served: null, customers_affected_reported: null, outages_reported: null, outages: [],
          county_areas: [
            { country: 'US', region: 'US-DC', name: 'District of Columbia', area_type: 'county', outages_count: 1, customers_affected: 5, customers_served: null, location: null },
            { country: 'US', region: 'US-MD', name: 'Montgomery', area_type: 'county', outages_count: 1, customers_affected: 7, customers_served: null, location: null },
          ],
        }),
      },
    ];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('network disabled in self-test'); };
    try {
      const built = await runOutageEtl({ adapters });
      const d4 = await temp();
      await writeChangeFeeds(d4, built.by_county.map((c) => event('county', c.id, 50, new Date())), new Date(), built);
      const got: ChangeEventLike[] = await json(d4, 'changes-24h.json');
      assert.deepEqual(got.find((e) => e.id === 'US:US-CA:springfield')?.utility_ids, ['test-direct']);
      assert.deepEqual(got.find((e) => e.id === 'US:US-DC:district of columbia')?.utility_ids, ['us-dc-pepco']);
      assert.deepEqual(got.find((e) => e.id === 'US:US-MD:montgomery')?.utility_ids, ['us-md-pepco']);
      assert.equal(got.length, 3, JSON.stringify(got));
      assert.ok(built.by_county.every((c) => getCountyUtilityIds(c)));
      assert.ok(!JSON.stringify(built.by_county).includes('_utilIdSet'));
    } finally {
      globalThis.fetch = originalFetch;
    }

    console.log('change utilities self-test OK');
  } finally {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  }
}

main().catch((err) => {
  console.error('change utilities self-test FAILED:', err);
  process.exit(1);
});
