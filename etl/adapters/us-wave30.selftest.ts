import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import {
  UtilityOutageMapAdapter,
  parseUtilityOutageMapPayload,
  utilityOutageMapTime,
  utilityOutageMapUrl,
  type UtilityOutageMapPayload,
} from './utilityoutagemap.ts';
import { MilsoftCombinedDataAdapter, parseCombinedOutageData, type CombinedOutageData } from './milsoft-combined.ts';
import { TRENTON_BBOX, TRENTON_URL, parseTrentonPayload } from './us-mo-trenton.ts';

const IDS = ['us-mo-independence', 'us-mo-kirkwood', 'us-mo-carthage', 'us-mo-trenton'] as const;
const ingestedAt = '2026-12-28T20:45:00.000Z';

// ---- Registration, dedup, ODIN suppression/fallback, baselines ---------------
const all = getAllAdapters();
assert.equal(all.length - new Set(all.map((a) => a.meta.utility_id)).size, 0, 'duplicate utility ids');
const mo = getRegionCoverage({ regions: ['US-MO'] })[0];
for (const [id, eia, baseline, platform, name] of [
  ['us-mo-independence', '9231', 58154, 'milsoft', 'Independence Power & Light'],
  ['us-mo-kirkwood', '10370', 10324, 'utilityoutagemap', 'Kirkwood Electric'],
  ['us-mo-carthage', '3113', 8446, 'milsoft-combined', 'Carthage Water & Electric'],
  ['us-mo-trenton', '19150', 3137, 'hometowngrid', 'Trenton Municipal Utilities'],
] as const) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, 'US-MO');
  assert.equal(matches[0].meta.country, 'US');
  assert.equal(matches[0].meta.source_platform, platform, id);
  assert.ok(matches[0].meta.bbox, id + ' bbox');
  const [s, w, n, e] = matches[0].meta.bbox!;
  assert.ok(s < n && w < e && s > 35.9 && n < 40.7 && w > -95.8 && e < -89.0, id + ' bbox inside Missouri');
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], baseline, id);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, 'US-MO'), id);
  assert.ok(mo.covered_utilities.includes(name), name);
}
// AMEC (trade-association aggregator) co-ops must not be wired.
for (const id of ['us-mo-howelloregonop', 'us-mo-crawford', 'us-mo-laclede', 'us-mo-farmersop', 'us-mo-barry', 'us-mo-united', 'us-mo-lewiscountyrec', 'us-mo-grundy', 'us-mo-tricounty', 'us-mo-northcentralmo']) {
  assert.equal(all.filter((a) => a.meta.utility_id === id).length, 0, id + ' must not be wired via AMEC');
}
assert.equal(all.filter((a) => JSON.stringify(a).includes('amec.org')).length, 0);

const kirkMeta = all.find((a) => a.meta.utility_id === 'us-mo-kirkwood')!.meta;
const carthageMeta = all.find((a) => a.meta.utility_id === 'us-mo-carthage')!.meta;
const trentonAdapter = all.find((a) => a.meta.utility_id === 'us-mo-trenton')!;

// ---- Kirkwood: live all-clear ------------------------------------------------
const kirkClear = parseUtilityOutageMapPayload({ outageEvents: [], proposedOutageEvents: [] }, kirkMeta, {
  timezone: 'America/Chicago',
  enforceBbox: true,
  ingestedAt,
});
assert.equal(kirkClear.outages.length, 0);
assert.equal(kirkClear.customers_affected_reported, 0);
assert.equal(utilityOutageMapUrl(1125, false), 'https://utilityoutagemap.com/api/outages/1125?showProposed=false');

// ---- Kirkwood: active outage payload (schema captured from the platform) -----
const kirkActive: UtilityOutageMapPayload = {
  outageEvents: [
    {
      outageStart: '2026-12-28T13:05:00',
      outageId: 40211,
      numImpactedMeters: 37,
      numOriginalImpactedMeters: 52,
      planned: false,
      cause: 'Tree',
      crewsDispatched: true,
      estimatedRestoration: '2026-12-28T16:30:00',
      estimatedStart: null,
      meters: [],
      averageLatitude: 38.5831,
      averageLongitude: -90.4067,
      boundaryLocations: [
        { x: -90.4075, y: 38.5825 },
        { x: -90.4059, y: 38.5826 },
        { x: -90.406, y: 38.5839 },
        { x: -90.4076, y: 38.5838 },
      ],
      isProposed: false,
    } as never,
    // Duplicate id -> deduped.
    { outageId: 40211, numImpactedMeters: 37, averageLatitude: 38.5831, averageLongitude: -90.4067 },
    // Restored (nobody out) -> dropped.
    { outageId: 40212, numImpactedMeters: 0, numOriginalImpactedMeters: 4, averageLatitude: 38.58, averageLongitude: -90.41 },
    // Planned with unknown start sentinel.
    {
      outageStart: '0001-01-01T00:00:00',
      outageId: 40213,
      numImpactedMeters: 3,
      numOriginalImpactedMeters: 3,
      planned: true,
      cause: null,
      estimatedStart: '2026-12-29T09:00:00',
      estimatedRestoration: null,
      averageLatitude: 38.57,
      averageLongitude: -90.42,
      boundaryLocations: null,
    },
    // Outside Kirkwood's service area -> location cleared by enforceBbox.
    { outageId: 40214, numImpactedMeters: 2, averageLatitude: 38.66, averageLongitude: -90.22 },
  ],
  proposedOutageEvents: [
    { outageId: 15559, numImpactedMeters: 9, isProposed: true, averageLatitude: 38.58, averageLongitude: -90.4 },
  ],
};
const kirk = parseUtilityOutageMapPayload(kirkActive, kirkMeta, { timezone: 'America/Chicago', enforceBbox: true, ingestedAt });
assert.deepEqual(kirk.outages.map((o) => o.source_outage_id), ['40211', '40213', '40214']);
const k1 = kirk.outages[0];
assert.equal(k1.id, 'us-mo-kirkwood:40211');
assert.equal(k1.customers_affected, 37);
assert.equal(k1.cause_raw, 'Tree');
assert.equal(k1.crew_status, 'assigned');
assert.equal(k1.outage_type, 'unplanned');
// CST (UTC-6) local wall time -> UTC.
assert.equal(k1.start_time, '2026-12-28T19:05:00.000Z');
assert.equal(k1.etr, '2026-12-28T22:30:00.000Z');
assert.deepEqual(k1.location, { lat: 38.5831, lng: -90.4067 });
assert.equal(k1.polygon?.type, 'Polygon');
assert.deepEqual(k1.polygon!.coordinates[0][0], [-90.4075, 38.5825]);
assert.deepEqual(k1.polygon!.coordinates[0].at(-1), [-90.4075, 38.5825], 'ring closed');
assert.equal(k1.metadata?.customers_original, 52);
const k2 = kirk.outages[1];
assert.equal(k2.outage_type, 'planned');
assert.equal(k2.start_time, '2026-12-29T15:00:00.000Z', 'planned estimatedStart used when outageStart is sentinel');
assert.equal(k2.etr, null);
assert.equal(k2.polygon, null);
assert.equal(kirk.outages[2].location, null, 'out-of-territory point cleared');
assert.equal(kirk.customers_affected_reported, 42);
assert.equal(kirk.outages_reported, 3);
assert.ok(kirk.outages.every((o) => o.region === 'US-MO' && o.utility_id === 'us-mo-kirkwood'));

// Proposed events included only when opted in.
const kirkProposed = parseUtilityOutageMapPayload(kirkActive, kirkMeta, { timezone: 'America/Chicago', includeProposed: true, ingestedAt });
assert.ok(kirkProposed.outages.some((o) => o.source_outage_id === '15559' && o.metadata?.proposed === true));

// Timestamps: sentinel, explicit offset, CDT.
assert.equal(utilityOutageMapTime('0001-01-01T00:00:00', 'America/Chicago'), null);
assert.equal(utilityOutageMapTime(null, 'America/Chicago'), null);
assert.equal(utilityOutageMapTime('2026-12-28T19:05:00Z', 'America/Chicago'), '2026-12-28T19:05:00.000Z');
assert.equal(utilityOutageMapTime('2026-07-01T13:00:00', 'America/Chicago'), '2026-07-01T18:00:00.000Z');
assert.throws(() => parseUtilityOutageMapPayload({} as UtilityOutageMapPayload, kirkMeta, { timezone: 'America/Chicago', ingestedAt }));

// ---- Carthage: live combined file (all clear, captured 2026-12-28T20:41Z) -----
const carthageLive: CombinedOutageData = {
  generatedAt: '2026-12-28T20:41:01+00:00',
  summary: { customersAffected: 0, customersOutNow: 0, customersServed: 8446, updateTime: '2026-12-28T14:40:23.8798954-06:00' },
  outages: [],
  outagePolygons: [],
  plannedOutages: [],
  plannedOutagePolygons: [],
};
const cClear = parseCombinedOutageData(carthageLive, carthageMeta, { ingestedAt });
assert.equal(cClear.outages.length, 0);
assert.equal(cClear.customers_served, 8446);
assert.equal(cClear.customers_affected_reported, 0);
assert.equal(cClear.source_updated_at, '2026-12-28T20:40:23.879Z');

// ---- Carthage: active outages ------------------------------------------------
const carthageActive: CombinedOutageData = {
  generatedAt: '2026-12-28T20:44:02+00:00',
  summary: { customersAffected: 60, customersOutNow: 48, customersServed: 8446, updateTime: '2026-12-28T14:43:23.8798954-06:00' },
  outages: [
    {
      outageRecID: 901,
      outagePoint: { lat: 37.1765, lng: -94.3102 },
      customersOutNow: 41,
      customersOutInitially: 50,
      isPlanned: false,
      verified: true,
      crewAssigned: true,
      cause: 'Equipment Failure',
      outageStartTime: '2026-12-28T13:10:00-06:00',
      outageModifiedTime: '2026-12-28T14:30:00-06:00',
      estimatedTimeOfRestoral: '2026-12-28T16:00:00-06:00',
      outageEndTime: null,
    },
    { outageRecID: 902, outagePoint: { lat: 37.17, lng: -94.3 }, customersOutNow: 7, outageStartTime: '2026-12-28T14:00:00-06:00' },
    { outageRecID: 902, outagePoint: { lat: 37.17, lng: -94.3 }, customersOutNow: 7 }, // duplicate
    { outageRecID: 903, outagePoint: { lat: 37.18, lng: -94.31 }, customersOutNow: 5, outageEndTime: '2026-12-28T14:20:00-06:00' }, // restored
    { outageRecID: 904, outagePoint: { lat: 38.6, lng: -90.2 }, customersOutNow: 1 }, // outside bbox
  ],
  outagePolygons: [],
  plannedOutages: [
    { outageRecID: 950, outagePoint: { lat: 37.175, lng: -94.305 }, customersOutNow: 6, outageStartTime: '2026-12-29T08:00:00-06:00' },
  ],
  plannedOutagePolygons: [],
};
const cAct = parseCombinedOutageData(carthageActive, carthageMeta, { ingestedAt, enforceBbox: true });
assert.deepEqual(cAct.outages.map((o) => o.source_outage_id), ['901', '902', '904', 'planned-950']);
const c1 = cAct.outages[0];
assert.equal(c1.id, 'us-mo-carthage:901');
assert.equal(c1.customers_affected, 41);
assert.deepEqual(c1.location, { lat: 37.1765, lng: -94.3102 });
assert.equal(c1.start_time, '2026-12-28T19:10:00.000Z');
assert.equal(c1.etr, '2026-12-28T22:00:00.000Z');
assert.equal(c1.source_updated_at, '2026-12-28T20:30:00.000Z');
assert.equal(c1.crew_status, 'assigned');
assert.equal(c1.cause_raw, 'Equipment Failure');
assert.equal(cAct.outages[2].location, null, 'out-of-territory Carthage point cleared');
assert.equal(cAct.outages[3].outage_type, 'planned');
assert.equal(cAct.customers_affected_reported, 48, 'summary customersOutNow');
assert.equal(cAct.customers_served, 8446);

// Polygon-only outage -> centroid location.
const polyOnly = parseCombinedOutageData(
  {
    generatedAt: '2026-12-28T20:44:02+00:00',
    summary: { customersOutNow: 12, customersServed: 8446 },
    outages: [{ outageRecID: 905, outagePoint: null, customersOutNow: 12 }],
    outagePolygons: [
      { points: { type: 'Polygon', coordinates: [[[-94.312, 37.17], [-94.308, 37.17], [-94.308, 37.174], [-94.312, 37.174], [-94.312, 37.17]]] } },
    ],
  },
  carthageMeta,
  { ingestedAt, enforceBbox: true },
);
assert.equal(polyOnly.outages.length, 1);
assert.ok(polyOnly.outages[0].location, 'centroid from polygon');
assert.ok(Math.abs(polyOnly.outages[0].location!.lat - 37.172) < 0.001);
assert.equal(polyOnly.outages[0].polygon?.type, 'Polygon');

// Stale generatedAt -> error (viewer itself hides data after 10 min).
assert.throws(() =>
  parseCombinedOutageData({ ...carthageLive, generatedAt: '2026-12-28T18:00:00+00:00' }, carthageMeta, { ingestedAt, maxGeneratedAgeMinutes: 60 }),
);
assert.throws(() => parseCombinedOutageData({ summary: {} } as CombinedOutageData, carthageMeta, { ingestedAt }));

// ---- Trenton: live Hometown Grid payload (captured 2026-12-28) ---------------
const trentonLive = `window.HG_MAP_DATA = {
outages: [
{code:"1793375771",url:"/ht-outage-details-public.php?id=1793375771&company=trenton&type=power",line:'#DC143C',fill:'#FFB6C1',coordinates:[[[-93.599993, 40.075187],[-93.600025, 40.075069],[-93.599811, 40.075155],[-93.599993, 40.075187]]]},
{code:"1793375771",url:"/x",coordinates:[[[-93.599993, 40.075187],[-93.600025, 40.075069],[-93.599811, 40.075155],[-93.599993, 40.075187]]]},
],
boundaries: [
],
groupAreas: [
]
};`;
const tLive = parseTrentonPayload(trentonLive, ingestedAt, trentonAdapter.meta);
assert.equal(tLive.outages.length, 1, 'duplicate code deduped');
const t1 = tLive.outages[0];
assert.equal(t1.id, 'us-mo-trenton:1793375771');
assert.equal(t1.customers_affected, null, 'customer count undisclosed');
assert.equal(t1.polygon?.type, 'Polygon');
assert.ok(t1.location);
assert.ok(Math.abs(t1.location!.lat - 40.0751) < 0.001 && Math.abs(t1.location!.lng + 93.5999) < 0.001, JSON.stringify(t1.location));
assert.equal(t1.region, 'US-MO');
assert.equal(t1.municipality, 'Trenton');
assert.equal(tLive.customers_affected_reported, null);
assert.equal(tLive.outages_reported, 1);
assert.deepEqual(trentonAdapter.meta.bbox, TRENTON_BBOX);

const tClear = parseTrentonPayload('window.HG_MAP_DATA = {\noutages: [\n],\nboundaries: [\n],\n};', ingestedAt, trentonAdapter.meta);
assert.equal(tClear.outages.length, 0);
assert.equal(tClear.customers_affected_reported, 0);
assert.throws(() =>
  parseTrentonPayload('window.HG_MAP_DATA = {outages: [{code:"1",coordinates:[[[-90.4, 38.58],[-90.41, 38.58],[-90.41, 38.59]]]}]};', ingestedAt, trentonAdapter.meta),
);
assert.throws(() => parseTrentonPayload('<html>no data</html>', ingestedAt, trentonAdapter.meta));

// ---- Mocked fetch wiring for the three new adapter classes -------------------
const original = globalThis.fetch;
try {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    if (url.startsWith('https://utilityoutagemap.com/api/outages/1125')) {
      return new Response(JSON.stringify(kirkActive), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith('https://outage.cwep.com/data/outagedata.json')) {
      return new Response(JSON.stringify(carthageActive), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith(TRENTON_URL)) {
      return new Response(trentonLive, { status: 200, headers: { 'Content-Type': 'application/javascript' } });
    }
    throw new Error('unexpected url ' + url);
  }) as typeof fetch;
  const kr = await all.find((a) => a.meta.utility_id === 'us-mo-kirkwood')!.fetch();
  assert.equal(kr.outages.length, 3);
  const cr = await all.find((a) => a.meta.utility_id === 'us-mo-carthage')!.fetch();
  assert.equal(cr.outages.length, 4);
  const tr = await trentonAdapter.fetch();
  assert.equal(tr.outages.length, 1);
  assert.equal(seen.length, 3);

  globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch;
  await assert.rejects(new UtilityOutageMapAdapter({ utility_id: 'x', utility_name: 'x', country: 'US', region: 'US-MO', orgId: 1125, timezone: 'America/Chicago' }).fetch());
  await assert.rejects(new MilsoftCombinedDataAdapter({ utility_id: 'y', utility_name: 'y', country: 'US', region: 'US-MO', baseUrl: 'https://outage.cwep.com' }).fetch());
} finally {
  globalThis.fetch = original;
}

console.log('US Wave 30 Missouri direct feeds tests passed (' + IDS.length + ' utilities)');
