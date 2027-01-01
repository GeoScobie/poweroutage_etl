import assert from 'node:assert/strict';
import { normalizeUmea } from './se-umea-energi.ts';
import { normalizeJonkoping } from './se-jonkoping-energi.ts';
import { normalizeBorlangeKurbit } from './se-borlange-kurbit.ts';

const now = '2027-01-01T19:00:00.000Z';
const polygon = { type: 'Polygon', coordinates: [[[20.2, 63.8], [20.4, 63.8], [20.4, 63.9], [20.2, 63.8]]] };
const u = (id: number, extra: Record<string, unknown> = {}) => ({
  id, domain: 0, type: 1, state: 1, startDate: '2027-01-01T18:00:00', endDate: null,
  affectedCount: 12, message: 'Driftstörning', geoCoordinates: polygon, ...extra,
});
const umea = normalizeUmea([
  u(1),
  u(2, { state: 0 }),
  u(3, { endDate: '2027-01-01T19:00:00' }),
  u(4, { domain: 1 }),
  u(5, { domain: 2 }),
  u(6, { type: 0, state: 2, startDate: '2027-07-01T09:00:00', endDate: '2027-07-01T12:00:00', geoCoordinates: { type: 'Point', coordinates: [20.3, 63.8] } }),
  u(7, { state: 10 }),
  u(8, { state: 2, type: 0, message: 'Avbrottet påverkar samtliga dina bredbandstjänster.' }),
], now);
assert.deepEqual(umea.map((o) => o.source_outage_id), ['1', '6']);
assert.equal(umea[0].customers_affected, 12);
assert.equal(umea[0].polygon?.type, 'Polygon');
assert.equal(umea[0].outage_type, 'unplanned');
assert.equal(umea[0].start_time, '2027-01-01T17:00:00.000Z');
assert.equal(umea[1].outage_type, 'planned');
assert.equal(umea[1].start_time, '2027-07-01T07:00:00.000Z');

const j = (id: string, categoryName: string, extra: Record<string, unknown> = {}) => ({
  id, categoryName, heading: 'Avbrott', body: 'Information', showOnExternalPortal: true,
  startDateTime: '2027-01-02T08:00:00', endDateTime: '2027-01-02T10:00:00', ...extra,
});
const jon = normalizeJonkoping({
  ongoing: [j('a', 'Elnät'), j('b', 'Fjärrvärme')],
  planned: [j('c', 'Elnät'), j('d', 'Vatten'), j('e', 'Elnät', { endDateTime: '2026-12-31T10:00:00' })],
  historical: [j('f', 'Elnät')],
}, now);
assert.deepEqual(jon.map((o) => [o.source_outage_id, o.outage_type]), [['a', 'unplanned'], ['c', 'planned']]);

const k = (extra: Record<string, unknown> = {}) => ({
  snb: ['BE'], status: 'ongoing', type: 'unplanned', start: '2027-01-01 18:00:00', end: null,
  cause: 'Kabel fel', points: [[15.4, 60.48]], outlines: [{ type: 'Polygon', coordinates: [[[15.39, 60.47], [15.41, 60.47], [15.41, 60.49], [15.39, 60.47]]] }],
  ...extra,
});
const kurbit = normalizeBorlangeKurbit({
  timestamp: '2027-01-01 20:00:00.123456',
  events: [
    k(),
    k({ status: 'ended' }),
    k({ snb: ['FEV'] }),
    k({ status: 'pending', type: 'planned', start: '2027-01-03 08:00:00' }),
    k({ category: 'Bredband' }),
    null,
  ],
}, now);
assert.equal(kurbit.outages.length, 2);
assert.deepEqual(kurbit.outages[0].location, { lat: 60.48, lng: 15.4 });
assert.equal(kurbit.outages[0].polygon?.type, 'Polygon');
assert.equal(kurbit.outages[1].outage_type, 'planned');
assert.equal(normalizeBorlangeKurbit({ timestamp: '2027-01-01 20:00:00', events: [] }, now).outages.length, 0);
assert.throws(() => normalizeBorlangeKurbit({ events: [{ unexpected: true }] }, now));
assert.throws(() => normalizeUmea({}, now));

console.log('eu-5 selftest passed');
