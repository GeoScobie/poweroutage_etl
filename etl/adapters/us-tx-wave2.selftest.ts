import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';

const all = getAllAdapters();
const expected = [
  { id: 'us-tx-garland', eia: '6958', customers: 74889, bbox: [32.830275, -96.705904, 32.985512, -96.505519] },
  { id: 'us-tx-coleman', eia: '3938', customers: 9277, bbox: [31.086122, -101.267947, 32.523001, -98.668441] },
];
for (const e of expected) {
  const matches = all.filter((a) => a.meta.utility_id === e.id);
  assert.equal(matches.length, 1, e.id);
  assert.equal(matches[0].meta.region, 'US-TX');
  assert.equal(matches[0].meta.country, 'US');
  assert.deepEqual(matches[0].meta.bbox, e.bbox);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[e.id], e.customers);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === e.eia).length, 1);
  assert.equal(getOdinDirectUtility(e.eia, 'US-TX'), e.id);
  assert.ok(getRegionCoverage({ regions: ['US-TX'] })[0].covered_utilities.includes(matches[0].meta.utility_name));
}

const original = globalThis.fetch;
try {
  const garland = all.find((a) => a.meta.utility_id === 'us-tx-garland')!;
  let payload: unknown;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'gplmap.gpltexas.org');
    assert.equal(url.searchParams.get('outSR'), '4326');
    assert.equal(url.searchParams.get('f'), 'geojson');
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;
  const feature = {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [-96.6389, 32.9126] },
    properties: { INCIDENT_ID: 123, CUSTOMER_COUNT: 7, ORIGINATION: 'Equipment failure', ACTUAL_STATUS: 1 },
  };
  payload = { type: 'FeatureCollection', features: [feature, feature] };
  const r = await garland.fetch();
  assert.equal(r.outages.length, 1);
  assert.equal(r.outages[0].id, 'us-tx-garland:123');
  assert.equal(r.outages[0].customers_affected, 7);
  assert.equal(r.outages[0].cause_raw, 'Equipment failure');
  assert.equal(r.outages[0].region, 'US-TX');
  assert.deepEqual(r.outages[0].location, { lat: 32.9126, lng: -96.6389 });
  payload = { type: 'FeatureCollection', features: [] };
  assert.equal((await garland.fetch()).outages.length, 0);
  payload = { error: { code: 500, message: 'Service unavailable' } };
  await assert.rejects(garland.fetch(), /Service unavailable/);
} finally {
  globalThis.fetch = original;
}
console.log('Texas Wave 2 registration and adapter tests passed');
