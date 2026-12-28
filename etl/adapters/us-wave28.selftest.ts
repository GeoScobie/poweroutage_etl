import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import {
  VTOUTAGES_MUNICIPAL_UTILITIES,
  VTOUTAGES_UTILITY_URL,
  VtOutagesUtilityAdapter,
  parseVtOutagesUtility,
  resetVtOutagesCache,
  type VtUtilityRow,
} from './vtoutages.ts';

const expected = [
  { id: 'us-vt-burlington', code: 'bed', eia: '2548', customers: 20686 },
  { id: 'us-vt-lyndonville', code: 'lyndonville', eia: '11359', customers: 6113 },
  { id: 'us-vt-hardwick', code: 'hardwick', eia: '8104', customers: 4468 },
  { id: 'us-vt-villagemorrisville', code: 'morrisville', eia: '12989', customers: 4048 },
  { id: 'us-vt-swantonvillage', code: 'swanton', eia: '18371', customers: 3672 },
  { id: 'us-vt-bartonvillage', code: 'barton', eia: '1299', customers: 2398 },
  { id: 'us-vt-villagenorthfield', code: 'northfield', eia: '13789', customers: 2212 },
  { id: 'us-vt-enosburgfalls', code: 'enosburg', eia: '5915', customers: 1839 },
  { id: 'us-vt-villagejacksonville', code: 'jacksonville', eia: '9610', customers: 1003 },
  { id: 'us-vt-villagejohnson', code: 'johnson', eia: '9806', customers: 1000 },
  { id: 'us-vt-villageorleans', code: 'orleans', eia: '14261', customers: 700 },
  { id: 'us-vt-villagehydepark', code: 'hydepark', eia: '9144', customers: 21 },
];

const all = getAllAdapters();
assert.equal(VTOUTAGES_MUNICIPAL_UTILITIES.length, 12);
assert.equal(expected.reduce((n, e) => n + e.customers, 0), 48160);
const vtCoverage = getRegionCoverage({ regions: ['US-VT'] })[0];
for (const e of expected) {
  const matches = all.filter((a) => a.meta.utility_id === e.id);
  assert.equal(matches.length, 1, e.id);
  assert.equal(matches[0].meta.region, 'US-VT');
  assert.equal(matches[0].meta.source_platform, 'vtoutages');
  assert.equal(VTOUTAGES_MUNICIPAL_UTILITIES.find((c) => c.utility_id === e.id)!.code, e.code);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[e.id], e.customers);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === e.eia).length, 1, e.eia);
  assert.equal(getOdinDirectUtility(e.eia, 'US-VT'), e.id);
  assert.ok(vtCoverage.covered_utilities.includes(matches[0].meta.utility_name), e.id);
}
// Already-live VT utilities stay single; Ludlow stays on ODIN.
for (const id of ['us-vt-gmp', 'us-vt-vec', 'us-vt-wec', 'us-vt-stowe']) {
  assert.equal(all.filter((a) => a.meta.utility_id === id).length, 1, id);
}
assert.equal(all.filter((a) => a.meta.utility_id === 'us-vt-ludlow').length, 0);
assert.equal(getOdinCoveredEiaIds().includes('11305'), false, 'Ludlow EIA 11305 must not be suppressed');
assert.equal(getOdinDirectUtility('11305', 'US-VT'), null);
assert.equal(all.length - new Set(all.map((a) => a.meta.utility_id)).size, 0);

const now = new Date().toISOString();
const cfg = (id: string) => VTOUTAGES_MUNICIPAL_UTILITIES.find((c) => c.utility_id === id)!;

// Live GMP payload shape (2026-12-28) replayed through the parser.
const gmpRow: VtUtilityRow = {
  utilityId: 4, name: 'GMP', code: 'gmp', totalCustomers: '165', totalEvents: '12', asOfDate: now,
  counties: [
    { countyId: 2, name: 'Bennington', code: 'bennington', customerCount: '86' },
    { countyId: 4, name: 'Chittenden', code: 'chittenden', customerCount: '1' },
    { countyId: 11, name: 'Rutland', code: 'rutland', customerCount: '7' },
    { countyId: 12, name: 'Washington', code: 'washington', customerCount: '23' },
    { countyId: 13, name: 'Windham', code: 'windham', customerCount: '46' },
    { countyId: 14, name: 'Windsor', code: 'windsor', customerCount: '2' },
  ],
};
const gmpCfg = {
  utility_id: 'test-gmp', utility_name: 'GMP', code: 'gmp', eia: '7601',
  bbox: [42.72683, -73.4382, 44.918805, -71.53525] as [number, number, number, number],
};
const g = parseVtOutagesUtility([gmpRow], gmpCfg, now);
assert.equal(g.outages.length, 6);
assert.equal(g.customers_affected_reported, 165);
assert.equal(g.outages_reported, 12);
assert.equal(g.outages.reduce((n, o) => n + (o.customers_affected ?? 0), 0), 165);
assert.equal(new Set(g.outages.map((o) => o.id)).size, 6);
assert.deepEqual(g.outages.find((o) => o.source_outage_id === 'county-bennington')!.location, { lat: 43.035328, lng: -73.111496 });
assert.ok(g.outages.every((o) => o.metadata?.placement === 'county_internal_point'));
assert.equal(g.source_updated_at, now);

// Small muni: county internal point outside its HIFLD territory -> territory centroid fallback.
const bed = parseVtOutagesUtility(
  [{ code: 'bed', totalCustomers: '5', totalEvents: '1', asOfDate: now,
     counties: [{ name: 'Chittenden', code: 'chittenden', customerCount: '5' },
                { name: 'Chittenden', code: 'chittenden', customerCount: '0' }] }],
  cfg('us-vt-burlington'), now);
assert.equal(bed.outages.length, 1);
assert.equal(bed.outages[0].metadata?.placement, 'territory_centroid');
const bb = cfg('us-vt-burlington').bbox;
assert.ok(bed.outages[0].location!.lat >= bb[0] && bed.outages[0].location!.lat <= bb[2]);

// County shortfall -> remainder record at territory centroid.
const short = parseVtOutagesUtility(
  [{ code: 'lyndonville', totalCustomers: '9', totalEvents: '2', asOfDate: now,
     counties: [{ name: 'Caledonia', code: 'caledonia', customerCount: '4' }] }],
  cfg('us-vt-lyndonville'), now);
assert.deepEqual(short.outages.map((o) => [o.source_outage_id, o.customers_affected]), [['county-caledonia', 4], ['territory', 5]]);

// Outage with no county breakdown -> single territory record.
const noCounty = parseVtOutagesUtility(
  [{ code: 'hardwick', totalCustomers: '3', totalEvents: '1', asOfDate: now, counties: [] }],
  cfg('us-vt-hardwick'), now);
assert.equal(noCounty.outages.length, 1);
assert.equal(noCounty.outages[0].customers_affected, 3);

// johnson must map by code, even though VTOutages labels it "Barton Electric".
const typoRows: VtUtilityRow[] = [
  { code: 'barton', name: 'Barton', totalCustomers: '0', totalEvents: '0', asOfDate: now, counties: [] },
  { code: 'johnson', name: 'Barton Electric', totalCustomers: '7', totalEvents: '1', asOfDate: now, counties: [] },
];
const johnson = parseVtOutagesUtility(typoRows, cfg('us-vt-villagejohnson'), now);
assert.equal(johnson.customers_affected_reported, 7);
assert.ok(johnson.outages.every((o) => o.utility_id === 'us-vt-villagejohnson'));
assert.equal(parseVtOutagesUtility(typoRows, cfg('us-vt-bartonvillage'), now).customers_affected_reported, 0);

// Staleness guard (Ludlow-style 2024 asOfDate) and malformed rows throw.
assert.throws(() => parseVtOutagesUtility(
  [{ code: 'hydepark', totalCustomers: '0', totalEvents: '0', asOfDate: '2024-08-05T10:59:36.000Z', counties: [] }],
  cfg('us-vt-villagehydepark'), now), /stale/);
assert.throws(() => parseVtOutagesUtility([], cfg('us-vt-villagehydepark'), now), /no utility/);
assert.throws(() => parseVtOutagesUtility(
  [{ code: 'hydepark', totalCustomers: 'abc', asOfDate: now }], cfg('us-vt-villagehydepark'), now), /invalid totalCustomers/);

// Shared fetch: 12 registered instances -> exactly 1 HTTP request; all-clear responses.
const original = globalThis.fetch;
try {
  let calls = 0;
  const live: VtUtilityRow[] = [
    ...expected.map((e) => ({ code: e.code, name: e.code, totalCustomers: '0', totalEvents: '0', asOfDate: now, counties: [] })),
    { code: 'ludlow', totalCustomers: '0', totalEvents: '0', asOfDate: '2024-08-05T10:59:36.000Z', counties: [] },
    gmpRow,
  ];
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls++;
    assert.equal(String(input), VTOUTAGES_UTILITY_URL);
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify(live), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  resetVtOutagesCache();
  const adapters = expected.map((e) => all.find((a) => a.meta.utility_id === e.id)!);
  const results = await Promise.all(adapters.map((a) => a.fetch()));
  assert.equal(calls, 1, 'concurrent instances share one request');
  for (const r of results) {
    assert.equal(r.outages.length, 0);
    assert.equal(r.customers_affected_reported, 0);
    assert.equal(r.outages_reported, 0);
  }
  await Promise.all(adapters.map((a) => a.fetch()));
  assert.equal(calls, 1, 'cached within TTL');

  // Active outage through a registered adapter.
  resetVtOutagesCache();
  live[0] = { code: 'bed', totalCustomers: '12', totalEvents: '2', asOfDate: now,
    counties: [{ name: 'Chittenden', code: 'chittenden', customerCount: '12' }] };
  const active = await adapters[0].fetch();
  assert.equal(calls, 2);
  assert.equal(active.outages.length, 1);
  assert.equal(active.customers_affected_reported, 12);

  resetVtOutagesCache();
  globalThis.fetch = (async () => new Response('{"message":"Forbidden"}', { status: 200 })) as typeof fetch;
  await assert.rejects(new VtOutagesUtilityAdapter(cfg('us-vt-burlington')).fetch(), /did not return an array/);
} finally {
  globalThis.fetch = original;
  resetVtOutagesCache();
}
console.log('US Wave 28 VTOutages registration and adapter tests passed');
