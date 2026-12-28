import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import { parseRradOutages, rradTimestamp, RradOutageAdapter } from './rrad-outage.ts';

const expected: [string, string, number][] = [
  ['us-al-florence', '6422', 51206],
  ['us-al-cullmanec', '4618', 49202],
  ['us-al-caec', '3222', 47666],
  ['us-al-coosavalley', '4327', 19178],
  ['us-al-southaec', '17534', 18284],
  ['us-al-sylacauga', '18395', 5979],
  ['us-al-sandmountain', '16629', 33846],
  ['us-al-cherokee', '3426', 30332],
  ['us-al-cullmanpower', '4617', 9100],
  ['us-al-arab', '750', 10107],
  ['us-al-naec', '13669', 5590],
];
const all = getAllAdapters();
const covered = getOdinCoveredEiaIds();
const alabama = getRegionCoverage({ regions: ['US-AL'] })[0];
for (const [id, eia, customers] of expected) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, 'US-AL');
  assert.ok(matches[0].meta.bbox, id);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], customers);
  assert.equal(covered.filter((x) => String(x) === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, 'US-AL'), id);
  assert.ok(alabama.covered_utilities.includes(matches[0].meta.utility_name), id);
}
assert.equal(getOdinDirectUtility('3470', 'US-TX'), 'us-tx-cherokeecounty');

const cfg = {
  utility_id: 'us-al-arab',
  utility_name: 'Arab Electric Coop',
  country: 'US',
  region: 'US-AL',
  endpointUrl: 'https://example.test/items?limit=5000',
  bbox: [34.2, -86.7, 34.6, -86.3] as [number, number, number, number],
};
const feature = (id: string, geometry: unknown, props: Record<string, unknown> = {}) => ({
  type: 'Feature',
  id,
  geometry,
  properties: {
    blob_id: id,
    affected_meters: 2,
    updated_at: '2026-12-28T11:20:00-06:00',
    oldest_status_change_time: '2026-12-28T14:44:10',
    substation_list: ['Union Grove', '(unknown)'],
    feeder_list: ['BMS-234'],
    ...props,
  },
});
const collection = (features: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'FeatureCollection', features, ...extra,
});
const point = { type: 'Point', coordinates: [-86.5, 34.4] };
const square = (x: number, y: number, size: number) => [[
  [x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y],
]];

const parsed = parseRradOutages(collection([
  feature('a', point),
  feature('a', point, { affected_meters: 3, updated_at: '2026-12-28T11:21:00-06:00' }),
  feature('a', point, { affected_meters: 99 }),
  feature('zero', point, { affected_meters: 0 }),
  feature('poly', { type: 'Polygon', coordinates: square(-86.6, 34.3, 0.2) }),
  feature('multi', { type: 'MultiPolygon', coordinates: [
    square(-86.65, 34.25, 0.02),
    square(-86.55, 34.35, 0.1),
  ] }),
  feature('restored', point),
  feature('restored', point, { affected_meters: 0, updated_at: '2026-12-28T11:22:00-06:00' }),
], { stale: true, stale_reason: 'LockNotAvailable' }), cfg);
assert.deepEqual(parsed.outages.map((o) => o.source_outage_id), ['a', 'poly', 'multi']);
assert.equal(parsed.customers_affected_reported, 7);
assert.equal(parsed.source_updated_at, '2026-12-28T17:22:00.000Z');
assert.deepEqual(parsed.outages[0].location, { lat: 34.4, lng: -86.5 });
assert.equal(parsed.outages[0].start_time, '2026-12-28T14:44:10.000Z');
assert.equal(parsed.outages[0].area, 'Substation: Union Grove · Feeder: BMS-234');
assert.equal(parsed.outages[0].metadata?.source_stale, true);
assert.ok(Math.abs(parsed.outages[1].location!.lat - 34.4) < 1e-8);
assert.ok(Math.abs(parsed.outages[1].location!.lng + 86.5) < 1e-8);
assert.ok(Math.abs(parsed.outages[2].location!.lat - 34.4) < 1e-8);
assert.ok(parsed.outages[2].metadata?.multipolygon);

// A centroid inside a hole falls back to a point within the polygon.
const hole = parseRradOutages(collection([
  feature('hole', { type: 'Polygon', coordinates: [
    ...square(-86.6, 34.3, 0.2),
    ...square(-86.55, 34.35, 0.1),
  ] }),
]), cfg).outages[0].location!;
assert.ok(hole.lng <= -86.55 || hole.lng >= -86.45 || hole.lat <= 34.35 || hole.lat >= 34.45);

const warnings: unknown[] = [];
const originalWarn = console.warn;
console.warn = (...args: unknown[]) => { warnings.push(args); };
try {
  const invalid = parseRradOutages(collection([
    feature('swapped', { type: 'Point', coordinates: [34.4, -86.5] }),
    feature('null', null),
    feature('nan', { type: 'Point', coordinates: [NaN, 34.4] }),
    feature('string', { type: 'Point', coordinates: ['-86.5', '34.4'] }),
    feature('outside', { type: 'Point', coordinates: [-100, 30] }),
  ]), cfg);
  assert.ok(invalid.outages.every((o) => o.location === null && o.polygon === null));
  assert.equal(warnings.length, 5);
} finally {
  console.warn = originalWarn;
}
assert.equal(parseRradOutages(collection([]), cfg).outages.length, 0);
assert.throws(() => parseRradOutages({ error: 'unavailable' }, cfg));
assert.throws(() => parseRradOutages(collection([feature('bad', point, { affected_meters: null })]), cfg));
assert.throws(() => parseRradOutages(collection([], { crs: { properties: { name: 'EPSG:3857' } } }), cfg));
assert.equal(rradTimestamp('2026-02-30T10:00:00Z'), null);

const originalFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = (async (input: any) => {
  calls++;
  const u = new URL(String(input));
  const body = u.searchParams.has('offset')
    ? collection([feature('b', point)])
    : collection([feature('a', point)], { links: [{ rel: 'next', href: '?limit=5000&offset=1' }] });
  return new Response(JSON.stringify(body), { status: 200 });
}) as typeof fetch;
try {
  const paged = await new RradOutageAdapter(cfg).fetch();
  assert.equal(calls, 2);
  assert.deepEqual(paged.outages.map((o) => o.id), ['us-al-arab:a', 'us-al-arab:b']);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Alabama registration and RRAD self-tests passed');
