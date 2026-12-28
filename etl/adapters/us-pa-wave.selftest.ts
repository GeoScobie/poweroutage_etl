import assert from 'node:assert/strict';
import { parsePplOutages } from './us-pa-ppl.ts';
import {
  buildUgiResult,
  parseUgiBoundaries,
  parseUgiPage,
  UgiUtilitiesAdapter,
  UGI_BOUNDARIES_URL,
} from './us-pa-ugi.ts';

const pin = { id: 1, mun: 'LOWHILL TWP', cty: 'LEHIGH', a: '40.65099', o: '-75.64483', nc: 93 };
const ppl = parsePplOutages(
  [pin, { ...pin }, { ...pin, id: 2, a: '0', o: '0' }, { ...pin, id: 3, nc: 0 }],
  { nc: '93', dt: '12-28-2026 12:05', data: [{ nm: 'Lehigh', nc: 93, tc: 1000, a: 40.6, o: -75.6 }] },
);
assert.equal(ppl.outages.length, 1);
assert.equal(ppl.customers_affected_reported, 93);
assert.equal(ppl.source_updated_at, '2026-12-28T17:05:00.000Z');
assert.equal(ppl.outages[0].census_division, 'Lehigh County');
assert.equal(ppl.county_areas?.[0].customers_served, 1000);
assert.equal(parsePplOutages([]).outages.length, 0);
assert.throws(() => parsePplOutages({ error: 'bad' }));
assert.throws(() => parsePplOutages([{ ...pin, a: null }]));

const outer = '[{lng:-76.2,lat:41.1},{lng:-76.1,lat:41.1},{lng:-76.1,lat:41.2},{lng:-76.2,lat:41.2}]';
const hole = '[{lng:-76.17,lat:41.13},{lng:-76.13,lat:41.13},{lng:-76.13,lat:41.17},{lng:-76.17,lat:41.17}]';
const island = '[{lng:-76.3,lat:41.3},{lng:-76.25,lat:41.3},{lng:-76.25,lat:41.35},{lng:-76.3,lat:41.35}]';
const js = [
  'municipalities[1]=new com.ugi.Municipality({municipalityId:1,name:"Harvey\'s Lake Boro",boundary:[' + outer.slice(1, -1) + ']}),',
  'municipalities[2]=new com.ugi.Municipality({municipalityId:2,name:"Hanover Township",boundary:[' + outer + ',' + hole + ']}),',
  'municipalities[3]=new com.ugi.Municipality({municipalityId:3,name:"Split Township",boundary:[' + outer + ',' + island + ']}),',
].join('');
const boundaries = parseUgiBoundaries(js);
assert.equal(boundaries.size, 3);
assert.equal(boundaries.get('1')!.name, "Harvey's Lake Boro");
assert.equal(boundaries.get('2')!.polygon.coordinates.length, 2);
assert.equal(boundaries.get('3')!.geometry.type, 'MultiPolygon');
for (const b of boundaries.values()) {
  for (const r of b.polygon.coordinates) assert.deepEqual(r[0], r[r.length - 1]);
}

const call = (id: number, count: number, name: string) =>
  "outages.push(new com.ugi.OutageMunicipality({ municipalityId: '" + id + "', count: " + count + ", name: '" + name + "' }));";
const html =
  '<table><tr><td>HANOVER TOWNSHIP</td><td>LUZERNE</td><td>5</td></tr></table>' +
  '<p class="outage-count">Total Customers Out: <span>8</span></p><script>' +
  call(2, 5, 'HANOVER TOWNSHIP') + call(2, 5, 'HANOVER TOWNSHIP') +
  call(3, 3, 'SPLIT TOWNSHIP') + call(1, 0, "HARVEY\\'S LAKE BORO") +
  '</script>';
const ugi = buildUgiResult(parseUgiPage(html), boundaries);
assert.equal(ugi.outages.length, 2);
assert.equal(ugi.customers_affected_reported, 8);
assert.equal(ugi.outages[0].census_division, 'Luzerne County');
assert.deepEqual(ugi.outages[0].location, boundaries.get('2')!.centroid);
assert.equal((ugi.outages[1].metadata?.multipolygon as { type: string }).type, 'MultiPolygon');

const zero = '<p class="outage-count">Total Customers Out: <span>0</span></p><script>var outages = [];</script>';
assert.equal(buildUgiResult(parseUgiPage(zero), null).outages.length, 0);
assert.throws(() => parseUgiPage('<html>Service unavailable</html>'));
assert.throws(() => parseUgiPage('<p>Total Customers Out: <span>4</span></p>'));
assert.throws(() => parseUgiBoundaries(js.replace('lat:41.1', 'lat:30')));

const originalFetch = globalThis.fetch;
let page = html;
let boundaryFetches = 0;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url === UGI_BOUNDARIES_URL) {
    boundaryFetches++;
    return new Response(js, { status: 200 });
  }
  return new Response(page, { status: 200 });
}) as typeof fetch;
try {
  page = zero;
  assert.equal((await new UgiUtilitiesAdapter().fetch()).outages.length, 0);
  assert.equal(boundaryFetches, 0);
  page = html;
  await new UgiUtilitiesAdapter().fetch();
  await new UgiUtilitiesAdapter().fetch();
  assert.equal(boundaryFetches, 1);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Pennsylvania adapter self-tests passed');
