import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import {
  NorthWesternEnergyAdapter, ClarkPublicUtilitiesAdapter, MadisonGasElectricAdapter,
  Wave24PointArcGisAdapter, ClevelandPublicPowerAdapter, CorridorEnergyAdapter,
  CLEVELAND_WEBMAP, CLEVELAND_LAYER,
} from './us-wave24.ts';

const expected: [string, string, string, number][] = [
  ['us-mt-northwestern', 'MT', '12825', 434706],
  ['us-sd-northwestern', 'SD', '13809', 65359],
  ['us-wa-clarkcountypud', 'WA', '3660', 241000],
  ['us-wi-madisongas', 'WI', '11479', 176157],
  ['us-oh-cleveland', 'OH', '3762', 73666],
  ['us-wa-chelancountypud', 'WA', '3413', 50000],
  ['us-mn-crowwing', 'MN', '4577', 48024],
  ['us-nm-jemezmountains', 'NM', '9699', 39581],
  ['us-wi-sunprairie', 'WI', '18312', 36600],
  ['us-ia-corridor', 'IA', '11053', 34733],
  ['us-in-anderson', 'IN', '636', 34510],
];
const all = getAllAdapters();
for (const [id, st, eia, customers] of expected) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, 'US-' + st);
  assert.ok(matches[0].meta.bbox, id);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], customers);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, 'US-' + st), id);
  assert.ok(getRegionCoverage({ regions: ['US-' + st] })[0].covered_utilities.includes(matches[0].meta.utility_name), id);
}

const now = '2026-12-28T18:00:00.000Z';
const mt = { EVENTID: '1', EVENT_STATUS: 'PENDING', NUM_CUST: 5, XCOORD: -111.0, YCOORD: 46.0, LOCAL_OFF_DTS: '12/28/2026 10:00AM MT', planned_yn: 'N' };
const sd = { EVENTID: '2', EVENT_STATUS: 'ENROUTE', NUM_CUST: 7, XCOORD: -98.5, YCOORD: 45.4, LOCAL_OFF_DTS: '12/28/2026 11:00AM CT', planned_yn: 'Y' };
const nw = { d: JSON.stringify([
  mt, sd, mt,
  { ...mt, EVENTID: '3', EVENT_STATUS: 'ARCHIVED' },
  { ...mt, EVENTID: '4', NUM_CUST: 0 },
  { ...mt, EVENTID: '5', planned_yn: 'Y', LOCAL_OFF_DTS: '12/29/2026 10:00AM MT' },
]) };
const mtr = new NorthWesternEnergyAdapter('MT').parse(nw, now);
const sdr = new NorthWesternEnergyAdapter('SD').parse(nw, now);
assert.deepEqual(mtr.outages.map((o) => o.source_outage_id), ['1']);
assert.deepEqual(sdr.outages.map((o) => o.source_outage_id), ['2']);
assert.equal(mtr.outages[0].start_time, '2026-12-28T17:00:00.000Z');
assert.equal(sdr.outages[0].start_time, '2026-12-28T17:00:00.000Z');
assert.equal(sdr.outages[0].outage_type, 'planned');

const clark = new ClarkPublicUtilitiesAdapter();
const cr = clark.parse('gksUpdateOutageData(' + JSON.stringify({
  ok: true, result: { generated: now, totalAffectedCustomerCount: 3,
    openOutages: [{ lat: 45.65, lon: -122.6, affectedCustomerCount: 3, reported: '2026-12-28T09:00:00-08:00' }] },
}) + ');', now);
assert.equal(cr.outages.length, 1);
assert.equal(cr.outages[0].start_time, '2026-12-28T17:00:00.000Z');
assert.throws(() => clark.parse('<html>error</html>'));
assert.throws(() => clark.parse('gksUpdateOutageData({"ok":false});'));

const mge = new MadisonGasElectricAdapter();
const mr = mge.parse({ status_code: 200, result: { Data: {
  listOutageResultSetTwo: [
    { Outageid: 1, OutageLatitude: 43.08, OutageLongitude: -89.35, CustomerAffected: 4, OutageStatus: 'D' },
    { Outageid: 2, OutageLatitude: 43.08, OutageLongitude: -89.35, CustomerAffected: 9, ServiceType: 'Gas' },
  ],
  listTotalOutage: [{ TotalCusomerServed: 176157, LastUpdated: '2026-12-28T11:52:17.11' }],
} } }, now);
assert.deepEqual(mr.outages.map((o) => o.customers_affected), [4]);
assert.throws(() => mge.parse({ status_code: 500 }));

const feature = (properties: Record<string, unknown>, lng: number, lat: number) =>
  ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lng, lat] } });
const chelan = new Wave24PointArcGisAdapter('chelan').parse([
  feature({ OutageID: 'a', AffectedCustomers: 12, Status: 'Active', StartTime: Date.parse(now) }, -120.3, 47.42),
  feature({ OutageID: 'b', AffectedCustomers: 12, Status: 'Restored' }, -120.3, 47.42),
], now);
assert.equal(chelan.outages.length, 1);
const sun = new Wave24PointArcGisAdapter('sunprairie').parse([
  feature({ OBJECTID: 1, NumberOfUnresolvedOutageCustomers: 8, OutageReason: 'Equipment' }, -89.22, 43.18),
  feature({ OBJECTID: 2, NumberOfUnresolvedOutageCustomers: 8, OutageReason: 'Water main break' }, -89.22, 43.18),
  feature({ OBJECTID: 3, NumberOfUnresolvedOutageCustomers: 8, ServiceType: 'Water' }, -89.22, 43.18),
], now);
assert.deepEqual(sun.outages.map((o) => o.source_outage_id), ['1']);

const corridor = new CorridorEnergyAdapter();
const page = (total: number) => '<h1>Corridor Energy Cooperative</h1><table id="outagestats"><tbody>' +
  '<tr><td>Linn</td><td>12</td><td>15,501</td></tr>' +
  '<tr><td>Johnson</td><td>0</td><td>18,447</td></tr></tbody>' +
  '<tfoot><tr><td>Totals:</td><td>' + total + '</td><td>33,948</td></tr></tfoot></table>' +
  '<div>Last Updated: Mon Dec 28 2026 11:51 AM</div>';
const cor = corridor.parse(page(12), now);
assert.equal(cor.outages.length, 1);
assert.equal(cor.customers_affected_reported, 12);
assert.equal(cor.customers_served, 33948);
assert.equal(cor.source_updated_at, '2026-12-28T17:51:00.000Z');
assert.throws(() => corridor.parse(page(13), now));
assert.throws(() => corridor.parse('<html>maintenance</html>'));

const original = globalThis.fetch;
let mode: 'hidden' | 'active' | 'unfiltered' | 'error' = 'hidden';
let layerQueries = 0;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === CLEVELAND_WEBMAP) {
    return Response.json({ operationalLayers: [
      { url: CLEVELAND_LAYER, visibility: mode !== 'hidden',
        layerDefinition: { definitionExpression: mode === 'unfiltered' ? null : "FEEDER_ID1 IN ('101M')" } },
      { title: 'Outage Banner', visibility: true, featureCollection: { layers: [
        { featureSet: { features: [{ symbol: { text: 'No Widespread Outages Reported' } }] } },
      ] } },
    ] });
  }
  if (url.startsWith(CLEVELAND_LAYER + '/query')) {
    layerQueries++;
    assert.equal(new URL(url).searchParams.get('where'), "FEEDER_ID1 IN ('101M')");
    if (mode === 'error') return Response.json({ error: { code: 500 } });
    return Response.json({ type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { FEEDER_ID1: '101M', COUNT_: 20 },
      geometry: { type: 'Polygon', coordinates: [[[-81.7, 41.5], [-81.69, 41.5], [-81.69, 41.51], [-81.7, 41.5]]] },
    }] });
  }
  throw new Error('Unexpected network request: ' + url);
}) as typeof fetch;
try {
  const cpp = new ClevelandPublicPowerAdapter();
  assert.equal((await cpp.fetch()).outages.length, 0);
  assert.equal(layerQueries, 0);
  mode = 'active';
  assert.equal((await cpp.fetch()).customers_affected_reported, 20);
  mode = 'unfiltered';
  await assert.rejects(() => cpp.fetch());
  mode = 'error';
  await assert.rejects(() => cpp.fetch());
} finally {
  globalThis.fetch = original;
}
console.log('US Wave 24 registration and adapter tests passed');
