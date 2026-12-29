import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runOutageEtl } from '../pipeline.ts';
import type { NormalizedOutage, OutageAdapter } from '../types.ts';
import {
  evaluateOutageStatus,
  normalizeOutageStatuses,
  reliableEpoch,
} from './outage-status.ts';

const now = Date.parse('2026-12-29T12:00:00.000Z');
const base = (extra: Partial<NormalizedOutage> = {}): NormalizedOutage => ({
  id: 'u:1',
  source_outage_id: '1',
  utility_id: 'u',
  utility_name: 'Utility',
  source_platform: 'test',
  country: 'US',
  region: 'US-TX',
  municipality: null,
  area: null,
  outage_type: 'unplanned',
  customers_affected: 5,
  customers_affected_masked: false,
  cause_category: 'unknown',
  cause_raw: null,
  crew_status: 'unknown',
  crew_status_raw: null,
  start_time: null,
  etr: null,
  source_updated_at: null,
  ingested_at: '2026-12-29T11:59:00.000Z',
  location: null,
  polygon: null,
  ...extra,
});
const reason = (o: NormalizedOutage) => evaluateOutageStatus(o, now).reason ?? null;
const kept = (o: NormalizedOutage) => evaluateOutageStatus(o, now).outage;

// 1. Terminal statuses: cancelled / completed family, case/whitespace tolerant.
for (const s of ['Cancelled', ' canceled ', 'CANCELLED', 'Planned-Cancelled']) {
  assert.equal(reason(base({ crew_status_raw: s })), 'cancelled', s);
}
for (const s of [
  'Completed', 'complete', 'Restored', 'Resolved', 'CLOSED', 'Power Restored',
  'Service restored.',
  // Verified non-English labels from adapter code / live data
  'Finalizado', 'Cerrado', 'ERLEDIGT', 'Encerrado', 'Concluído',
]) {
  assert.equal(reason(base({ crew_status_raw: s })), 'completed', s);
}
// Narrative statuses and partial restoration stay active.
for (const s of [
  'Partially Restored',
  'Restoring power',
  'Restoration in Progress',
  'We’ve restored power to some of the customers affected by the power cut and we are continuing to work on getting the power back to the remaining customers as quickly as possible.',
  'Repairs are underway. Line crews are actively working on the electric system and doing everything they can to restore power safely and quickly. We apologize for the continued interruption and appreciate your patience while repairs are completed.',
  'Cleared',
  'Unresolved',
  '復旧作業中',
  'In Progress',
  'Pre-Arranged',
]) {
  assert.equal(reason(base({ crew_status_raw: s })), null, s);
}
// Orion NZ marks scheduled planned jobs CLOSED: not terminal (future rule still applies).
assert.equal(
  reason(base({ source_platform: 'nz-orion', outage_type: 'planned', crew_status_raw: 'CLOSED' })),
  null
);
assert.equal(
  reason(base({ source_platform: 'nz-orion', outage_type: 'unplanned', crew_status_raw: 'CLOSED' })),
  'completed'
);
assert.equal(
  reason(base({ source_platform: 'nz-orion', outage_type: 'planned', crew_status_raw: 'CLOSED', start_time: '2027-01-25T02:00:00.000Z' })),
  'future_planned'
);
// AusNet cancellation encoded in the incident type.
assert.equal(
  reason(base({ outage_type: 'planned', crew_status_raw: 'In Progress', metadata: { ausnet_type: 'Planned-CANCELLED' } })),
  'cancelled'
);

// 2. Missing fields pass through unchanged.
const bare = base();
assert.equal(kept(bare), bare);
const noTimes = base({ outage_type: 'planned', crew_status_raw: 'Scheduled' });
assert.equal(kept(noTimes), noTimes);

// 3. Future / ended planned with timezone handling.
assert.equal(reliableEpoch('2026-12-29T12:00:00'), null, 'naive timestamps are not reliable');
assert.equal(reliableEpoch('2026-12-29 12:00PM'), null);
assert.equal(reliableEpoch('2026-12-29T13:00:00+01:00'), now);
assert.equal(reason(base({ outage_type: 'planned', start_time: '2026-12-29T12:00:01.000Z' })), 'future_planned');
assert.equal(reason(base({ outage_type: 'planned', start_time: '2026-12-29T12:00:00.000Z' })), null);
assert.equal(reason(base({ outage_type: 'planned', start_time: '2026-12-29T23:00:00+10:00' })), 'future_planned');
assert.equal(reason(base({ outage_type: 'planned', start_time: '2026-12-29T13:00:00' })), null, 'naive start ignored');
assert.equal(reason(base({ outage_type: 'unplanned', start_time: '2026-12-30T12:00:00.000Z' })), null, 'unplanned future start kept');
// Generic ETR in the past is not a reliable planned end.
assert.equal(reason(base({ outage_type: 'planned', etr: '2026-12-29T10:00:00.000Z' })), null);
assert.equal(
  reason(base({ outage_type: 'planned', metadata: { planned_end: '2026-12-29T11:00:00.000Z' } })),
  'ended_planned'
);
assert.equal(
  reason(base({ outage_type: 'planned', crew_status_raw: 'In Progress', metadata: { planned_end: '2026-12-29T11:00:00.000Z' } })),
  null
);
assert.equal(
  reason(base({ outage_type: 'planned', crew_status_raw: 'Delayed', metadata: { ausnet_planned_end: '2026-12-29T11:00:00.000Z' } })),
  null
);
// AusNet legacy cache without the metadata key falls back to etr (PR #72 parity).
assert.equal(
  reason(base({ utility_id: 'au-ausnet', outage_type: 'planned', etr: '2026-12-29T11:00:00.000Z', metadata: { ausnet_type: 'Planned' } })),
  null,
  'metadata key present but null: no fallback'
);
assert.equal(
  reason(base({ utility_id: 'au-ausnet', outage_type: 'planned', crew_status_raw: 'Pre-Arranged', etr: '2026-12-29T11:00:00.000Z' })),
  'ended_planned'
);
assert.equal(
  reason(base({ utility_id: 'other', outage_type: 'planned', etr: '2026-12-29T11:00:00.000Z' })),
  null,
  'non-AusNet generic etr is not used as planned end'
);

// 4. Emergency / unplanned statuses reclassify planned rows.
const emergency = kept(base({ outage_type: 'planned', crew_status_raw: ' Emergency Repair ', cause_category: 'planned_maintenance' }));
assert.equal(emergency?.outage_type, 'unplanned');
assert.notEqual(emergency?.cause_category, 'planned_maintenance');
assert.equal(kept(base({ outage_type: 'planned', crew_status_raw: 'Unplanned' }))?.outage_type, 'unplanned');
assert.equal(
  kept(base({ outage_type: 'planned', crew_status_raw: 'Emergency Repair', start_time: '2027-01-01T00:00:00.000Z' }))?.outage_type,
  'unplanned',
  'emergency repair is active even with a future planned start'
);
// Cause text alone does not reclassify (e.g. ENMAX cause "Emergency Repair" on scheduled work).
assert.equal(kept(base({ outage_type: 'planned', cause_raw: 'Emergency Repair' }))?.outage_type, 'planned');
assert.equal(
  kept(base({ outage_type: 'planned', crew_status_raw: 'Pre-Arranged', metadata: { ausnet_type: 'Unplanned' } }))?.outage_type,
  'unplanned'
);

// Stats + upcoming counts.
const summary = normalizeOutageStatuses([
  base({ id: 'a', outage_type: 'planned', start_time: '2026-12-30T00:00:00.000Z', customers_affected: 7 }),
  base({ id: 'b', crew_status_raw: 'Cancelled', customers_affected: 3 }),
  base({ id: 'c' }),
], now);
assert.deepEqual(summary.outages.map((o) => o.id), ['c']);
assert.equal(summary.stats.upcoming_planned_outages, 1);
assert.equal(summary.stats.upcoming_planned_customers, 7);
assert.equal(summary.stats.cancelled, 1);
// Idempotent.
assert.deepEqual(normalizeOutageStatuses(summary.outages, now).outages, summary.outages);

// 5. Pipeline: fresh extraction + carried-forward replay for a non-AusNet utility.
const realNow = Date.now;
let clock = now;
Date.now = () => clock;
const dir = await mkdtemp(path.join(tmpdir(), 'outage-status-'));
try {
  const meta = {
    utility_id: 'test-generic', utility_name: 'Generic', country: 'NZ', region: 'NZ-ALL',
    source_platform: 'test',
  };
  const rows = [
    base({ id: 'g:keep', utility_id: 'test-generic', customers_affected: 4 }),
    base({ id: 'g:cancel', utility_id: 'test-generic', crew_status_raw: 'Cancelled', customers_affected: 10 }),
    base({ id: 'g:done', utility_id: 'test-generic', crew_status_raw: 'Restored', customers_affected: 10 }),
    base({ id: 'g:soon', utility_id: 'test-generic', outage_type: 'planned', start_time: '2026-12-29T12:30:00.000Z', customers_affected: 6 }),
  ];
  const ok: OutageAdapter = {
    meta,
    fetch: async () => ({
      source_updated_at: null, customers_served: 100, customers_affected_reported: 30,
      outages_reported: 4, outages: rows,
    }),
  };
  const first = await runOutageEtl({ adapters: [ok], carryForwardDir: dir });
  assert.deepEqual(first.outages.map((o) => o.id), ['g:keep']);
  assert.equal(first.utilities[0].customers_affected_reported, 4);
  assert.equal(first.utilities[0].upcoming_planned_outages, 1);
  assert.equal(first.utilities[0].upcoming_planned_customers, 6);
  assert.equal(first.by_utility[0].customers_out, 4);
  const cached = JSON.parse(await readFile(path.join(dir, 'test-generic.json'), 'utf8'));
  assert.equal(cached.outages.length, 4, 'cache stores raw rows');

  const failing: OutageAdapter = { meta, fetch: async () => { throw new Error('down'); } };
  clock = now + 45 * 60 * 1000; // 12:45Z: the 12:30Z planned outage has begun
  const replay = await runOutageEtl({ adapters: [failing], carryForwardDir: dir, carryForwardMaxAgeMs: 60 * 60 * 1000 });
  assert.equal(replay.utilities[0].status, 'partial');
  assert.deepEqual(replay.outages.map((o) => o.id).sort(), ['g:keep', 'g:soon']);
  assert.equal(replay.utilities[0].customers_affected_reported, 10);
  assert.equal(replay.utilities[0].upcoming_planned_outages, undefined);

  const unplannedOnly = await runOutageEtl({ adapters: [failing], carryForwardDir: dir, carryForwardMaxAgeMs: 60 * 60 * 1000, includePlanned: false });
  assert.deepEqual(unplannedOnly.outages.map((o) => o.id), ['g:keep']);
  await writeFile(path.join(dir, 'noop'), '');
} finally {
  Date.now = realNow;
  await rm(dir, { recursive: true, force: true });
}

console.log('Pipeline-wide outage status normalization tests passed.');
