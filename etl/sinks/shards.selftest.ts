/**
 * Self-test for v2 scope shards (etl/sinks/shards.ts) and their Bunny upload (shardsPublish.ts).
 * Run: npm run test:shards
 * Uses synthetic data and a local mock Bunny on 127.0.0.1; never contacts the real Bunny.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ConsolidatedFeed, NormalizedOutage, UtilityBreakdownRow } from '../types.ts';
import { writeShards, SHARD_MAX_BYTES, trimToLimit, type ScopeShard } from './shards.ts';
import { publishShardsToBunny } from './shardsPublish.ts';

let passed = 0;
function pass(msg: string) {
  passed++;
  console.log('ok - ' + msg);
}

const NOW = '2026-12-29T19:30:00.000Z';
const nowMs = Date.parse(NOW);

function outage(uid: string, region: string, country: string, type: 'planned' | 'unplanned', cust: number, i: number): NormalizedOutage {
  return {
    id: uid + ':' + i,
    source_outage_id: String(i),
    utility_id: uid,
    utility_name: uid,
    source_platform: 'test',
    country,
    region,
    municipality: 'Town ' + i,
    area: null,
    outage_type: type,
    customers_affected: cust,
    customers_affected_masked: false,
    cause_category: 'weather',
    cause_raw: 'Wind',
    crew_status: 'unknown',
    crew_status_raw: null,
    start_time: NOW,
    etr: i % 2 ? '2026-12-30T00:00:00.000Z' : null,
    source_updated_at: NOW,
    ingested_at: NOW,
    location: null,
    polygon: null,
  };
}

function row(uid: string, country: string, region: string, out: number, n: number, parent: string | null = null): UtilityBreakdownRow {
  return {
    utility_id: uid,
    utility_name: 'Utility ' + uid,
    parent_utility_id: parent,
    country,
    region,
    region_name: region,
    source_platform: 'test',
    status: 'ok',
    duration_ms: 1,
    source_updated_at: NOW,
    outages_count: n,
    customers_out: out,
    customers_tracked: 10000,
    customers_tracked_source: 'registry_baseline',
    percent_out: Math.round((out / 10000) * 1000000) / 10000,
  };
}

function makeFeed(): ConsolidatedFeed {
  const rows = [
    row('us-va-dominion', 'US', 'US-VA', 500, 3),
    row('us-odin-4624', 'US', 'US-TN', 55, 1, 'us-odin'),
    row('ca-qc-hydroquebec', 'CA', 'CA-QC', 100, 2),
  ];
  rows[0].upcoming_planned_outages = 4;
  rows[0].upcoming_planned_customers = 40;
  const outages = [
    outage('us-va-dominion', 'US-VA', 'US', 'unplanned', 300, 1),
    outage('us-va-dominion', 'US-VA', 'US', 'planned', 100, 2),
    outage('us-va-dominion', 'US-VA', 'US', 'unplanned', 100, 3),
    outage('us-odin-4624', 'US-TN', 'US', 'unplanned', 55, 1),
    outage('ca-qc-hydroquebec', 'CA-QC', 'CA', 'planned', 50, 1),
    outage('ca-qc-hydroquebec', 'CA-QC', 'CA', 'unplanned', 50, 2),
  ];
  const region = (country: string, r: string, cust: number, n: number) => ({
    country,
    region: r,
    region_name: r + ' name',
    utilities_total: 1,
    utilities_succeeded: 1,
    outages_count: n,
    customers_affected: cust,
    customers_served: 10000,
    percent_out: cust / 100,
    counties_count: 1,
    location: { lat: 10, lng: 20 },
  });
  return {
    schema_version: '1.0.0',
    run_id: 't',
    generated_at: NOW,
    duration_ms: 1,
    filters: {},
    totals: {
      utilities_queried: 3,
      utilities_succeeded: 3,
      utilities_failed: 0,
      outages_extracted: 6,
      customers_affected_extracted: 655,
      customers_affected_reported: 655,
      customers_tracked: 30000,
      percent_out: 2.1833,
    },
    coverage: [],
    by_region: [region('US', 'US-VA', 500, 3), region('US', 'US-TN', 55, 1), region('CA', 'CA-QC', 100, 2)],
    by_county: [
      {
        id: 'US:US-VA:fairfax',
        country: 'US',
        region: 'US-VA',
        name: 'Fairfax',
        area_type: 'county',
        outages_count: 3,
        customers_affected: 500,
        customers_served: 10000,
        percent_out: 5,
        utilities: ['Utility us-va-dominion'],
        location: { lat: 38.8, lng: -77.3 },
      },
    ],
    by_utility: rows,
    utilities: [],
    outages,
  };
}

async function seedHistory(dir: string) {
  await mkdir(path.join(dir, 'history'), { recursive: true });
  await mkdir(path.join(dir, '.state'), { recursive: true });
  const hourly = [];
  for (let h = 0; h <= 24 * 8; h++) {
    const t = new Date(nowMs - h * 3600_000);
    t.setUTCMinutes(0, 0, 0);
    hourly.push({
      hour: t.toISOString(),
      totals: { customers_affected_reported: 600 + h, outages_extracted: 6 },
      by_country: { US: { customers_affected: 500 + h, outages_count: 4 }, CA: { customers_affected: 100, outages_count: 2 } },
      by_region: [
        { country: 'US', region: 'US-VA', region_name: 'Virginia', customers_affected: 450 + h, outages_count: 3 },
        { country: 'US', region: 'US-TN', region_name: 'Tennessee', customers_affected: 50, outages_count: 1 },
        { country: 'CA', region: 'CA-QC', region_name: 'Quebec', customers_affected: 100, outages_count: 2 },
      ],
    });
  }
  await writeFile(path.join(dir, 'history', 'hourly-latest.json'), JSON.stringify(hourly));
  const events = [];
  for (let i = 0; i < 700; i++) {
    events.push({
      ts: new Date(nowMs - i * 60_000).toISOString(),
      type: i % 3 === 0 ? 'restored' : 'new',
      level: 'county',
      id: i % 5 === 0 ? 'US:US-VA:gone-area' : 'US:US-VA:fairfax',
      name: 'Fairfax',
      region: 'US-VA',
      country: i % 7 === 0 ? 'CA' : 'US',
      delta: i % 3 === 0 ? -30 : 40,
      message: (i % 3 === 0 ? '30 customers restored' : '40 new customers out') + ' in Fairfax, US-VA',
    });
  }
  events.push({
    ts: new Date(nowMs - 1000).toISOString(),
    type: 'new',
    level: 'region',
    id: 'US-VA',
    name: 'Virginia',
    country: 'US',
    delta: 120,
    message: '120 new customers out in Virginia, US',
  });
  await writeFile(path.join(dir, '.state', 'change-log.json'), JSON.stringify(events));
}

async function listAll(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listAll(abs, base)));
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out.sort();
}

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), 'shards-'));
  try {
    await seedHistory(dir);
    const feed = makeFeed();
    const res = await writeShards(feed, dir);
    assert.ok(res);
    const files = await listAll(path.join(dir, 'v2'));
    assert.deepEqual(
      files.filter((f) => !f.startsWith('utilities/')),
      [
        'changes-24h-stamped/ca.json',
        'changes-24h-stamped/global.json',
        'changes-24h-stamped/us.json',
        'countries/ca.json',
        'countries/us.json',
        'global/feed-24h-7d.json',
        'regions/ca-qc.json',
        'regions/us-tn.json',
        'regions/us-va.json',
      ]
    );
    assert.deepEqual(files.filter((f) => f.startsWith('utilities/')), [
      'utilities/ca-qc-hydroquebec.json',
      'utilities/us-odin-4624.json',
      'utilities/us-va-dominion.json',
    ]);
    pass('paths: global/feed-24h-7d, countries/{cc}, regions/{region}, utilities/{utility_id} incl. ODIN sub-utility row, stamped');
    assert.ok(files.every((f) => f === f.toLowerCase()));
    pass('all shard paths are lowercase');

    const required = ['schema_version', 'scope', 'id', 'generated_at', 'current', 'summary_24h', 'summary_7d', 'series_24h', 'series_7d', 'recent_events', 'top_movers_24h'];
    const curKeys = ['customers_out', 'customers_tracked', 'pct_out', 'outage_count', 'planned_outages', 'unplanned_outages', 'reporting_utilities', 'total_utilities'];
    const s24 = ['peak_customers_out', 'peak_at', 'min_customers_out', 'delta_vs_24h_ago', 'pct_change_24h', 'restorations_count', 'new_events_count'];
    const s7 = ['peak_customers_out', 'peak_at', 'avg_customers_out', 'delta_vs_7d_ago', 'pct_change_7d'];
    for (const f of files.filter((f) => !f.startsWith('changes-24h-stamped/'))) {
      const raw = await readFile(path.join(dir, 'v2', f), 'utf8');
      assert.ok(Buffer.byteLength(raw) < SHARD_MAX_BYTES, f + ' under 30 KB');
      const s = JSON.parse(raw) as ScopeShard;
      for (const k of required) assert.ok(k in s, f + ' has ' + k);
      assert.equal(s.schema_version, 1);
      for (const k of curKeys) assert.ok(k in s.current, f + ' current.' + k);
      for (const k of s24) assert.ok(k in s.summary_24h, f + ' summary_24h.' + k);
      for (const k of s7) assert.ok(k in s.summary_7d, f + ' summary_7d.' + k);
      for (const p of s.series_24h) assert.deepEqual(Object.keys(p), ['ts', 'customers_out', 'outage_count']);
      for (const p of s.series_7d) assert.deepEqual(Object.keys(p), ['date', 'peak_customers_out', 'avg_customers_out']);
      assert.ok(s.series_7d.length <= 7, f + ' series_7d <= 7 days');
      const cap = s.scope === 'global' ? 50 : 25;
      assert.ok(s.recent_events.length <= cap, f + ' recent_events cap');
      assert.ok(s.top_movers_24h.length <= 10, f + ' top_movers cap');
      for (const e of s.recent_events) {
        for (const k of ['ts', 'type', 'label', 'utility_id', 'utility_name', 'customers_out', 'delta', 'cause']) assert.ok(k in e, f + ' event.' + k);
        assert.ok(['new', 'surge', 'drop', 'restored'].includes(e.type));
        if ('etr' in e) assert.ok(e.etr);
      }
      for (const m of s.top_movers_24h) assert.deepEqual(Object.keys(m).sort(), ['customers_out', 'delta_24h', 'id', 'name']);
    }
    pass('schema fields present, series_7d <= 7 dates, caps 25/50 recent events and 10 movers, every scope shard < 30 KB');

    const g = JSON.parse(await readFile(path.join(dir, 'v2/global/feed-24h-7d.json'), 'utf8')) as ScopeShard;
    assert.equal(g.scope, 'global');
    assert.equal(g.current.customers_out, 655);
    assert.equal(g.current.planned_outages, 2);
    assert.equal(g.current.unplanned_outages, 4);
    assert.equal(g.current.upcoming_planned_outages, 4);
    assert.ok(g.summary_24h.delta_vs_24h_ago !== null);
    assert.ok(g.series_24h.length >= 24);
    pass('global shard totals, planned split, upcoming planned, 24h delta and series from hourly history');

    const us = JSON.parse(await readFile(path.join(dir, 'v2/countries/us.json'), 'utf8')) as ScopeShard;
    assert.equal(us.current.customers_out, 555);
    assert.equal(us.current.total_utilities, 2);
    assert.equal(us.id, 'us');
    const dom = JSON.parse(await readFile(path.join(dir, 'v2/utilities/us-va-dominion.json'), 'utf8')) as ScopeShard;
    assert.equal(dom.current.customers_out, 500);
    assert.equal(dom.current.planned_outages, 1);
    assert.equal(dom.current.upcoming_planned_customers, 40);
    assert.equal(dom.recent_events.length, 3);
    assert.ok(dom.recent_events.some((e) => e.etr) && dom.recent_events.some((e) => !('etr' in e)));
    pass('country and utility shards: totals, upcoming fields, etr omitted when unknown');

    const stUs = JSON.parse(await readFile(path.join(dir, 'v2/changes-24h-stamped/us.json'), 'utf8'));
    assert.equal(stUs.events.length, 500);
    assert.equal(stUs.cap, 500);
    for (let i = 1; i < stUs.events.length; i++) assert.ok(Date.parse(stUs.events[i - 1].ts) >= Date.parse(stUs.events[i].ts));
    const gone = stUs.events.find((e: { id: string }) => e.id === 'US:US-VA:gone-area');
    assert.equal(gone.location_level, 'region');
    assert.equal(gone.lat, 10);
    const stG = JSON.parse(await readFile(path.join(dir, 'v2/changes-24h-stamped/global.json'), 'utf8'));
    assert.equal(stG.events.length, 200);
    pass('stamped: 500 newest per country, 200 newest global, lat/lng with region fallback');

    // Size enforcement
    const big = JSON.parse(await readFile(path.join(dir, 'v2/global/feed-24h-7d.json'), 'utf8')) as ScopeShard;
    big.recent_events = Array.from({ length: 50 }, (_, i) => ({ ...big.recent_events[0], label: 'x'.repeat(1000) + i }));
    const trimmed = trimToLimit(big);
    assert.ok(Buffer.byteLength(trimmed) < SHARD_MAX_BYTES);
    pass('trimToLimit enforces < 30 KB');

    // Filtered runs skip
    const skipped = await writeShards({ ...feed, filters: { countries: ['US'] } }, dir);
    assert.equal(skipped, null);
    pass('filtered runs skip shard generation');

    // Upload with mock Bunny
    const puts: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const server = http.createServer((req, rs) => {
      req.on('data', () => undefined);
      req.on('end', () => {
        if (req.method === 'PUT') {
          puts.push(req.url ?? '');
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          setTimeout(() => {
            inFlight--;
            rs.writeHead(201).end();
          }, 5);
          return;
        }
        rs.writeHead(405).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    process.env.BUNNY_STORAGE_ZONE = 'z';
    process.env.BUNNY_STORAGE_API_KEY = 'k';
    const ov = { storageBaseUrl: 'http://127.0.0.1:' + port, retryDelaysMs: [1, 1], concurrency: 4 };
    const up1 = await publishShardsToBunny(dir, ov);
    assert.ok(up1);
    assert.equal(up1.uploaded, files.length);
    assert.ok(puts.every((p) => p.startsWith('/z/poweroutage/v2/')));
    assert.ok(maxInFlight <= 4 && maxInFlight > 1);
    pass('first upload sends every shard under poweroutage/v2/ with bounded concurrency');

    // Same data, later generated_at: nothing uploaded
    const later = { ...feed, generated_at: new Date(nowMs + 5 * 60_000).toISOString() };
    await writeShards(later, dir);
    puts.length = 0;
    const up2 = await publishShardsToBunny(dir, ov);
    assert.equal(up2?.uploaded, 0);
    assert.equal(up2?.skipped, files.length);
    pass('unchanged shards (only generated_at differs) are skipped');

    // One utility changes
    const changed = makeFeed();
    changed.generated_at = new Date(nowMs + 10 * 60_000).toISOString();
    changed.by_utility[0].customers_out = 900;
    await writeShards(changed, dir);
    puts.length = 0;
    const up3 = await publishShardsToBunny(dir, ov);
    assert.ok(puts.includes('/z/poweroutage/v2/utilities/us-va-dominion.json'));
    assert.ok((up3?.uploaded ?? 0) < files.length);
    const uhist = JSON.parse(await readFile(path.join(dir, '.state', 'shards-utility-history.json'), 'utf8'));
    assert.ok(uhist.events.some((e: { utility_id: string; after: number }) => e.utility_id === 'us-va-dominion' && e.after === 900));
    const dom2 = JSON.parse(await readFile(path.join(dir, 'v2/utilities/us-va-dominion.json'), 'utf8')) as ScopeShard;
    assert.equal(dom2.recent_events[0].type, 'surge');
    assert.equal(dom2.recent_events[0].delta, 400);
    pass('only changed shards re-upload; utility cycle changes become surge/drop/new/restored events');

    // Removed utility shard is pruned locally
    const fewer = makeFeed();
    fewer.by_utility = fewer.by_utility.filter((r) => r.utility_id !== 'ca-qc-hydroquebec');
    await writeShards(fewer, dir);
    const after = await listAll(path.join(dir, 'v2'));
    assert.ok(!after.includes('utilities/ca-qc-hydroquebec.json'));
    pass('local shards for rows no longer present are pruned');

    delete process.env.BUNNY_STORAGE_ZONE;
    delete process.env.BUNNY_STORAGE_API_KEY;
    const none = await publishShardsToBunny(dir);
    assert.equal(none, null);
    pass('upload skipped when Bunny is not configured');
    await new Promise<void>((r) => server.close(() => r()));

    console.log('\n' + passed + ' checks passed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
