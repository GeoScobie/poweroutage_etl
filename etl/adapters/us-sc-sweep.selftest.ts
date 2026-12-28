/**
 * Run: npx tsx etl/adapters/us-sc-sweep.selftest.ts
 * Synthetic non-zero outages based on the public South Carolina feed formats.
 */
import assert from 'node:assert/strict';
import { EcscUtilityCmsAdapter, EdistoElectricAdapter } from './us-sc-edisto.ts';
import { ElectriCitiesScAdapter } from './us-sc-electricities.ts';
import { GeorgetownMunicipalLightAdapter } from './us-sc-georgetown.ts';
import type { OutageAdapter } from '../types.ts';

const row = (name: string, served: string, affected: string) =>
  '<tr><td class="title">' + name + '</td><td class="members-served">' + served +
  '</td><td class="members-affected">' + affected + '</td></tr>';

const counties: [string, number][] = [
  ['Allendale', 1597], ['Bamberg', 3554], ['Barnwell', 5151], ['Berkeley', 120],
  ['Colleton', 40], ['Dorchester', 6920], ['Hampton', 77], ['Orangeburg', 4063],
];

function table(active: boolean): string {
  return '<table><tr><th>Members Served</th></tr><tr><td class="row-spacer">&nbsp;</td></tr>' +
    counties.map(([name, served], i) => row(name, served.toLocaleString('en-US'), active && i % 2 === 0 ? String(i + 1) : '0')).join('') +
    '</table>';
}

function check(adapter: OutageAdapter, outages: { id: string; location: { lat: number; lng: number } | null }[]) {
  assert.equal(new Set(outages.map((o) => o.id)).size, outages.length);
  const b = adapter.meta.bbox!;
  for (const o of outages) {
    assert.ok(o.location);
    assert.ok(o.location.lat >= b[0] && o.location.lat <= b[2], o.id);
    assert.ok(o.location.lng >= b[1] && o.location.lng <= b[3], o.id);
  }
}

const edisto = new EdistoElectricAdapter();
const zero = edisto.parse({ DetailsByCountyAlpha: table(false), DetailsByCountyHighest: table(false) });
assert.equal(zero.customers_served, 21522);
assert.equal(zero.county_areas?.length, 8);
assert.equal(zero.outages.length, 0);

const activeHtml = table(true);
const active = edisto.parse({ DetailsByCountyAlpha: activeHtml, DetailsByCountyHighest: activeHtml });
assert.equal(active.customers_served, 21522);
assert.equal(active.outages.length, 4);
assert.equal(active.customers_affected_reported, 1 + 3 + 5 + 7);
assert.equal(active.county_areas!.reduce((s, c) => s + (c.customers_served ?? 0), 0), 21522);
assert.equal(active.county_areas!.reduce((s, c) => s + c.customers_affected, 0), 16);
check(edisto, active.outages);

const allActive = edisto.parse({
  DetailsByCountyAlpha: counties.map(([n, s]) => row(n, String(s), '1')).join(''),
});
assert.equal(allActive.outages.length, 8);
check(edisto, allActive.outages);

const duplicate = edisto.parse({
  DetailsByCountyAlpha: row('Allendale', '1,597', '2') + row('Allendale', '1,597', '2') + row('Total', '1,597', '2'),
});
assert.equal(duplicate.customers_served, 1597);
assert.equal(duplicate.outages.length, 1);

assert.throws(() => edisto.parse({}));
assert.throws(() => edisto.parse({ DetailsByCountyAlpha: '<html>maintenance</html>' }));
assert.throws(() => edisto.parse({ DetailsByCountyAlpha: row('Allendale', '10', 'unknown') }));
assert.throws(() => edisto.parse({ DetailsByCountyAlpha: row('Unknown', '10', '1') }));
assert.throws(() => edisto.parse({
  DetailsByCountyAlpha: row('Allendale', '10', '1') + row('Allendale', '10', '2'),
}));
assert.throws(() => new EcscUtilityCmsAdapter({
  utility_id: 'test', utility_name: 'test', country: 'US', region: 'US-SC',
  baseUrl: 'https://outages.ecsc.org', bbox: [32, -84, 36, -78],
}));

const originalFetch = globalThis.fetch;
try {
  const towns = ['Camden', 'Union', 'Bennettsville', 'Clinton', 'Abbeville', 'Bamberg', 'Westminster'];
  const points: [number, number][] = [
    [34.291904, -80.612864], [34.723551, -81.624815], [34.645004, -79.666103],
    [34.518366, -81.87681], [34.179167, -82.377902], [33.299593, -81.03223],
    [34.666046, -83.090438],
  ];
  const excluded = ['Greer', 'Easley', 'Laurens', 'Rock Hill', 'Gaffney', 'Newberry', 'Front Royal'];
  const counts = [...towns, ...excluded, 'Camden'].map((name) => ({
    name, type: 'MUNICIPALITY', customersAffected: 2,
  }));
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/map/regions')) {
      return new Response(JSON.stringify(towns.map((name, i) => ({
        region: { name, type: 'MUNICIPALITY', latitude: points[i][0], longitude: points[i][1] },
      }))));
    }
    if (url.includes('hometowngrid.com')) {
      return new Response("window.HG_MAP_DATA = {outages: [{code:'a',coordinates:[[[-79.29,33.36],[-79.28,33.36],[-79.28,33.37],[-79.29,33.36]]]},{code:'a',coordinates:[[[-79.29,33.36],[-79.28,33.36],[-79.28,33.37],[-79.29,33.36]]]}]};");
    }
    if (url.includes('edistoelectric.com')) {
      return new Response(JSON.stringify({ DetailsByCountyAlpha: activeHtml }));
    }
    return new Response(JSON.stringify(counts));
  };

  const cities = new ElectriCitiesScAdapter();
  const cityResult = await cities.fetch();
  assert.deepEqual(cityResult.outages.map((o) => o.municipality), towns);
  assert.equal(cityResult.customers_affected_reported, 14);
  check(cities, cityResult.outages);

  const georgetown = new GeorgetownMunicipalLightAdapter();
  const geoResult = await georgetown.fetch();
  assert.equal(geoResult.outages.length, 1);
  assert.equal(geoResult.outages[0].region, 'US-SC');
  assert.equal(geoResult.outages[0].customers_affected, null);
  check(georgetown, geoResult.outages);

  assert.equal((await edisto.fetch()).outages.length, 4);

  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 307, headers: { location: 'https://outages.ecsc.org/outages/details' } });
  };
  await assert.rejects(() => edisto.fetch(), /direct individual utility domain/);
  assert.equal(calls, 1);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('South Carolina sweep self-test passed');
