import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import { RvwIncOutageAdapter } from './rvwinc.ts';
import { COLUMBUS_LAYER, COLUMBUS_WEBMAP } from './us-oh-columbus.ts';

const all = getAllAdapters();
const expected = [
  {
    "id": "us-ne-elkhornrppd",
    "name": "Elkhorn RPPD",
    "region": "US-NE",
    "eia": "5780",
    "customers": 10124,
    "bbox": [
      41.723756,
      -98.544973,
      42.360649,
      -97.339198
    ]
  },
  {
    "id": "us-ne-northeast",
    "name": "Northeast Power",
    "region": "US-NE",
    "eia": "13739",
    "customers": 8550,
    "bbox": [
      41.74298,
      -97.835015,
      42.761338,
      -96.266875
    ]
  },
  {
    "id": "us-ne-wheatbeltppd",
    "name": "Wheat Belt PPD",
    "region": "US-NE",
    "eia": "20509",
    "customers": 5050,
    "bbox": [
      41.002108,
      -103.369868,
      41.828881,
      -101.900984
    ]
  },
  {
    "id": "us-ne-burtcountyppd",
    "name": "Burt County PPD",
    "region": "US-NE",
    "eia": "2599",
    "customers": 4282,
    "bbox": [
      41.520861,
      -96.905968,
      42.300567,
      -96.06458
    ]
  },
  {
    "id": "us-ne-wyrulec",
    "name": "Wyrulec Company",
    "region": "US-NE",
    "eia": "21079",
    "customers": 5793,
    "bbox": [
      41.502903,
      -105.286511,
      42.612007,
      -103.326704
    ]
  },
  {
    "id": "us-ga-crispcounty",
    "name": "Crisp County Power Commission",
    "region": "US-GA",
    "eia": "4538",
    "customers": 11821,
    "bbox": [
      31.318365,
      -84.0335,
      32.292175,
      -83.176693
    ]
  },
  {
    "id": "us-ky-franklinplantboard",
    "name": "Franklin Electric Plant Board",
    "region": "US-KY",
    "eia": "6718",
    "customers": 4800,
    "bbox": [
      36.697687,
      -86.61103,
      36.764403,
      -86.542694
    ]
  },
  {
    "id": "us-ky-paducahsystem",
    "name": "Paducah Power System",
    "region": "US-KY",
    "eia": "14371",
    "customers": 22449,
    "bbox": [
      36.985648,
      -88.704332,
      37.124853,
      -88.505111
    ]
  },
  {
    "id": "us-in-udwi",
    "name": "Utility District of Western Indiana",
    "region": "US-IN",
    "eia": "19667",
    "customers": 20314,
    "bbox": [
      38.844188,
      -87.249557,
      39.477629,
      -86.316959
    ]
  },
  {
    "id": "us-oh-columbus",
    "name": "Columbus Division of Power",
    "region": "US-OH",
    "eia": "4065",
    "customers": 19318,
    "bbox": [
      39.771278,
      -83.245784,
      40.332378,
      -82.623558
    ]
  },
  {
    "id": "us-id-northernlights",
    "name": "Northern Lights Inc.",
    "region": "US-ID",
    "eia": "13758",
    "customers": 24639,
    "bbox": [
      47.554754,
      -117.042296,
      49.000913,
      -115.125793
    ]
  }
];

for (const e of expected) {
  const matches = all.filter((a) => a.meta.utility_id === e.id);
  assert.equal(matches.length, 1, e.id);
  assert.equal(matches[0].meta.region, e.region);
  assert.equal(matches[0].meta.country, 'US');
  assert.deepEqual(matches[0].meta.bbox, e.bbox);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[e.id], e.customers);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === e.eia).length, 1);
  assert.equal(getOdinDirectUtility(e.eia, e.region), e.id);
  assert.ok(getRegionCoverage({ regions: [e.region] })[0].covered_utilities.includes(e.name), e.name);
}

const original = globalThis.fetch;
try {
  let body = '';
  let status = 200;
  globalThis.fetch = (async () => new Response(body, { status, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
  const burt = all.find((a) => a.meta.utility_id === 'us-ne-burtcountyppd')!;
  const pin = { group: 'Standard', coordinates: [-96.21708258, 41.95666158] };
  body = JSON.stringify([
    pin, pin,
    { group: 'Electrician Work', coordinates: [-96.12084821, 41.81818402] },
    { group: 'Maintenance', coordinates: [-96.2, 41.9] },
    { group: 'Maintenance - Neligh', coordinates: [-96.2, 41.9] },
    { group: ' MAINTENANCE - BC ', coordinates: [-96.2, 41.9] },
    { group: 'Standard', coordinates: [41.95666158, -96.21708258] },
    { group: 'Standard', coordinates: [null, 41.9] },
    { group: 'Standard', coordinates: ['', 41.9] },
    { group: 'Standard', coordinates: [-120, 41.9] },
  ]);
  const r = await burt.fetch();
  assert.equal(r.outages.length, 2);
  assert.equal(new Set(r.outages.map((o) => o.id)).size, 2);
  assert.ok(r.outages.every((o) => o.customers_affected === null));
  assert.equal(r.customers_affected_reported, null);
  assert.deepEqual(r.outages[0].location, { lat: 41.95666158, lng: -96.21708258 });
  body = JSON.stringify([pin]);
  assert.equal((await burt.fetch()).outages[0].id, r.outages[0].id);

  const custom = new RvwIncOutageAdapter({
    utility_id: 'test', utility_name: 'Test', country: 'US', region: 'US-NE',
    suffix: 'Burt', bbox: burt.meta.bbox!, excludeGroups: ['standard'],
  });
  assert.equal((await custom.fetch()).outages.length, 0);

  body = JSON.stringify([{ group: 'Maintenance', coordinates: [-96.2, 41.9] }]);
  const clear = await burt.fetch();
  assert.equal(clear.outages.length, 0);
  assert.equal(clear.customers_affected_reported, 0);
  body = '[]';
  assert.equal((await burt.fetch()).outages.length, 0);
  body = '<html>error</html>';
  await assert.rejects(burt.fetch(), /invalid JSON/);
  body = '{"error":"unavailable"}';
  await assert.rejects(burt.fetch(), /not an array/);
  body = JSON.stringify([{ group: 'Standard', coordinates: [0, 0] }]);
  await assert.rejects(burt.fetch(), /no valid outage coordinates/);

  const wyrulec = all.find((a) => a.meta.utility_id === 'us-ne-wyrulec')!;
  body = JSON.stringify([
    { group: 'Standard', coordinates: [-104.53231, 41.91428] },
    { group: 'Standard', coordinates: [-103.8, 41.6] },
  ]);
  assert.deepEqual((await wyrulec.fetch()).outages.map((o) => o.region), ['US-WY', 'US-NE']);

  const columbus = all.find((a) => a.meta.utility_id === 'us-oh-columbus')!;
  const feature = (id: string, extra: Record<string, unknown> = {}, coords = [-83.0, 39.96]) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: coords },
    properties: {
      INCIDENT_ID: id, CUSTOMER_AFFECTED: 3, STATUS: 'Created', CAUSE: '&lt;Unknown&gt;',
      INCIDENT_START_TIME: '12/28/2026 8:56:36 AM', ETR: '', ...extra,
    },
  });
  let collection: unknown = {
    type: 'FeatureCollection',
    features: [
      feature('1'), feature('1'),
      feature('2', { CAUSE: 'Non-Outage' }),
      feature('3', { CUSTOMER_AFFECTED: 0 }),
      feature('4', { STATUS: 'Restored' }),
      feature('5', {}, [-96, 41]),
      feature('6', { CAUSE: 'Planned Outage' }),
    ],
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === COLUMBUS_WEBMAP) {
      return new Response(JSON.stringify({ operationalLayers: [{ url: COLUMBUS_LAYER, visibility: true, layerDefinition: { definitionExpression: "INCIDENT_ID <> '21565'" } }] }));
    }
    assert.ok(url.startsWith(COLUMBUS_LAYER + '/query?'));
    assert.equal(new URL(url).searchParams.get('outSR'), '4326');
    assert.ok(new URL(url).searchParams.get('where')!.includes("INCIDENT_ID <> '21565'"));
    return new Response(JSON.stringify(collection));
  }) as typeof fetch;
  const c = await columbus.fetch();
  assert.deepEqual(c.outages.map((o) => o.source_outage_id), ['1', '6']);
  assert.equal(c.outages[0].start_time, '2026-12-28T13:56:36.000Z');
  assert.equal(c.outages[0].cause_raw, null);
  assert.equal(c.outages[1].outage_type, 'planned');
  assert.equal(c.customers_affected_reported, 6);
  collection = { error: { message: 'Service unavailable' } };
  await assert.rejects(columbus.fetch(), /Service unavailable/);
} finally {
  globalThis.fetch = original;
}
console.log('US Wave 27 registration and adapter tests passed');
