// Run: npx tsx etl/adapters/au-jemena.selftest.ts
// Offline checks for the Jemena planned-outages table adapter (AU-1).
import assert from 'node:assert/strict';
import {
  AuJemenaAdapter,
  normalizeJemenaPlanned,
  parseWindow,
  placeSuburb,
  referenceDate,
  resolveDate,
} from './au-jemena.ts';

const meta = new AuJemenaAdapter().meta;
assert.equal(meta.utility_id, 'au-jemena');

// Year inference from LastUpdatedTime: January dates seen in late December belong to next year.
const refDec = referenceDate('2026-12-30T08:50:23.5030000+11:00');
assert.deepEqual(refDec, { y: 2026, m: 12, d: 30 });
assert.equal(resolveDate('13-Jan', refDec), '2027-01-13');
assert.equal(resolveDate('28-Dec', refDec), '2026-12-28');
const refJan = referenceDate('2027-01-05T10:00:00+11:00');
assert.equal(resolveDate('30-Dec', refJan), '2026-12-30');
assert.equal(resolveDate('bad', refDec), null);

assert.deepEqual(parseWindow('0830-1530'), { start: '08:30', end: '15:30', overnight: false });
assert.deepEqual(parseWindow('2300-0400'), { start: '23:00', end: '04:00', overnight: true });
assert.equal(parseWindow('8:30-15:30'), null);

// Suburb placement is restricted to Victoria; Brooklyn resolves to the Melbourne suburb.
const brooklyn = placeSuburb('BROOKLYN');
assert.ok(brooklyn && brooklyn.point.lat < -37.7 && brooklyn.point.lat > -37.9 && brooklyn.point.lng > 144.8);
assert.equal(placeSuburb('NOWHERE SPRINGS XYZ'), null);

const payload = {
  Outages: [
    { Suburb: 'ASCOT VALE', Street: 'ADELAIDE ST', Date: '13-Jan', Day: 'Wednesday', Time: '0830-1530', Status: 'Scheduled' },
    { Suburb: 'ASCOT VALE', Street: 'ORMOND RD', Date: '13-Jan', Day: 'Wednesday', Time: '0830-1530', Status: 'Scheduled' },
    { Suburb: 'ASCOT VALE', Street: 'ORMOND RD', Date: '13-Jan', Day: 'Wednesday', Time: '0830-1530', Status: 'Scheduled' },
    { Suburb: 'BROOKLYN', Street: 'MILLERS RD', Date: '12-Jan', Day: 'Tuesday', Time: '2300-0400', Status: 'Scheduled' },
    { Suburb: 'COBURG', Street: 'BELL ST', Date: '13-Jan', Day: 'Wednesday', Time: '0800-1730', Status: 'Cancelled' },
    { Suburb: 'NOWHERE SPRINGS XYZ', Street: 'X ST', Date: '13-Jan', Day: 'Wednesday', Time: '0800-1730', Status: 'Scheduled' },
    { Suburb: 'COBURG', Street: 'BELL ST', Date: '??', Day: 'Wednesday', Time: '0800-1730', Status: 'Scheduled' },
  ],
  LastUpdatedTime: '2026-12-30T08:50:23.5030000+11:00',
};
const { outages, droppedUnplaced, droppedInvalid } = normalizeJemenaPlanned(payload, meta, '2026-12-30T21:00:00.000Z');
assert.equal(outages.length, 3);
assert.equal(droppedUnplaced, 1);
assert.equal(droppedInvalid, 1);

const ascot = outages.find((o) => o.municipality === 'Ascot Vale')!;
assert.equal(ascot.area, 'Adelaide St, Ormond Rd');
assert.equal(ascot.outage_type, 'planned');
assert.equal(ascot.customers_affected, null);
// 13 Jan 2027 08:30 AEDT (UTC+11) = 12 Jan 21:30 UTC
assert.equal(ascot.start_time, '2027-01-12T21:30:00.000Z');
assert.equal(ascot.metadata?.planned_end, '2027-01-13T04:30:00.000Z');
assert.equal(ascot.source_updated_at, '2026-12-29T21:50:23.503Z');
assert.ok(ascot.location && ascot.location.lat < -37.7 && ascot.location.lng > 144.85);

const overnight = outages.find((o) => o.municipality === 'Brooklyn')!;
assert.equal(overnight.start_time, '2027-01-12T12:00:00.000Z');
assert.equal(overnight.metadata?.planned_end, '2027-01-12T17:00:00.000Z');

const cancelled = outages.find((o) => o.municipality === 'Coburg')!;
assert.equal(cancelled.crew_status_raw, 'Cancelled');

// Stable ids across runs.
const again = normalizeJemenaPlanned(payload, meta, '2026-12-30T22:00:00.000Z').outages;
assert.deepEqual(again.map((o) => o.id), outages.map((o) => o.id));

assert.throws(() => normalizeJemenaPlanned({}, meta, '2026-12-30T21:00:00.000Z'));

console.log('au-jemena selftest: ok');
