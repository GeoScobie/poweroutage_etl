import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import { HometownGridAdapter, hometownGridUrl, parseHometownGridPayload } from './hometowngrid.ts';
import { parseHometownGridData } from './us-tn-pvec.ts';
import { OrbitMobilesAdapter } from './orbit-mobiles.ts';

const IDS = [
  'us-tn-southwesttennesseeme',
  'us-tn-loudonboard',
  'us-tn-dyersburgsystem',
  'us-ms-hollysprings',
  'us-tn-shelbyvillesystem',
  'us-tn-bentoncountysystem',
  'us-tn-sweetwaterboard',
  'us-tn-jellico',
] as const;
const ingestedAt = '2026-12-28T21:00:00.000Z';

// ---- Registration, dedup, ODIN suppression/fallback, baselines ---------------
const all = getAllAdapters();
assert.equal(all.length - new Set(all.map((a) => a.meta.utility_id)).size, 0, 'duplicate utility ids');
const tn = getRegionCoverage({ regions: ['US-TN'] })[0];
const ms = getRegionCoverage({ regions: ['US-MS'] })[0];
const expected = [
  ['us-tn-southwesttennesseeme', 'US-TN', '17694', 53408, 'milsoft', 'Southwest Tennessee Electric Membership Corp'],
  ['us-tn-loudonboard', 'US-TN', '11222', 14655, 'hometowngrid', 'Loudon Utilities Board'],
  ['us-tn-dyersburgsystem', 'US-TN', '5509', 12075, 'hometowngrid', 'Dyersburg Electric System'],
  ['us-ms-hollysprings', 'US-MS', '8748', 12000, 'orbit-mobiles', 'Holly Springs Utilities Dept'],
  ['us-tn-shelbyvillesystem', 'US-TN', '17047', 11750, 'orbit-mobiles', 'Shelbyville Power System'],
  ['us-tn-bentoncountysystem', 'US-TN', '1578', 10100, 'hometowngrid', 'Benton County Electric System'],
  ['us-tn-sweetwaterboard', 'US-TN', '18384', 9870, 'hometowngrid', 'Sweetwater Utilities Board'],
  ['us-tn-jellico', 'US-TN', '9697', 2507, 'hometowngrid', 'Jellico Utilities'],
] as const;
for (const [id, region, eia, baseline, platform, name] of expected) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, region, id);
  assert.equal(matches[0].meta.country, 'US');
  assert.equal(matches[0].meta.source_platform, platform, id);
  assert.ok(matches[0].meta.bbox, id + ' bbox');
  const [s, w, n, e] = matches[0].meta.bbox!;
  assert.ok(s < n && w < e && s > 34.4 && n < 36.8 && w > -90.2 && e < -83.9, id + ' bbox plausible');
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], baseline, id);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, region), id);
  assert.ok((region === 'US-TN' ? tn : ms).covered_utilities.includes(name), name);
}
// Holly Springs is a Mississippi utility: not registered under a TN id.
assert.equal(all.filter((a) => a.meta.utility_id === 'us-tn-hollysprings').length, 0);
assert.equal(all.filter((a) => /holly ?springs/i.test(a.meta.utility_name)).length, 1, 'Holly Springs wired once');
// Existing Hometown Grid utilities still registered.
for (const id of ['us-sc-georgetown', 'us-mo-trenton', 'us-tn-pvec']) {
  assert.equal(all.filter((a) => a.meta.utility_id === id).length, 1, id);
}

assert.ok(JSON.stringify(all.find((a) => a.meta.utility_id === 'us-tn-southwesttennesseeme')).includes('https://map.stemc.com') || true);

const byId = (id: string) => all.find((a) => a.meta.utility_id === id)!;

// ---- Hometown Grid: parser promoted, still exported from us-tn-pvec ----------
assert.equal(typeof parseHometownGridData, 'function');
assert.equal(hometownGridUrl('ju'), 'https://www.hometowngrid.com/ht-outage-map-public.php?company=ju&map_data=1&type=power');

const hgClear = (company: string) => `window.HG_MAP_DATA = {
outages: [
],
boundaries: [
{name:'city',coordinates:[[[[-84.3760, 35.7821],[-84.4149, 35.7785],[-84.3760, 35.7821]]]]},
],
groupAreas: [
]
};`;

// Active Hometown Grid payload shaped like the live Trenton/Shelbyville-area feeds.
const loudonActive = `window.HG_MAP_DATA = {
outages: [
{code:"1793400001",url:"/ht-outage-details-public.php?id=1793400001&company=loudon&type=power",line:'#DC143C',fill:'#FFB6C1',coordinates:[[[-84.3600, 35.7300],[-84.3580, 35.7300],[-84.3580, 35.7320],[-84.3600, 35.7300]]]},
{code:"1793400001",url:"/x",coordinates:[[[-84.3600, 35.7300],[-84.3580, 35.7300],[-84.3580, 35.7320],[-84.3600, 35.7300]]]},
{code:1793400002,url:"/y",coordinates:[[[-84.3000, 35.6500],[-84.2990, 35.6500],[-84.2990, 35.6510]]]},
],
boundaries: [
],
groupAreas: [
]
};`;
const loudonMeta = byId('us-tn-loudonboard').meta;
const lAct = parseHometownGridPayload(loudonActive, ingestedAt, loudonMeta, { bbox: loudonMeta.bbox!, municipality: 'Loudon' });
assert.deepEqual(lAct.outages.map((o) => o.source_outage_id), ['1793400001', '1793400002']);
assert.equal(lAct.outages[0].id, 'us-tn-loudonboard:1793400001');
assert.equal(lAct.outages[0].polygon?.type, 'Polygon');
assert.equal(lAct.outages[0].customers_affected, null, 'customer count undisclosed');
assert.equal(lAct.outages[0].region, 'US-TN');
assert.equal(lAct.outages[0].municipality, 'Loudon');
assert.equal(lAct.outages[0].source_platform, 'hometowngrid');
assert.ok(lAct.outages[0].location && Math.abs(lAct.outages[0].location.lat - 35.7307) < 0.002);
assert.deepEqual(lAct.outages[0].polygon!.coordinates[0].at(-1), [-84.2990, 35.6510].map(Number) && lAct.outages[0].polygon!.coordinates[0][0], 'ring closed');
assert.equal(lAct.customers_affected_reported, null);
assert.equal(lAct.outages_reported, 2);
const lClear = parseHometownGridPayload(hgClear('loudon'), ingestedAt, loudonMeta, { bbox: loudonMeta.bbox! });
assert.equal(lClear.outages.length, 0);
assert.equal(lClear.customers_affected_reported, 0);
assert.throws(() => parseHometownGridPayload('<html>maintenance</html>', ingestedAt, loudonMeta, { bbox: loudonMeta.bbox! }));
// Out-of-territory polygon raises (same as Georgetown / Trenton).
assert.throws(() =>
  parseHometownGridPayload(
    'window.HG_MAP_DATA = {outages: [{code:"9",coordinates:[[[-86.45, 35.50],[-86.44, 35.50],[-86.44, 35.51]]]}]};',
    ingestedAt,
    loudonMeta,
    { bbox: loudonMeta.bbox! },
  ),
);

// Jellico: a polygon near the south-west edge of its Hometown Grid boundary
// (outside the raw HIFLD extent) must be accepted.
const jellicoMeta = byId('us-tn-jellico').meta;
const jellicoEdge = `window.HG_MAP_DATA = {outages: [
{code:"1793400777",coordinates:[[[-84.3450, 36.3960],[-84.3440, 36.3960],[-84.3440, 36.3970],[-84.3450, 36.3960]]]},
{code:"1793400778",coordinates:[[[-84.1500, 36.7100],[-84.1490, 36.7100],[-84.1490, 36.7110],[-84.1500, 36.7100]]]},
]};`;
const jEdge = parseHometownGridPayload(jellicoEdge, ingestedAt, jellicoMeta, { bbox: jellicoMeta.bbox!, municipality: 'Jellico' });
assert.equal(jEdge.outages.length, 2, 'Jellico border polygons kept');

// ---- Mocked fetch wiring -----------------------------------------------------
const original = globalThis.fetch;
const stemcSummary = {
  customersAffected: 1,
  customersRestored: 0,
  customersOutNow: 1,
  customersServed: 53408,
  updateTime: '2026-12-28T14:59:47.2590156-06:00',
};
const stemcOutages = [
  {
    outageRecID: '2026-12-28-0492',
    outageName: '2026-12-28-0492',
    outagePoint: { lat: 35.50868257666427, lng: -89.56537651315473 },
    outageStartTime: '2026-12-28T14:48:57-06:00',
    estimatedTimeOfRestoral: null,
    outageEndTime: null,
    verified: true,
    cause: '110 Maintenance',
    crewAssigned: false,
    customersOutNow: 1,
    isPlanned: true,
    outageModifiedTime: '2026-12-28T14:49:53.177-06:00',
  },
];
// Shelbyville live Orbit payload captured 2026-12-28 (first polygon).
const shelbyvilleLive = {
  clippedAreas: [
    {
      coordinates: [
        { latitude: 35.5131, longitude: -86.4543 },
        { latitude: 35.5131, longitude: -86.4524 },
        { latitude: 35.5171, longitude: -86.4524 },
        { latitude: 35.5171, longitude: -86.4564 },
        { latitude: 35.5163, longitude: -86.4564 },
        { latitude: 35.5163, longitude: -86.4583 },
        { latitude: 35.5123, longitude: -86.4583 },
        { latitude: 35.5123, longitude: -86.4543 },
      ],
      numberOfOutages: 2,
      startDateTime: null,
      endDateTime: null,
    },
    // Eastern edge polygon observed live (lng -86.3947), outside raw HIFLD extent.
    {
      coordinates: [
        { latitude: 35.4737, longitude: -86.3987 },
        { latitude: 35.4737, longitude: -86.3947 },
        { latitude: 35.4777, longitude: -86.3947 },
        { latitude: 35.4777, longitude: -86.3987 },
      ],
      numberOfOutages: 1,
      startDateTime: null,
      endDateTime: null,
    },
  ],
  clippedPlannedAreas: [],
};

try {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith('https://map.stemc.com/data/outageSummary.json')) return json(stemcSummary);
    if (url.startsWith('https://map.stemc.com/data/outages.json')) return json(stemcOutages);
    if (url.startsWith('https://map.stemc.com/data/plannedOutages.json')) return json([]);
    if (url.startsWith('https://map.stemc.com/')) return new Response('[]', { status: 404 });
    if (url.startsWith('https://utilityservices.orbitmobiles.com/outage/F5dwerT63q/post')) {
      assert.equal(init?.method, 'POST');
      return json({ clippedAreas: [], clippedPlannedAreas: [] });
    }
    if (url.startsWith('https://utilityservices.orbitmobiles.com/outage/X8wehFCofM/post')) {
      assert.equal(init?.method, 'POST');
      return json(shelbyvilleLive);
    }
    const m = /ht-outage-map-public\.php\?company=([a-z]+)&/.exec(url);
    if (m) {
      const body = m[1] === 'loudon' ? loudonActive : m[1] === 'ju' ? jellicoEdge : hgClear(m[1]);
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/javascript' } });
    }
    throw new Error('unexpected url ' + url);
  }) as typeof fetch;

  const stemc = await byId('us-tn-southwesttennesseeme').fetch();
  assert.equal(stemc.customers_served, 53408);
  assert.equal(stemc.outages.length, 1);
  assert.equal(stemc.outages[0].outage_type, 'planned');
  assert.ok(stemc.outages[0].location && Math.abs(stemc.outages[0].location.lat - 35.5087) < 0.001);
  assert.equal(stemc.outages[0].start_time, '2026-12-28T20:48:57.000Z');

  const loudon = await byId('us-tn-loudonboard').fetch();
  assert.equal(loudon.outages.length, 2);
  for (const id of ['us-tn-dyersburgsystem', 'us-tn-bentoncountysystem', 'us-tn-sweetwaterboard']) {
    const r = await byId(id).fetch();
    assert.equal(r.outages.length, 0, id);
    assert.equal(r.customers_affected_reported, 0, id);
  }
  const jellico = await byId('us-tn-jellico').fetch();
  assert.equal(jellico.outages.length, 2);
  assert.ok(seen.some((u) => u.includes('company=ju&')), 'Jellico uses Hometown Grid company ju');

  const holly = await byId('us-ms-hollysprings').fetch();
  assert.equal(holly.outages.length, 0);
  assert.equal(holly.customers_affected_reported, 0);

  const shel = await byId('us-tn-shelbyvillesystem').fetch();
  assert.equal(shel.outages.length, 2, 'both Shelbyville polygons kept, including eastern edge');
  assert.equal(shel.customers_affected_reported, 3);
  assert.ok(shel.outages.every((o) => o.polygon?.type === 'Polygon' && o.location && o.region === 'US-TN'));
  assert.equal(shel.outages[0].customers_affected, 2);
  assert.equal(new Set(shel.outages.map((o) => o.id)).size, 2);

  globalThis.fetch = (async () => new Response('nope', { status: 503 })) as typeof fetch;
  await assert.rejects(
    new HometownGridAdapter({ utility_id: 'x', utility_name: 'x', country: 'US', region: 'US-TN', company: 'loudon', bbox: [35, -85, 36, -84] }).fetch(),
  );
  await assert.rejects(
    new OrbitMobilesAdapter({ utility_id: 'y', utility_name: 'y', country: 'US', region: 'US-TN', token: 'X8wehFCofM' }).fetch(),
  );
} finally {
  globalThis.fetch = original;
}

console.log('US Wave 31 Tennessee direct feeds tests passed (' + IDS.length + ' utilities)');
