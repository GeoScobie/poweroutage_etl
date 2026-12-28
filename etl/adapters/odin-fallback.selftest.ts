import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runOutageEtl } from '../pipeline.ts';
import { getAllAdapters } from '../registry/index.ts';
import type { AdapterExtractResult, NormalizedOutage, OutageAdapter } from '../types.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility, OdinAdapter } from './odin.ts';
import { ODIN_EIA_TO_DIRECT_UTILITY } from './odin-direct-map.ts';

type Mode = 'ok' | 'error' | 'timeout';

const record = (name: string, state: string, meters: number) => ({
  name,
  state,
  county: 'Test',
  communitydescriptor: '00001',
  metersaffected: meters,
  cause: 'Unknown',
  causekind: null,
  reportedstarttime: '2026-12-28T16:00:00Z',
  estimatedrestorationtime: null,
  statuskind: null,
  centroid: null,
  geo_point_2d: null,
});

const records = [
  record('FLORIDA POWER & LIGHT CO,6452', 'Florida', 100),
  record('PPL ELECTRIC UTILITIES CORP,14715', 'Pennsylvania', 200),
  record('UGI UTILITIES INC,19390', 'Pennsylvania', 30),
  record('PACIFICORP,14354', 'Utah', 40),
  record('PACIFICORP,14354', 'Oregon', 50),
  record('UNCOVERED UTILITY,999999', 'Florida', 7),
];

function direct(id: string, state: { mode: Mode }, customers = 100): OutageAdapter {
  const meta = {
    utility_id: id,
    utility_name: id,
    country: 'US',
    region: 'US-FL',
    source_platform: 'test',
  };
  return {
    meta,
    async fetch(): Promise<AdapterExtractResult> {
      if (state.mode === 'error') throw new Error('simulated direct feed failure');
      if (state.mode === 'timeout') return new Promise(() => {});
      const outage: NormalizedOutage = {
        id: id + ':1',
        source_outage_id: '1',
        utility_id: id,
        utility_name: id,
        source_platform: 'test',
        country: 'US',
        region: 'US-FL',
        municipality: 'Test County',
        area: null,
        outage_type: 'unplanned',
        customers_affected: customers,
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
      };
      return {
        source_updated_at: null,
        customers_served: 1000,
        customers_affected_reported: customers,
        outages_reported: 1,
        outages: [outage],
      };
    },
  };
}

const originalFetch = globalThis.fetch;
let odinFails = false;
let odinRecords = records;
let odinRequests = 0;
const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'odin-fallback-'));

globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes('odin-real-time-outages-county')) {
    throw new Error('Unexpected network request in test: ' + url);
  }
  odinRequests++;
  if (odinFails) return new Response('forbidden', { status: 403 });
  return new Response(JSON.stringify({ total_count: odinRecords.length, results: odinRecords }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

const eias = (outages: NormalizedOutage[]) =>
  outages
    .filter((o) => o.source_platform === 'ornl-odin')
    .map((o) => String(o.metadata?.eia_id))
    .sort();

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed++;
  console.log('ok - ' + name);
}

try {
  const fpl: { mode: Mode } = { mode: 'ok' };
  const ppl: { mode: Mode } = { mode: 'ok' };
  const ugi: { mode: Mode } = { mode: 'ok' };
  const odin = new OdinAdapter();
  const adapters = [
    odin,
    direct('us-fl-fpl', fpl, 101),
    direct('us-pa-ppl', ppl, 201),
    direct('us-pa-ugi', ugi, 31),
  ];

  await test('every suppressed EIA ID maps to registered direct adapters', () => {
    const registered = new Set(getAllAdapters().map((a) => a.meta.utility_id));
    for (const eia of getOdinCoveredEiaIds()) {
      const mapping = ODIN_EIA_TO_DIRECT_UTILITY[eia];
      assert.ok(mapping, 'Missing mapping for EIA ' + eia);
      const ids = typeof mapping === 'string' ? [mapping] : Object.values(mapping);
      for (const id of ids) assert.ok(registered.has(id), 'Unregistered adapter ' + id);
    }
    assert.equal(getOdinDirectUtility('6452', 'US-FL'), 'us-fl-fpl');
    assert.equal(getOdinDirectUtility('14715', 'US-PA'), 'us-pa-ppl');
    assert.equal(getOdinDirectUtility('19390', 'US-PA'), 'us-pa-ugi');
  });

  await test('successful direct FPL suppresses ODIN EIA 6452', async () => {
    const before = odinRequests;
    const feed = await runOutageEtl({ adapters });
    assert.equal(odinRequests - before, 1);
    assert.ok(!eias(feed.outages).includes('6452'));
    assert.equal(feed.outages.filter((o) => o.utility_id === 'us-fl-fpl').length, 1);
    assert.equal(feed.totals.customers_affected_reported, 101 + 201 + 31 + 7);
    assert.ok(!JSON.stringify(feed.utilities).includes('odin_fallback_candidates'));
  });

  await test('failed direct FPL, PPL, and UGI fall back to ODIN', async () => {
    fpl.mode = 'error';
    ppl.mode = 'error';
    ugi.mode = 'error';
    const completed: string[] = [];
    const feed = await runOutageEtl({
      adapters,
      onUtilityComplete: (snap) => {
        if (snap.utility_id === 'us-odin') completed.push(...eias(snap.outages));
      },
    });
    assert.deepEqual(eias(feed.outages), ['14715', '19390', '6452', '999999']);
    assert.deepEqual(completed.sort(), ['14715', '19390', '6452', '999999']);
    assert.equal(feed.totals.customers_affected_reported, 100 + 200 + 30 + 7);
    const summary = feed.utilities.find((u) => u.utility_id === 'us-odin')!;
    assert.equal(summary.customers_affected_reported, 337);
    assert.equal(summary.records_extracted, 4);
    assert.equal(feed.utilities.find((u) => u.utility_id === 'us-fl-fpl')!.status, 'error');
  });

  await test('mixed cycle falls back only for the failed utility', async () => {
    fpl.mode = 'error';
    ppl.mode = 'ok';
    ugi.mode = 'ok';
    const feed = await runOutageEtl({ adapters });
    assert.deepEqual(eias(feed.outages), ['6452', '999999']);
    assert.equal(feed.totals.customers_affected_reported, 100 + 201 + 31 + 7);
  });

  await test('timed-out direct adapter falls back to ODIN', async () => {
    fpl.mode = 'timeout';
    const feed = await runOutageEtl({ adapters, adapterTimeoutMs: 50 });
    assert.match(feed.utilities.find((u) => u.utility_id === 'us-fl-fpl')!.error ?? '', /timed out/);
    assert.ok(eias(feed.outages).includes('6452'));
  });

  await test('recovered direct adapter suppresses ODIN again', async () => {
    fpl.mode = 'ok';
    const feed = await runOutageEtl({ adapters });
    assert.deepEqual(eias(feed.outages), ['999999']);
  });

  await test('PacifiCorp fallback is independent for each state', async () => {
    const feed = await runOutageEtl({
      adapters: [
        odin,
        direct('us-ut-rmp', { mode: 'error' }),
        direct('us-or-pacific-power', { mode: 'ok' }),
      ],
    });
    const pacific = feed.outages.filter((o) => o.metadata?.eia_id === '14354');
    assert.deepEqual(pacific.map((o) => o.region), ['US-UT']);
  });

  await test('standalone and filtered ODIN runs preserve static suppression', async () => {
    const standalone = await odin.fetch();
    assert.deepEqual(eias(standalone.outages), ['999999']);
    assert.equal(standalone.odin_fallback_candidates, undefined);
    const feed = await runOutageEtl({ adapters: [odin] });
    assert.deepEqual(eias(feed.outages), ['999999']);
  });

  await test('ODIN replaces carried-forward direct data without double counting', async () => {
    const state: { mode: Mode } = { mode: 'ok' };
    const list = [odin, direct('us-fl-fpl', state, 101)];
    await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });

    state.mode = 'error';
    const fallback = await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });
    assert.deepEqual(eias(fallback.outages), ['6452', '999999']);
    assert.equal(fallback.outages.filter((o) => o.utility_id === 'us-fl-fpl').length, 0);
    assert.equal(fallback.totals.customers_affected_reported, 107);

    odinRecords = records.filter((r) => !r.name.endsWith(',6452'));
    const retained = await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });
    assert.equal(retained.utilities.find((u) => u.utility_id === 'us-fl-fpl')!.status, 'partial');
    assert.equal(retained.totals.customers_affected_reported, 108);
    odinRecords = records;

    // Restore a cached ODIN snapshot containing the fallback candidates.
    state.mode = 'ok';
    await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });
    odinFails = true;
    state.mode = 'error';
    const cachedOdin = await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });
    assert.deepEqual(eias(cachedOdin.outages), ['6452', '999999']);

    state.mode = 'ok';
    const recovered = await runOutageEtl({ adapters: list, carryForwardDir: cacheDir });
    assert.deepEqual(eias(recovered.outages), ['999999']);
    assert.equal(recovered.totals.customers_affected_reported, 108);
    odinFails = false;
  });

  console.log('ODIN fallback tests passed: ' + passed + '/' + passed);
} finally {
  globalThis.fetch = originalFetch;
  await rm(cacheDir, { recursive: true, force: true });
}
