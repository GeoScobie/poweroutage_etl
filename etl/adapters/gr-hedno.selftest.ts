
// Run: npx tsx etl/adapters/gr-hedno.selftest.ts
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GrHednoAdapter } from './gr-hedno.ts';
import { runOutageEtl } from '../pipeline.ts';

const dir = await mkdtemp(path.join(os.tmpdir(), 'gr-hedno-'));
const file = path.join(dir, 'state.json');
const originalFetch = globalThis.fetch;
const originalNow = Date.now;
let offset = 0;
Date.now = () => originalNow() + offset;

const geo = JSON.parse(await readFile(new URL('../data/gr-hedno-geo.json', import.meta.url), 'utf8'));
const prefs = Object.entries(geo.prefectures).map(([id, v]) => ({
  id: Number(id),
  name: (v as string[])[2],
  faultsPrefectureId: 'f' + id,
}));
assert.ok(prefs.length > 30);

type Mode = 'ok' | 'down' | 'partial' | 'hang' | 'cleared' | 'limited';
let mode: Mode = 'ok';
let calls: string[] = [];
let active = 0;
let maxActive = 0;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
  const url = new URL(String(input));
  if (url.hostname !== 'myapi.deddie.gr') throw new Error('unexpected URL ' + url);
  const kind = url.pathname.endsWith('/planned-outages/prefectures')
    ? 'list'
    : url.pathname.endsWith('/planned-outages')
      ? 'planned'
      : 'faults';
  calls.push(kind + ':' + (url.searchParams.get('prefectureId') ?? ''));
  active++;
  maxActive = Math.max(maxActive, active);
  try {
    if (mode === 'hang') return await new Promise<Response>(() => {});
    await new Promise((r) => setTimeout(r, 1));
    if (mode === 'down') return json({}, 503);
    if (mode === 'limited') return json({}, 429);
    if (kind === 'list') return json(prefs);
    const q = url.searchParams.get('prefectureId')!;
    const id = kind === 'faults' ? q.slice(1) : q;
    if (mode === 'partial' && Number(id) % 2 === 0) return json({}, 503);
    if (mode === 'cleared') {
      return kind === 'planned' ? json([]) : json({ powerFailureOutagePerPrefectureResponse: [] });
    }
    const start = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const end = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    if (kind === 'planned') {
      return json([{ id: 'p' + id, startDate: start, endDate: end, municipalities: [] }]);
    }
    return json({
      powerFailureOutagePerPrefectureResponse: [{ id: 'x' + id, start_date: start, end_date: end, is_scheduled: false }],
    });
  } finally {
    active--;
  }
}) as typeof fetch;

const state = async (f = file) => JSON.parse(await readFile(f, 'utf8'));
const cycle = () => { offset += 5 * 60 * 1000; calls = []; };

try {
  let first = await new GrHednoAdapter({ stateFile: file }).fetch();
  assert.equal(calls.filter((c) => c.startsWith('planned:')).length, 8);
  assert.equal(calls.filter((c) => c.startsWith('faults:')).length, 30);
  assert.equal(first.outages.length, 38);
  assert.ok(first.hedno_unloaded);

  // A new instance (restart) continues from disk without dropping earlier prefectures.
  cycle();
  const second = await new GrHednoAdapter({ stateFile: file }).fetch();
  assert.ok(!calls.includes('list:'));
  for (const o of first.outages) assert.ok(second.outages.some((x) => x.id === o.id));

  for (let i = 0; i < 8; i++) {
    cycle();
    await new GrHednoAdapter({ stateFile: file }).fetch();
  }
  let full = await state();
  assert.equal(Object.keys(full.planned).length, prefs.length);
  assert.equal(Object.keys(full.faults).length, prefs.length);

  // Two hours later everything is due; refresh oldest first in small batches.
  offset += 2 * 60 * 60 * 1000;
  full = await state();
  const oldest = (k: 'planned' | 'faults') =>
    prefs
      .map((p, i) => ({ p, i }))
      .sort((a, b) => full[k][String(a.p.id)].fetchedAt - full[k][String(b.p.id)].fetchedAt || a.i - b.i);
  const expectedPlanned = oldest('planned').slice(0, 4).map(({ p }) => 'planned:' + p.id);
  cycle();
  const refreshed = await new GrHednoAdapter({ stateFile: file }).fetch();
  assert.deepEqual(calls.filter((c) => c.startsWith('planned:')), expectedPlanned);
  assert.equal(refreshed.hedno_unloaded, undefined);
  assert.equal(refreshed.outages.length, prefs.length * 2);

  // Partial failure keeps last good data.
  offset += 2 * 60 * 60 * 1000;
  cycle();
  mode = 'partial';
  const partial = await new GrHednoAdapter({ stateFile: file }).fetch();
  assert.equal(partial.outages.length, prefs.length * 2);

  // Total outage is an error even when cached data exists.
  cycle();
  mode = 'down';
  await assert.rejects(() => new GrHednoAdapter({ stateFile: file }).fetch(), /none of .* succeeded/);
  assert.ok(calls.length <= 8, 'stops early when the API is down');
  const afterDown = await state();
  assert.equal(Object.keys(afterDown.planned).length, prefs.length);

  cycle();
  mode = 'limited';
  await assert.rejects(() => new GrHednoAdapter({ stateFile: file }).fetch());
  assert.ok(calls.length <= 3, 'stops on rate limiting');

  assert.ok(maxActive >= 1 && maxActive <= 3, 'concurrency ' + maxActive);

  // Hanging API is bounded, including a cold start.
  mode = 'hang';
  active = 0;
  let t = originalNow();
  await assert.rejects(() =>
    new GrHednoAdapter({ stateFile: path.join(dir, 'cold-hang.json'), budgetMs: 1000 }).fetch()
  );
  assert.ok(originalNow() - t < 2000);
  cycle();
  t = originalNow();
  await assert.rejects(() => new GrHednoAdapter({ stateFile: file, budgetMs: 1000 }).fetch());
  assert.ok(originalNow() - t < 2000);
  active = 0;

  // If the adapter cache is lost, the pipeline retains previous outages for unloaded prefectures.
  const carry = path.join(dir, 'carry');
  mode = 'ok';
  cycle();
  const run = async (f: string) => {
    let snap: any = null;
    const adapter = new GrHednoAdapter({ stateFile: f });
    await runOutageEtl({
      adapters: [{
        meta: adapter.meta,
        fetch: async () => {
          const result = await adapter.fetch();
          // Avoid reverse-geocoding in this offline test.
          result.outages = result.outages.map((o) => ({ ...o, municipality: 'Test' }));
          return result;
        },
      }],
      carryForwardDir: carry,
      // The test advances Date.now independently of ISO timestamps.
      carryForwardMaxAgeMs: 365 * 24 * 60 * 60 * 1000,
      onUtilityComplete: (s) => { snap = s; },
    });
    return snap;
  };
  let snap = await run(file);
  assert.equal(snap.status, 'ok');
  const baseline = snap.outages.length;
  assert.equal(baseline, prefs.length * 2);

  const lost = path.join(dir, 'lost.json');
  cycle();
  snap = await run(lost);
  assert.equal(snap.status, 'ok');
  assert.equal(snap.outages.length, baseline);

  cycle();
  snap = await run(lost);
  assert.equal(snap.outages.length, baseline);

  cycle();
  mode = 'down';
  snap = await run(lost);
  assert.equal(snap.status, 'partial');
  assert.match(snap.error, /HEDNO/);
  assert.equal(snap.outages.length, baseline);

  // A successful empty response is a real restoration.
  cycle();
  offset += 3 * 60 * 60 * 1000;
  mode = 'cleared';
  snap = await run(file);
  assert.equal(snap.status, 'ok');
  assert.ok(snap.outages.length < baseline);

  console.log('gr-hedno selftest: ok');
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
  await rm(dir, { recursive: true, force: true });
}
