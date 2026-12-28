import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import {
  ALLIANT_COUNTY_URL,
  ALLIANT_EVENTS_URL,
  ALLIANT_STATES,
  AlliantEnergyAdapter,
  alliantCountyTotals,
  assignAlliantState,
  normalizeAlliantBeginTime,
  parseAlliantSnapshot,
  resetAlliantCache,
  type AlliantCountyRow,
  type AlliantEventFeature,
  type AlliantSnapshot,
} from './us-alliant.ts';

const ia = ALLIANT_STATES.find((c) => c.state === 'IA')!;
const wi = ALLIANT_STATES.find((c) => c.state === 'WI')!;

// ---- Registration -----------------------------------------------------------
const all = getAllAdapters();
assert.equal(all.length - new Set(all.map((a) => a.meta.utility_id)).size, 0, 'duplicate utility ids');
for (const [id, region, eia, served, name, covRegion] of [
  ['us-ia-alliant', 'US-IA', '9417', 541085, ia.utility_name, 'US-IA'],
  ['us-wi-alliant', 'US-WI', '20856', 508065, wi.utility_name, 'US-WI'],
] as const) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, region);
  assert.equal(matches[0].meta.source_platform, 'alliant-arcgis');
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], served);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, region), id);
  const cov = getRegionCoverage({ regions: [covRegion] })[0];
  assert.ok(cov.covered_utilities.includes(name), name);
  assert.ok(!cov.known_gaps.some((g) => /Alliant/i.test(g)), 'Alliant removed from known gaps');
}
// Old SmartCMobile id must not be registered alongside the split adapters.
assert.equal(all.filter((a) => /alliant/i.test(a.meta.utility_id) && !['us-ia-alliant', 'us-wi-alliant'].includes(a.meta.utility_id)).length, 0);

// ---- Live snapshot replay (captured 2026-12-28 ~20:21Z) -----------------------
const observed = Date.parse('2026-12-28T20:21:27.000Z');
const ingestedAt = new Date(observed).toISOString();

const liveEvents: AlliantEventFeature[] = [
  { attributes: { OBJECTID: 3298036, DMS_EVENT_IDX: '2703852', DMS_BEGIN_TIME: 1798502731000, NUM_CUST_OUT: 1 }, geometry: { x: -90.7268598961952, y: 42.51246141473201 } }, // Dubuque IA
  { attributes: { OBJECTID: 3298041, DMS_EVENT_IDX: '5744528', DMS_BEGIN_TIME: 1798502641000, NUM_CUST_OUT: 1 }, geometry: { x: -89.02956363292229, y: 42.82470652502309 } }, // Rock WI
  { attributes: { OBJECTID: 3298042, DMS_EVENT_IDX: '8781158', DMS_BEGIN_TIME: 1798502548000, NUM_CUST_OUT: 3 }, geometry: { x: -91.153684122983151, y: 40.823595938633446 } }, // Des Moines IA
  { attributes: { OBJECTID: 3298062, DMS_EVENT_IDX: '9705944', DMS_BEGIN_TIME: 1798504910000, NUM_CUST_OUT: 1 }, geometry: { x: -89.859397190468329, y: 44.3477583985335 } }, // Wood WI
];

function countyRows(): AlliantCountyRow[] {
  const rows: AlliantCountyRow[] = [];
  // 84 IA counties summing to 541,085 served; out: Des Moines 3, Dubuque 1.
  for (let i = 0; i < 84; i++) rows.push({ STATE: 'IA', COUNTY: 'IA' + i, REGION: 'IPL-EAST', CUSTOMERS: 0, CUST_OUT: 0 });
  rows[0] = { STATE: 'IA', COUNTY: 'Des Moines', REGION: 'IPL-EAST', CUSTOMERS: 19043, CUST_OUT: 3 };
  rows[1] = { STATE: 'IA', COUNTY: 'Dubuque', REGION: 'IPL-NORTH', CUSTOMERS: 42270, CUST_OUT: 1 };
  rows[2].CUSTOMERS = 541085 - 19043 - 42270;
  // 35 WI counties summing to 508,065 served; out: Rock 1, Wood 1.
  for (let i = 0; i < 35; i++) rows.push({ STATE: 'WI', COUNTY: 'WI' + i, REGION: 'WPL-CENTRAL', CUSTOMERS: 0, CUST_OUT: 0 });
  rows[84] = { STATE: 'WI', COUNTY: 'Rock', REGION: 'WPL-SOUTHWEST', CUSTOMERS: 71285, CUST_OUT: 1 };
  rows[85] = { STATE: 'WI', COUNTY: 'Wood', REGION: 'WPL-CENTRAL', CUSTOMERS: 13540, CUST_OUT: 1 };
  rows[86].CUSTOMERS = 508065 - 71285 - 13540;
  return rows;
}

const liveCounties = countyRows();
assert.equal(alliantCountyTotals(liveCounties, 'IA').served, 541085);
assert.equal(alliantCountyTotals(liveCounties, 'WI').served, 508065);
assert.equal(alliantCountyTotals(liveCounties, 'IA').out, 4);
assert.equal(alliantCountyTotals(liveCounties, 'WI').out, 2);

const snap: AlliantSnapshot = { events: liveEvents, counties: liveCounties, eventsError: null, countiesError: null };
const iaRes = parseAlliantSnapshot(snap, ia, ingestedAt, observed);
const wiRes = parseAlliantSnapshot(snap, wi, ingestedAt, observed);

assert.deepEqual(iaRes.outages.map((o) => [o.source_outage_id, o.customers_affected]).sort(), [['2703852', 1], ['8781158', 3]]);
assert.deepEqual(wiRes.outages.map((o) => [o.source_outage_id, o.customers_affected]).sort(), [['5744528', 1], ['9705944', 1]]);
assert.equal(iaRes.customers_served, 541085);
assert.equal(wiRes.customers_served, 508065);
assert.equal(iaRes.customers_affected_reported, 4);
assert.equal(wiRes.customers_affected_reported, 2);
assert.ok(iaRes.outages.every((o) => o.region === 'US-IA' && o.utility_id === 'us-ia-alliant'));
assert.ok(wiRes.outages.every((o) => o.region === 'US-WI' && o.utility_id === 'us-wi-alliant'));
const allIds = [...iaRes.outages, ...wiRes.outages].map((o) => o.source_outage_id);
assert.equal(allIds.length, 4);
assert.equal(new Set(allIds).size, 4, 'no event counted in both states');
assert.equal(iaRes.outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0), 4);
assert.equal(wiRes.outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0), 2);

// State assignment of the live pins, including river-border counties (Dubuque IA vs nearby WI).
assert.equal(assignAlliantState(-90.7268598961952, 42.51246141473201)?.state, 'IA');
assert.equal(assignAlliantState(-89.02956363292229, 42.82470652502309)?.state, 'WI');
assert.equal(assignAlliantState(-91.153684122983151, 40.823595938633446)?.state, 'IA');
assert.equal(assignAlliantState(-89.859397190468329, 44.3477583985335)?.state, 'WI');

// ---- Timestamps -------------------------------------------------------------
// Stored epochs decode as 2026-12-29T00:xxZ, ahead of the 20:21Z observation.
// Corrected by the CST offset (6 h) they land at 18:xxZ, before observation.
assert.equal(normalizeAlliantBeginTime(1798502731000, observed), '2026-12-28T18:05:31.000Z');
assert.equal(normalizeAlliantBeginTime(1798504910000, observed), '2026-12-28T18:41:50.000Z');
for (const o of [...iaRes.outages, ...wiRes.outages]) {
  assert.ok(o.start_time, 'start_time present');
  assert.ok(Date.parse(o.start_time!) <= observed, 'no future start_time ' + o.start_time);
}
// CDT (summer): offset is 5 h.
assert.equal(normalizeAlliantBeginTime(Date.UTC(2026, 6, 1, 18, 0, 0), Date.UTC(2026, 6, 2)), '2026-07-01T13:00:00.000Z');
// Still-future after correction -> dropped.
assert.equal(normalizeAlliantBeginTime(observed + 12 * 3600_000, observed), null);
assert.equal(normalizeAlliantBeginTime(null, observed), null);
assert.equal(normalizeAlliantBeginTime('abc', observed), null);

// ---- County fallback --------------------------------------------------------
// Events layer returns no pins while counties report customers out.
const noPins = parseAlliantSnapshot({ events: [], counties: liveCounties, eventsError: null, countiesError: null }, ia, ingestedAt, observed);
assert.deepEqual(noPins.outages.map((o) => [o.source_outage_id, o.customers_affected, o.municipality]), [
  ['county-des-moines', 3, 'Des Moines County'],
  ['county-dubuque', 1, 'Dubuque County'],
]);
assert.ok(noPins.outages.every((o) => o.location && o.metadata?.placement === 'county_fallback'));
assert.equal(noPins.customers_affected_reported, 4);
const noPinsWi = parseAlliantSnapshot({ events: [], counties: liveCounties, eventsError: null, countiesError: null }, wi, ingestedAt, observed);
assert.equal(noPinsWi.outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0), 2);

// Events layer unavailable -> county fallback, served still live.
const evDown = parseAlliantSnapshot({ events: null, counties: liveCounties, eventsError: 'HTTP 500', countiesError: null }, wi, ingestedAt, observed);
assert.equal(evDown.outages.length, 2);
assert.equal(evDown.customers_served, 508065);

// Pins exist for the state -> county rows are NOT added (no double counting).
assert.ok(iaRes.outages.every((o) => o.metadata?.placement === 'event_pin'));

// County layer unavailable -> baseline served, pins still split.
const ctDown = parseAlliantSnapshot({ events: liveEvents, counties: null, eventsError: null, countiesError: 'HTTP 503' }, ia, ingestedAt, observed);
assert.equal(ctDown.customers_served, ia.baseline_served);
assert.equal(ctDown.outages.length, 2);

// ---- All-clear --------------------------------------------------------------
const clearCounties = liveCounties.map((r) => ({ ...r, CUST_OUT: 0 }));
for (const cfg of [ia, wi]) {
  const clear = parseAlliantSnapshot({ events: [], counties: clearCounties, eventsError: null, countiesError: null }, cfg, ingestedAt, observed);
  assert.equal(clear.outages.length, 0);
  assert.equal(clear.customers_affected_reported, 0);
  assert.ok((clear.customers_served ?? 0) > 500_000);
}

// ---- Shared fetch: both adapters -> 1 events request + 1 county request -------
const original = globalThis.fetch;
try {
  let eventsCalls = 0;
  let countyCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(ALLIANT_EVENTS_URL)) eventsCalls++;
    else if (url.startsWith(ALLIANT_COUNTY_URL)) countyCalls++;
    else throw new Error('unexpected url ' + url);
    await new Promise((r) => setTimeout(r, 20));
    const body = url.startsWith(ALLIANT_EVENTS_URL)
      ? { features: liveEvents }
      : { features: liveCounties.map((attributes) => ({ attributes })) };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  resetAlliantCache();
  const adapters = ['us-ia-alliant', 'us-wi-alliant'].map((id) => all.find((a) => a.meta.utility_id === id)!);
  const results = await Promise.all(adapters.map((a) => a.fetch()));
  assert.equal(eventsCalls, 1, 'one events fetch per cycle');
  assert.equal(countyCalls, 1, 'one county fetch per cycle');
  assert.equal(results[0].outages.length, 2);
  assert.equal(results[1].outages.length, 2);
  await Promise.all(adapters.map((a) => a.fetch()));
  assert.equal(eventsCalls, 1, 'cached within TTL');
  assert.equal(countyCalls, 1, 'cached within TTL');

  // Both layers failing -> adapter throws (pipeline records an error).
  resetAlliantCache();
  globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch;
  await assert.rejects(new AlliantEnergyAdapter('IA').fetch());
} finally {
  globalThis.fetch = original;
  resetAlliantCache();
}

console.log('US Wave 29 Alliant Energy IA + WI tests passed');
