/**
 * Synthetic fixture based on the fields consumed by Easton Utilities' public
 * outage map. Live and historical endpoints returned no records on 2026-12-28.
 * Run: npx tsx etl/adapters/us-md-eastonutilities.selftest.ts
 */
import assert from 'node:assert/strict';
import {
  EASTON_BBOX,
  EASTON_NEIGHBORHOODS_URL,
  EASTON_OUTAGES_URL,
  EastonUtilitiesAdapter,
  parseEastonOutages,
} from './us-md-eastonutilities.ts';

const square = (w: number, s: number, e: number, n: number) => [
  [[w, s], [e, s], [e, n], [w, n], [w, s]],
];
const neighborhoods = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { Neighborhood: 'Easton' },
      geometry: { type: 'Polygon', coordinates: square(-76.12, 38.72, -76.02, 38.82) },
    },
    {
      type: 'Feature',
      properties: { Neighborhood: 'East End' },
      geometry: { type: 'Polygon', coordinates: square(-76.08, 38.76, -76.06, 38.78) },
    },
    {
      type: 'Feature',
      properties: { Neighborhood: 'Wye Mills' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          square(-76.11, 38.89, -76.09, 38.91),
          square(-76.09, 38.92, -76.07, 38.94),
        ],
      },
    },
  ],
};

const now = '2026-12-28T16:45:00.000Z';
const first = { id: 1, latitude: 38.77, longitude: -76.07, dateReceived: '2026-12-28T16:30:00Z', serviceName: 'Electric' };
const fixture = [
  first,
  { ...first },
  { id: 2, latitude: 38.771, longitude: -76.071, dateReceived: '2026-12-28 11:15:00', serviceName: 'Electric' },
  { id: 3, latitude: 38.93, longitude: -76.08, dateReceived: '2026-07-01T11:00:00', serviceName: 'Electric' },
  { id: 4, latitude: 38.77, longitude: -76.07, dateReceived: '2026-12-28T16:30:00Z', serviceName: 'Water' },
  { id: 5, latitude: 38.77, longitude: -76.07, dateReceived: '2026-12-28T16:30:00Z', serviceName: 'Natural Gas' },
  { id: 6, latitude: 38.77, longitude: -76.07, dateReceived: '2026-12-28T16:30:00Z', serviceName: 'Internet' },
  { id: 7, latitude: 38.77, longitude: -76.07, dateReceived: '2026-12-28T16:30:00Z', serviceName: 'Wastewater' },
];

const parsed = parseEastonOutages(fixture, neighborhoods, now);
assert.equal(parsed.outages.length, 2);
assert.equal(parsed.customers_affected_reported, 3);
const eastEnd = parsed.outages.find((o) => o.area === 'East End');
assert.ok(eastEnd);
assert.equal(eastEnd.customers_affected, 2);
assert.equal(eastEnd.start_time, '2026-12-28T16:15:00.000Z');
const wye = parsed.outages.find((o) => o.area === 'Wye Mills');
assert.ok(wye);
assert.equal(wye.customers_affected, 1);
assert.equal(wye.start_time, '2026-07-01T15:00:00.000Z');
assert.equal(new Set(parsed.outages.map((o) => o.id)).size, parsed.outages.length);
for (const o of parsed.outages) {
  assert.ok(o.location);
  const [s, w, n, e] = EASTON_BBOX;
  assert.ok(o.location.lat >= s && o.location.lat <= n && o.location.lng >= w && o.location.lng <= e);
  assert.equal(o.region, 'US-MD');
}

assert.equal(parseEastonOutages([], null, now).outages.length, 0);
assert.equal(parseEastonOutages(fixture.slice(4), neighborhoods, now).outages.length, 0);
const fallback = parseEastonOutages(fixture, null, now);
assert.equal(fallback.customers_affected_reported, 3);
assert.ok(fallback.outages.every((o) => o.area === null));
assert.throws(() => parseEastonOutages({ error: 'bad' }, null, now));
assert.throws(() => parseEastonOutages([{ ...first, latitude: 0, longitude: 0 }], neighborhoods, now));

const originalFetch = globalThis.fetch;
try {
  const calls: string[] = [];
  let failNeighborhoods = false;
  let live: unknown = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url === EASTON_OUTAGES_URL) return new Response(JSON.stringify(live), { status: 200 });
    if (url === EASTON_NEIGHBORHOODS_URL) {
      if (failNeighborhoods) return new Response('unavailable', { status: 404 });
      return new Response(JSON.stringify(neighborhoods), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  }) as typeof fetch;

  const adapter = new EastonUtilitiesAdapter();
  assert.equal((await adapter.fetch()).outages.length, 0);
  assert.deepEqual(calls, [EASTON_OUTAGES_URL]);

  live = fixture;
  assert.equal((await adapter.fetch()).customers_affected_reported, 3);
  assert.equal((await adapter.fetch()).customers_affected_reported, 3);
  assert.equal(calls.filter((u) => u === EASTON_NEIGHBORHOODS_URL).length, 1);

  failNeighborhoods = true;
  const degraded = await new EastonUtilitiesAdapter().fetch();
  assert.equal(degraded.customers_affected_reported, 3);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Easton Utilities fixture checks passed');
