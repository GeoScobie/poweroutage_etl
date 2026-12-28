import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage } from '../registry/index.ts';
import { CUSTOMERS_TRACKED_BASELINE } from '../registry/customers-tracked.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility } from './odin.ts';
import { KootenaiElectricAdapter, parseKootenaiTime } from './us-id-kootenai.ts';

const expected: [string, string, string, number][] = [
  ['us-ia-ames', 'IA', '554', 27823],
  ['us-id-kootenai', 'ID', '10454', 27690],
  ['us-mo-platteclay', 'MO', '15138', 25707],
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

const now = Date.parse('2026-12-28T18:20:00Z');
const props = {
  BI_OUTG: '356316',
  BI_ETR_DT_TM: ' 9:30AM Tue Dec 29',
  BI_OFF_DT_TM: ' 8:00AM Tue Dec 29',
  MEMBERSOUT: '6',
  OI_STATUS_CD: 'N',
  BI_CREW_ASSIGNED: '',
  _timestamp: '10:15AM Mon Dec 28',
};
const point = (p: Record<string, unknown>, coordinates = [-116.7864330426, 47.811425611]) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties: p,
});
const collection = (features: unknown[]) => ({ type: 'FeatureCollection', features });
const current = { ...props, BI_OUTG: '100', OI_STATUS_CD: 'V', BI_OFF_DT_TM: ' 9:00AM Mon Dec 28', MEMBERSOUT: '3' };
const points = collection([
  { type: 'Feature', geometry: null, properties: { RECORD_COUNT: '0' } },
  point(props),
  point(current),
  point(current),
  point({ ...current, BI_OUTG: '101' }, [-100, 40]),
  point({ ...current, BI_OUTG: '102', MEMBERSOUT: '0' }),
]);
const areas = collection([{
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [[[-116.787, 47.811], [-116.786, 47.811], [-116.786, 47.812], [-116.787, 47.811]]] },
  properties: { ...current, gs_outg: 100 },
}]);

const k = new KootenaiElectricAdapter();
const r = k.parse(points, areas, now);
assert.deepEqual(r.outages.map((o) => o.source_outage_id), ['100']);
assert.equal(r.customers_affected_reported, 3);
assert.equal(r.outages[0].outage_type, 'unplanned');
assert.equal(r.outages[0].start_time, '2026-12-28T17:00:00.000Z');
assert.ok(r.outages[0].polygon);

const later = k.parse(collection([point(props)]), null, Date.parse('2026-12-29T16:30:00Z'));
assert.equal(later.outages.length, 1);
assert.equal(later.outages[0].outage_type, 'planned');
assert.equal(later.customers_affected_reported, 6);

assert.equal(parseKootenaiTime('12:30AM Fri Jan 1', Date.parse('2026-12-31T20:00:00Z')), '2027-01-01T08:30:00.000Z');
assert.equal(parseKootenaiTime('pending', now), null);
assert.equal(k.parse(collection([]), null, now).outages.length, 0);
assert.throws(() => k.parse({ error: 'bad' }, null, now));
console.log('US Wave 25 registration and adapter tests passed');
