import assert from 'node:assert/strict';
import { normalizeAurora } from './nz-aurora.ts';
import { parseFirstlight } from './nz-firstlight.ts';

const fc = (...features: unknown[]) => ({ type: 'FeatureCollection', features });
const point = { type: 'Point', coordinates: [170.5, -45.87] };
const polygon = {
  type: 'Polygon',
  coordinates: [[[170.49, -45.88], [170.51, -45.88], [170.51, -45.86], [170.49, -45.88]]],
};
const now = '2027-01-01T19:00:00.000Z'; // 2 Jan 2027, 08:00 NZDT

const aurora = normalizeAurora({
  currentPoints: fc(
    { geometry: point, properties: { eventNumber: 1, startDateTime: '2027-01-02T07:00:00', currentAffectedCustomers: 0, groupOutages: [{ AffectedCustomers: 3 }, { AffectedCustomers: 4 }] } },
    { geometry: point, properties: { eventNumber: 2, isRestored: true } }
  ),
  currentPolygons: fc({ geometry: polygon, properties: { eventNumber: 1 } }),
  plannedPoints: fc(
    { geometry: point, properties: { eventNumber: 1, isPlanned: true } },
    { geometry: point, properties: { eventNumber: 2 } },
    { geometry: point, properties: { eventNumber: 3, isPlanned: true, startDateTime: '2027-07-02T09:00:00', endDateTime: '2027-07-02T12:00:00', currentAffectedCustomers: '< 5' } }
  ),
  plannedPolygons: null,
}, now);
assert.deepEqual(aurora.map((o) => o.source_outage_id), ['1', '3']);
assert.equal(aurora[0].outage_type, 'unplanned');
assert.equal(aurora[0].customers_affected, 7);
assert.equal(aurora[0].polygon?.type, 'Polygon');
assert.equal(aurora[0].start_time, '2027-01-01T18:00:00.000Z');
assert.equal(aurora[1].outage_type, 'planned');
assert.equal(aurora[1].start_time, '2027-07-01T21:00:00.000Z');

const row = (status: string, ref: string, date: string, duration: string, area: string, notice = 'Scheduled') =>
  '<tr class="outage-table-row" data-region="Gisborne"><td>' +
  [status, ref, date, duration, area, '5', 'Fault', notice, '-'].join('</td><td>') + '</tr>';
const html = '<table><thead><tr><th>Status</th><th>Ref</th><th>Date</th><th>Duration</th><th>Affected Area</th><th>Customers</th><th>Reason</th><th>Notice</th><th>Alternative Date</th></tr></thead><tbody>' +
  row('Unplanned', '1', 'Sat, 2 Jan 2027', '1:00 AM - 12:00 PM', 'Taumata Rd') +
  row('Unplanned', '2', 'Sat, 2 Jan 2027', '1:00 AM - 7:00 AM', 'Ruatoria') +
  row('Unplanned', '3', 'Sat, 2 Jan 2027', '10:00 AM - 11:00 AM', 'Ruatoria') +
  row('Planned', '4', 'Fri, 2 Jul 2027', '11:00 PM - 1:00 AM', 'Ruatoria') +
  row('Planned', '5', 'Fri, 8 Jan 2027', '9:00 AM - 11:00 AM', 'Wairoa', 'Cancelled - not using alt date') +
  row('Planned', '', 'Thu, 1 Jan 1970', '12:00 AM - 12:00 AM', '') +
  '</tbody></table>';
const firstlight = parseFirstlight(html, now);
assert.deepEqual(firstlight.map((o) => o.source_outage_id), ['1', '4']);
assert.equal(firstlight[0].start_time, '2027-01-01T12:00:00.000Z');
assert.equal(firstlight[0].metadata?.location_precision, 'region');
assert.equal(firstlight[1].metadata?.location_precision, 'locality');
assert.equal(firstlight[1].start_time, '2027-07-02T11:00:00.000Z');
assert.equal(firstlight[1].etr, '2027-07-02T13:00:00.000Z');
assert.throws(() => parseFirstlight('<html>unavailable</html>', now));

console.log('nz-1 selftest passed');
