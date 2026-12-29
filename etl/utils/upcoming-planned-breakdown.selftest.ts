import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runOutageEtl } from '../pipeline.ts';
import type { NormalizedOutage, OutageAdapter } from '../types.ts';
import { serializeJson, serializeSummary } from '../sinks/writers.ts';

const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
let seq = 0;
function outage(utility: string, extra: Partial<NormalizedOutage> = {}): NormalizedOutage {
  const id = 'test:' + ++seq;
  return {
    id,
    source_outage_id: id,
    utility_id: utility,
    utility_name: utility,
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
    ingested_at: new Date().toISOString(),
    location: null,
    polygon: null,
    ...extra,
  };
}
const upcoming = (utility: string, customers: number | null, extra: Partial<NormalizedOutage> = {}) =>
  outage(utility, { outage_type: 'planned', start_time: future, customers_affected: customers, ...extra });

function adapter(id: string, rows: NormalizedOutage[] | null, region = 'US-TX', candidates?: NormalizedOutage[]): OutageAdapter {
  return {
    meta: { utility_id: id, utility_name: id, country: 'US', region, source_platform: 'test' },
    async fetch() {
      if (rows === null) throw new Error('simulated failure');
      const all = [...rows];
      return {
        source_updated_at: null,
        customers_served: 1000,
        customers_affected_reported: all.reduce((n, o) => n + (o.customers_affected ?? 0), 0),
        outages_reported: all.length,
        outages: all,
        ...(candidates ? { odin_fallback_candidates: candidates } : {}),
      };
    },
  };
}

type Row = { utility_id: string; upcoming_planned_outages?: number; upcoming_planned_customers?: number; customers_out: number; outages_count: number };
function expectUpcoming(rows: Row[], id: string, outages?: number, customers?: number): void {
  const row = rows.find((r) => r.utility_id === id);
  assert.ok(row, 'missing row ' + id);
  if (outages === undefined) {
    assert.equal('upcoming_planned_outages' in row, false, id + ' should omit upcoming outages');
    assert.equal('upcoming_planned_customers' in row, false, id + ' should omit upcoming customers');
  } else {
    assert.equal(row.upcoming_planned_outages, outages, id + ' upcoming outages');
    assert.equal(row.upcoming_planned_customers, customers, id + ' upcoming customers');
  }
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  throw new Error('Unexpected network request in test: ' + String(input));
}) as typeof fetch;

const dir = await mkdtemp(path.join(os.tmpdir(), 'upcoming-breakdown-'));
try {
  const fplCandidate = upcoming('us-odin-6452', 100, { region: 'US-FL', metadata: { eia_id: '6452' } });
  const fplActive = outage('us-odin-6452', { region: 'US-FL', customers_affected: 20, metadata: { eia_id: '6452' } });

  const feed = await runOutageEtl({
    adapters: [
      adapter('au-ausnet', [
        outage('au-ausnet', { country: 'AU', region: 'AU-VIC' }),
        upcoming('au-ausnet', 10),
        upcoming('au-ausnet', 15),
        upcoming('au-ausnet', 99, { crew_status_raw: 'Cancelled' }),
      ], 'AU-VIC'),
      adapter('none', [outage('none')]),
      adapter('masked', [upcoming('masked', null)]),
      adapter('failed', null),
      adapter('us-ca-caloes', [
        outage('us-ca-pge', { region: 'US-CA' }),
        upcoming('us-ca-pge', 11, { region: 'US-CA' }),
        upcoming('us-ca-sce', 13, { region: 'US-CA' }),
        upcoming('us-ca-other', 17, { region: 'US-CA' }),
      ], 'US-CA'),
      adapter('us-md-pepco', [
        outage('us-md-pepco', { region: 'US-MD' }),
        upcoming('us-md-pepco', 3, { region: 'US-MD' }),
        upcoming('us-md-pepco', 4, { region: 'US-DC' }),
        upcoming('us-md-pepco', 6, { region: 'US-DC' }),
      ], 'US-MD'),
      adapter('us-fl-fpl', [upcoming('us-fl-fpl', 8, { region: 'US-FL' })], 'US-FL'),
      adapter('us-odin', [
        outage('us-odin-999999', { region: 'US-FL' }),
        upcoming('us-odin-999999', 9, { region: 'US-FL', metadata: { eia_id: '999999' } }),
      ], 'US-MULTI', [fplActive, fplCandidate]),
    ],
    carryForwardDir: dir,
  });

  for (const rows of [
    feed.by_utility,
    JSON.parse(serializeJson(feed)).by_utility as Row[],
    JSON.parse(serializeSummary(feed)).by_utility as Row[],
  ]) {
    expectUpcoming(rows, 'au-ausnet', 2, 25);
    expectUpcoming(rows, 'none');
    expectUpcoming(rows, 'masked', 1, 0);
    expectUpcoming(rows, 'failed');
    expectUpcoming(rows, 'us-ca-pge', 1, 11);
    expectUpcoming(rows, 'us-ca-sce', 1, 13);
    expectUpcoming(rows, 'us-ca-sdge');
    expectUpcoming(rows, 'us-md-pepco', 1, 3);
    expectUpcoming(rows, 'us-dc-pepco', 2, 10);
    expectUpcoming(rows, 'us-fl-fpl', 1, 8);
    expectUpcoming(rows, 'us-odin-999999', 1, 9);
    assert.equal(rows.some((r) => r.utility_id === 'us-ca-other' || r.utility_id === 'us-odin-6452'), false);
  }

  const ausnet = feed.by_utility.find((r) => r.utility_id === 'au-ausnet')!;
  assert.equal(ausnet.customers_out, 5);
  assert.equal(ausnet.outages_count, 1);
  assert.equal(feed.utilities.find((u) => u.utility_id === 'us-ca-caloes')!.upcoming_planned_outages, 3);

  for (const serialized of [serializeJson(feed), serializeSummary(feed)]) {
    assert.equal(serialized.includes('upcoming_planned_breakdown'), false);
    assert.equal(serialized.includes('replaced_by_odin'), false);
  }
  const polygonFeed = {
    ...feed,
    by_county: [{
      id: 'US:US-TX:test', country: 'US', region: 'US-TX', name: 'Test',
      area_type: 'county' as const, outages_count: 0, customers_affected: 0,
      customers_served: null, percent_out: null, utilities: [], location: null,
      polygon: { type: 'Polygon' as const, coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    }],
  };
  const parsedSummary = JSON.parse(serializeSummary(polygonFeed as unknown as typeof feed));
  assert.equal('polygon' in parsedSummary.by_county[0], false);
  assert.equal('outages' in parsedSummary, false);

  // Carry-forward keeps attribution for split rows.
  const replay = await runOutageEtl({
    adapters: [adapter('us-md-pepco', null, 'US-MD'), adapter('au-ausnet', null, 'AU-VIC')],
    carryForwardDir: dir,
  });
  expectUpcoming(replay.by_utility, 'au-ausnet', 2, 25);
  expectUpcoming(replay.by_utility, 'us-md-pepco', 1, 3);
  expectUpcoming(replay.by_utility, 'us-dc-pepco', 2, 10);

  // ODIN fallback receives attributable upcoming counts only when the direct feed fails.
  const odinFallback = await runOutageEtl({
    adapters: [
      adapter('us-fl-fpl', null, 'US-FL'),
      adapter('us-odin', [], 'US-MULTI', [fplActive, fplCandidate]),
    ],
    carryForwardDir: dir,
  });
  // fpl was cached above, so this is a partial carry-forward replaced by ODIN.
  expectUpcoming(odinFallback.by_utility, 'us-odin-6452', 1, 100);
  expectUpcoming(odinFallback.by_utility, 'us-fl-fpl');

  const hardFailure = await runOutageEtl({
    adapters: [
      adapter('us-fl-fpl', null, 'US-FL'),
      adapter('us-odin', [], 'US-MULTI', [fplActive, fplCandidate]),
    ],
  });
  expectUpcoming(hardFailure.by_utility, 'us-odin-6452', 1, 100);

  // Failed split feeds use the default row and keep their source (no upcoming data).
  const failedSplit = await runOutageEtl({ adapters: [adapter('us-md-pepco', null, 'US-MD'), adapter('us-odin', null)] });
  expectUpcoming(failedSplit.by_utility, 'us-md-pepco');
  expectUpcoming(failedSplit.by_utility, 'us-dc-pepco');
  expectUpcoming(failedSplit.by_utility, 'us-odin');

  const cached = JSON.parse(await readFile(path.join(dir, 'au-ausnet.json'), 'utf8'));
  assert.equal(cached.outages.length, 4);
} finally {
  globalThis.fetch = originalFetch;
  await rm(dir, { recursive: true, force: true });
}
console.log('Upcoming planned by_utility tests passed.');
