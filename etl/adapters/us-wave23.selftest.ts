import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { runOutageEtl } from '../pipeline.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility, OdinAdapter } from './odin.ts';
import { FrenchBroadAdapter, frenchBroadTime, parseFrenchBroadXml } from './us-nc-frenchbroad.ts';
import { resolveOgeRegion } from './us-ok-oge.ts';

const expected: [string, string, string, number][] = [
  ['us-oh-southcentral', 'US-OH', '18085', 128539],
  ['us-ga-amicalolaemc', 'US-GA', '562', 58352],
  ['us-nc-peedee', 'US-NC', '14717', 22187],
  ['us-tx-georgetownsystems', 'US-TX', '7129', 36723],
  ['us-nc-frenchbroad', 'US-NC', '6784', 40501],
];
const all = getAllAdapters();
for (const [id, region, eia, customers] of expected) {
  const matches = all.filter((a) => a.meta.utility_id === id);
  assert.equal(matches.length, 1, id);
  assert.equal(matches[0].meta.region, region);
  assert.ok(matches[0].meta.bbox, id);
  assert.equal(CUSTOMERS_TRACKED_BASELINE[id], customers);
  assert.equal(getOdinCoveredEiaIds().filter((x) => x === eia).length, 1, eia);
  assert.equal(getOdinDirectUtility(eia, region), id);
  assert.ok(getRegionCoverage({ regions: [region] })[0].covered_utilities.includes(matches[0].meta.utility_name));
}
assert.equal(getOdinDirectUtility('14557', 'US-SC'), 'us-sc-mpd');
assert.equal(getOdinDirectUtility('7128', 'US-SC'), 'us-sc-georgetown');

const marker = '<marker id="YANCEY" lat="35.957" lng="-82.495" outagestart="2026-12-28 10:25:55 AM"/>';
const fixture = '<?xml version="1.0" encoding="UTF-8"?><markers>' +
  marker + marker +
  "<marker id='COCKE' lat='35.950' lng='-83.100' outagestart='2026-07-01 12:00:00 AM'></marker>" +
  '<!-- <marker id="MADISON"/> --></markers>';
const parsed = parseFrenchBroadXml(fixture, '2026-12-28T17:45:00.000Z', 'Mon, 28 Dec 2026 17:44:02 GMT');
assert.equal(parsed.outages.length, 3);
assert.equal(new Set(parsed.outages.map((o) => o.id)).size, 3);
assert.equal(parsed.customers_affected_reported, 3);
assert.equal(parsed.outages[0].start_time, '2026-12-28T15:25:55.000Z');
assert.equal(parsed.outages[0].area, 'Yancey County');
assert.equal(parsed.outages[2].region, 'US-TN');
assert.equal(parsed.outages[2].start_time, '2026-07-01T04:00:00.000Z');
assert.equal(parsed.source_updated_at, '2026-12-28T17:44:02.000Z');
assert.equal(frenchBroadTime('2026-12-28 12:03:57 PM'), '2026-12-28T17:03:57.000Z');
assert.equal(frenchBroadTime('2026-02-30 10:00:00 AM'), null);
assert.equal(parseFrenchBroadXml('<markers/>').outages.length, 0);
assert.equal(parseFrenchBroadXml('<markers> </markers>').outages.length, 0);
for (const bad of [
  '',
  '<html><body>challenge</body></html>',
  '<markers>' + marker,
  '<markers><marker id="YANCEY" lat="35.9"></markers>',
  '<markers><marker id="YANCEY" lat="" lng="-82.5"/></markers>',
  '<markers><marker id="YANCEY" lat="-82.5" lng="35.9"/></markers>',
]) assert.throws(() => parseFrenchBroadXml(bad), bad);

assert.equal(resolveOgeRegion({ lat: 35.4676, lng: -97.5164 }), 'US-OK');
assert.equal(resolveOgeRegion({ lat: 35.3859, lng: -94.3985 }), 'US-AR');
assert.equal(resolveOgeRegion({ lat: 35.30794, lng: -94.04333 }), 'US-AR');
assert.equal(resolveOgeRegion({ lat: 35.4, lng: -94.55 }), 'US-OK');
assert.equal(resolveOgeRegion(null), 'US-OK');

const originalFetch = globalThis.fetch;
let frenchMode: 'ok' | 'challenge' | 'forbidden' = 'ok';
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === 'www.frenchbroademc.com') {
    assert.equal(url.pathname, '/outagefile1.xml');
    assert.ok(Number(url.searchParams.get('rnd')) > 0);
    if (frenchMode === 'challenge') return new Response('<html>challenge</html>', { status: 202 });
    if (frenchMode === 'forbidden') return new Response('forbidden', { status: 403 });
    return new Response(fixture, { status: 200 });
  }
  if (url.hostname === 'electricoutage.georgetown.org') {
    if (url.pathname.endsWith('/plannedOutages.json')) {
      return Response.json([
        { assessmentID: 'expired', expiresOn: '2020-01-01T00:00:00Z', assessmentPoint: { lat: 30.63, lng: -97.67 }, customersAffected: 19 },
        { assessmentID: 'future', expiresOn: '2099-01-01T00:00:00Z', assessmentPoint: { lat: 30.64, lng: -97.68 }, customersAffected: 2 },
      ]);
    }
    if (url.pathname.endsWith('/outages.json')) return Response.json([]);
    return Response.json({ customersOutNow: 0, customersServed: 36724, updateTime: '2026-12-28T11:45:05-06:00' });
  }
  if (url.href.includes('odin-real-time-outages-county')) {
    return Response.json({
      total_count: 1,
      results: [{
        name: 'FRENCH BROAD ELEC MEMBER CORP,6784',
        state: 'North Carolina',
        county: 'Yancey',
        communitydescriptor: '00001',
        metersaffected: 4,
        cause: null,
        causekind: null,
        reportedstarttime: '2026-12-28T16:00:00Z',
        estimatedrestorationtime: null,
        statuskind: null,
        centroid: null,
        geo_point_2d: null,
      }],
    });
  }
  throw new Error('Unexpected network request in test: ' + url.href);
}) as typeof fetch;

try {
  const french = new FrenchBroadAdapter();
  const odin = new OdinAdapter();
  const success = await runOutageEtl({ adapters: [odin, french] });
  assert.equal(success.outages.filter((o) => o.utility_id === 'us-nc-frenchbroad').length, 3);
  assert.equal(success.outages.filter((o) => o.source_platform === 'ornl-odin').length, 0);

  for (const mode of ['challenge', 'forbidden'] as const) {
    frenchMode = mode;
    const failed = await runOutageEtl({ adapters: [odin, french] });
    assert.equal(failed.utilities.find((u) => u.utility_id === 'us-nc-frenchbroad')?.status, 'error');
    assert.equal(failed.outages.filter((o) => o.source_platform === 'ornl-odin').length, 1);
  }

  const georgetown = await all.find((a) => a.meta.utility_id === 'us-tx-georgetownsystems')!.fetch();
  assert.deepEqual(georgetown.outages.map((o) => o.source_outage_id), ['planned-future']);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('US Wave 23 registration, French Broad XML, Milsoft expiry, OG&E, and ODIN fallback tests passed');
