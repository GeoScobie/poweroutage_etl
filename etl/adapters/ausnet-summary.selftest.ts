import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ArcGisAdapter, type ArcGisLayerConfig } from '../adapters/arcgis.ts';
import {
  normalizeAusNetFeature,
  parseAusNetTime,
} from '../adapters/au-ausnet.ts';
import { selectAdapters } from '../registry/index.ts';
import { runOutageEtl } from '../pipeline.ts';
import { normalizeOutageStatuses } from '../utils/outage-status.ts';
import {
  serializeGeoJson,
  serializeJson,
  serializeNdjson,
  serializeSummary,
  writeFeedOutputs,
  writeSummaryOutput,
} from '../sinks/writers.ts';
import type { AdapterCountyArea, OutageAdapter } from '../types.ts';

const realFetch = globalThis.fetch;
const realNow = Date.now;
const RealDate = Date;
let now = RealDate.parse('2026-12-29T01:00:00.000Z'); // 12:00 Melbourne, AEDT
class MockDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(now);
    else super(...(args as [string]));
  }
  static override now() { return now; }
}
globalThis.Date = MockDate as DateConstructor;
Date.now = () => now;

let rows: Record<string, unknown>[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes('/query?')) throw new Error('Unexpected network request in test: ' + url);
  return Response.json({
    type: 'FeatureCollection',
    features: rows.map((properties) => ({
      type: 'Feature',
      properties,
      geometry: { type: 'Point', coordinates: [145.0, -37.8] },
    })),
  });
}) as typeof fetch;

const registered = (id: string): ArcGisAdapter => {
  const a = selectAdapters({ utilities: [id] })[0];
  assert.ok(a instanceof ArcGisAdapter, id);
  return a;
};
const layersOf = (a: ArcGisAdapter) =>
  (a as unknown as { layers: ArcGisLayerConfig[] }).layers;

const dir = await mkdtemp(path.join(tmpdir(), 'ausnet-summary-'));
try {
  // Melbourne daylight and standard time, including both transition days.
  assert.equal(parseAusNetTime('2027-01-13 12:00PM'), '2027-01-13T01:00:00.000Z');
  assert.equal(parseAusNetTime('2027-01-13 12:00AM'), '2027-01-12T13:00:00.000Z');
  assert.equal(parseAusNetTime('2027-07-13 12:00PM'), '2027-07-13T02:00:00.000Z');
  assert.equal(parseAusNetTime('2027-04-04 01:30AM'), '2027-04-03T14:30:00.000Z');
  assert.equal(parseAusNetTime('2027-04-04 03:30AM'), '2027-04-03T17:30:00.000Z');
  assert.equal(parseAusNetTime('2027-10-03 01:30AM'), '2027-10-02T15:30:00.000Z');
  assert.equal(parseAusNetTime('2027-10-03 03:30AM'), '2027-10-02T16:30:00.000Z');
  assert.equal(parseAusNetTime('2026-12-13 12:02:02.29509 Australia/Melbourne'), '2026-12-13T01:02:02.295Z');
  assert.equal(parseAusNetTime('2026-12-23 12:30:05.083716 +11:00'), '2026-12-23T01:30:05.083Z');
  assert.equal(parseAusNetTime('2026-12-29T01:00:00.000Z'), '2026-12-29T01:00:00.000Z');
  for (const bad of [null, '', 'unknown', '2027-02-30 10:00AM', '2027-01-01 13:00PM']) {
    assert.equal(parseAusNetTime(bad), null);
  }

  // Shared classification across every registered ArcGIS outageType mapping.
  const mappings: Array<[string, string]> = [
    ['au-ausnet', 'type'],
    ['au-western-power', 'PLANNEDOUTAGE'],
    ['ca-mb-manitobahydro', 'OUTAGE_TYPE'],
    ['us-az-aps', 'outagetype'],
    ['us-co-fortcollins', 'EVENTTYPE'],
  ];
  for (const [id, field] of mappings) {
    const adapter = registered(id);
    const layer = layersOf(adapter)[0];
    assert.equal(layer.fields.outageType, field, id);
    const values: Array<[string | null, 'planned' | 'unplanned']> = [
      ['Planned', 'planned'],
      ['PLANNED OUTAGE', 'planned'],
      ['Scheduled maintenance', 'planned'],
      ['Planned-DELAYED', 'planned'],
      ['Unplanned', 'unplanned'],
      ['UNPLANNED OUTAGE', 'unplanned'],
      ['Unscheduled', 'unplanned'],
      ['Un-planned', 'unplanned'],
      ['MO', 'unplanned'],
      ['', 'unplanned'],
      [null, 'unplanned'],
    ];
    rows = values.map(([value], i) => ({
      [layer.fields.id]: String(i + 1),
      [layer.fields.customersAffected]: 1,
      [field]: value,
      TIMEADDED: now,
      TIME_OF_OUTAGE: now,
    }));
    const result = await adapter.fetch();
    assert.equal(result.outages.length, values.length, id);
    values.forEach(([value, expected], i) => {
      assert.equal(
        result.outages.find((o) => o.source_outage_id === String(i + 1))?.outage_type,
        expected,
        id + ': ' + String(value)
      );
    });
  }

  // Existing custom predicates and defaults remain effective.
  for (const [id, raw] of [
    ['ie-esb', { Status: 'P' }],
    ['nl-liander', { STORING_TYPE: 'P' }],
    ['ro-retele-electrice', { causa_disa_en: 'Scheduled maintenance' }],
  ] as Array<[string, Record<string, unknown>]>) {
    rows = [{ ...raw }, {}];
    rows.forEach((r, i) => { r[layersOf(registered(id))[0].fields.id] = 'custom-' + i; });
    const result = await registered(id).fetch();
    assert.deepEqual(result.outages.map((o) => o.outage_type), ['planned', 'unplanned'], id);
  }
  const defaultPlanned = new ArcGisAdapter({
    utility_id: 'test-default', utility_name: 'Test', country: 'AU', region: 'AU-VIC',
    featureLayerUrl: 'https://example.test/FeatureServer/0',
    defaultOutageType: 'planned',
    fields: { id: 'id', customersAffected: 'n', outageType: 'type' },
  });
  rows = [{ id: '1', n: 1, type: 'Unplanned' }, { id: '2', n: 1, type: null }];
  assert.deepEqual((await defaultPlanned.fetch()).outages.map((o) => o.outage_type), ['unplanned', 'planned']);

  const ausnet = registered('au-ausnet');
  assert.equal(layersOf(ausnet)[0].transformOutage, normalizeAusNetFeature);
  const multi = new ArcGisAdapter({
    utility_id: 'au-ausnet', utility_name: 'AusNet Services (Victoria)', country: 'AU', region: 'AU-VIC',
    transformOutage: normalizeAusNetFeature,
    layers: [{ ...layersOf(ausnet)[0], transformOutage: undefined }],
  });
  assert.equal(layersOf(multi)[0].transformOutage, normalizeAusNetFeature);

  const row = (incident: string, type: string, incidentStatus: string, extra: Record<string, unknown> = {}) => ({
    incident, type, incidentStatus, customerCount: '2.0', townName: 'TEST TOWN',
    statusLastUpdated: '2026-12-29 08:00AM',
    plannedStartTime: '2026-12-29 11:00AM',
    plannedEndTime: '2026-12-29 01:00PM',
    ...extra,
  });
  rows = [
    row('active', 'Planned', 'Pre-Arranged'),
    row('exact-start', 'Planned', 'Pre-Arranged', { plannedStartTime: '2026-12-29 12:00PM', plannedEndTime: null }),
    row('future', 'Planned', 'Pre-Arranged', { plannedStartTime: '2026-12-29 12:01PM' }),
    row('future-other', 'Planned', 'In Progress', { plannedStartTime: '2027-01-13 12:00PM' }),
    row('cancelled', 'Planned', '  CaNcElLeD '),
    row('canceled', 'Unplanned', 'canceled'),
    row('completed', 'Planned', ' COMPLETED\t'),
    row('cancel-type', 'Planned-CANCELLED', 'In Progress'),
    row('emergency', 'Planned', ' Emergency Repair ', {
      plannedStartTime: null, plannedEndTime: null, unplannedStartTime: '2026-12-29 09:30AM',
      latestEstimatedTimeToRestoratio: '2026-12-29 02:00PM',
    }),
    row('unplanned', 'Unplanned', 'In Progress', {
      plannedStartTime: null, plannedEndTime: null, unplannedStartTime: '2026-12-29 10:00AM',
    }),
    row('ended', 'Planned', 'Pre-Arranged', { plannedEndTime: '2026-12-29 12:00PM' }),
    row('delayed', 'Planned-DELAYED', 'In Progress', { plannedEndTime: '2026-12-29 11:30AM' }),
    row('no-planned-start', 'Planned', 'Pre-Arranged', {
      plannedStartTime: null, plannedEndTime: null, unplannedStartTime: '2026-12-28 09:00AM',
    }),
  ];
  // The adapter only prepares fields; the pipeline-wide step decides inclusion.
  const pipelineNormalize = async (a: ArcGisAdapter) => {
    const r = await a.fetch();
    const outages = normalizeOutageStatuses(r.outages, Date.now()).outages;
    const customers = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
    return { ...r, outages, customers_affected_reported: customers, outages_reported: outages.length };
  };
  const multiResult = await pipelineNormalize(multi);
  const live = await pipelineNormalize(ausnet);
  assert.equal((await ausnet.fetch()).outages.length, rows.length, 'adapter keeps every row');
  assert.deepEqual(multiResult.outages, live.outages);
  const ids = (list: Array<{ source_outage_id: string }>) => list.map((o) => o.source_outage_id).sort();
  assert.deepEqual(ids(live.outages), ['active', 'delayed', 'emergency', 'exact-start', 'no-planned-start', 'unplanned']);
  const get = (id: string) => live.outages.find((o) => o.source_outage_id === id)!;
  assert.equal(get('active').outage_type, 'planned');
  assert.equal(get('active').start_time, '2026-12-29T00:00:00.000Z');
  assert.equal(get('active').etr, '2026-12-29T02:00:00.000Z');
  assert.equal(get('active').source_updated_at, '2026-12-28T21:00:00.000Z');
  assert.equal(get('emergency').outage_type, 'unplanned');
  assert.equal(get('emergency').cause_category, 'unknown');
  assert.equal(get('emergency').start_time, '2026-12-28T22:30:00.000Z');
  assert.equal(get('emergency').etr, '2026-12-29T03:00:00.000Z');
  assert.equal(get('unplanned').outage_type, 'unplanned');
  assert.ok(live.outages.every((o) => o.start_time !== null));
  assert.equal(live.customers_affected_reported, 12);
  assert.equal(live.outages_reported, 6);
  assert.equal(live.source_updated_at, '2026-12-28T21:00:00.000Z');

  // Persist through a successful pipeline run, then replay a legacy-style cache.
  const polygon = {
    type: 'Polygon' as const,
    coordinates: [[[144, -38], [146, -38], [146, -37], [144, -38]]],
  };
  const area: AdapterCountyArea = {
    country: 'AU', region: 'AU-VIC', name: 'Test County', area_type: 'county',
    outages_count: 1, customers_affected: 2, customers_served: 100,
    location: { lat: -37.8, lng: 145 }, polygon,
  };
  const withArea: OutageAdapter = {
    meta: ausnet.meta,
    fetch: async () => {
      const r = await ausnet.fetch();
      return { ...r, county_areas: [area], outages: r.outages.map((o) => ({ ...o, polygon })) };
    },
  };
  const first = await runOutageEtl({ adapters: [withArea], carryForwardDir: dir });
  assert.equal(first.outages.length, 6);
  const cachePath = path.join(dir, 'au-ausnet.json');
  const cached = JSON.parse(await readFile(cachePath, 'utf8'));
  const template = cached.outages[0];
  const stale = (id: string, crew: string, extra: Record<string, unknown> = {}) => ({
    ...template, id: 'au-ausnet:' + id, source_outage_id: id,
    crew_status_raw: crew, outage_type: 'planned', cause_category: 'planned_maintenance',
    ...extra,
  });
  cached.outages.push(
    stale('cached-cancelled', ' CANCELLED '),
    stale('cached-canceled', 'Canceled'),
    stale('cached-completed', 'completed'),
    stale('cached-cancel-type', 'Pre-Arranged', {
      metadata: { ausnet_type: 'Planned-CANCELLED', ausnet_planned_end: null },
    }),
    stale('cached-future', 'Pre-Arranged', { start_time: '2026-12-30T00:00:00.000Z' }),
    stale('cached-emergency', 'Emergency Repair')
  );
  // Legacy cached rows written before this change had no metadata.
  cached.outages.push(stale('legacy-emergency', 'Emergency Repair', {
    metadata: undefined, start_time: null, etr: null,
  }));
  // Keep the cached rollups consistent with the edited raw record list.
  cached.records_extracted = cached.outages.length;
  cached.customers_affected_extracted = cached.outages.reduce(
    (sum: number, o: any) => sum + (o.customers_affected ?? 0), 0);
  cached.customers_affected_reported = cached.customers_affected_extracted;
  cached.outages_reported = cached.outages.length;
  await writeFile(cachePath, JSON.stringify(cached));

  const failing: OutageAdapter = {
    meta: ausnet.meta,
    fetch: async () => { throw new Error('simulated fetch failure'); },
  };
  now = RealDate.parse('2026-12-29T01:10:00.000Z');
  const replay = await runOutageEtl({ adapters: [failing], carryForwardDir: dir });
  assert.equal(replay.utilities[0].status, 'partial');
  assert.deepEqual(ids(replay.outages), [
    'active', 'cached-emergency', 'delayed', 'emergency', 'exact-start',
    'future', // raw cache: 12:01 PM start (01:01Z) has begun by the 01:10Z replay
    'legacy-emergency', 'no-planned-start', 'unplanned',
  ]);
  for (const id of ['cached-emergency', 'legacy-emergency', 'emergency']) {
    assert.equal(replay.outages.find((o) => o.source_outage_id === id)?.outage_type, 'unplanned');
  }
  assert.equal(replay.totals.customers_affected_reported, 18);
  assert.equal(replay.utilities[0].records_extracted, 9);

  // A cached planned outage expires during the carry-forward window.
  const activeCached = cached.outages.find((o: any) => o.source_outage_id === 'active');
  activeCached.metadata.ausnet_planned_end = '2026-12-29T01:20:00.000Z';
  await writeFile(cachePath, JSON.stringify(cached));
  now = RealDate.parse('2026-12-29T01:20:00.000Z');
  const expired = await runOutageEtl({ adapters: [failing], carryForwardDir: dir });
  assert.ok(!ids(expired.outages).includes('active'));
  assert.equal(expired.totals.customers_affected_reported, 16);

  // Other utilities' carried-forward records now get the same pipeline-wide rules.
  const otherMeta = { ...ausnet.meta, utility_id: 'test-other' };
  const otherRow = { ...stale('other', 'Completed'), id: 'test-other:other', utility_id: 'test-other' };
  await runOutageEtl({
    adapters: [{
      meta: otherMeta,
      fetch: async () => ({
        source_updated_at: null, customers_served: null, customers_affected_reported: 2,
        outages_reported: 1, outages: [otherRow],
      }),
    }],
    carryForwardDir: dir,
  });
  const otherReplay = await runOutageEtl({
    adapters: [{ meta: otherMeta, fetch: async () => { throw new Error('fail'); } }],
    carryForwardDir: dir,
  });
  assert.equal(otherReplay.outages.length, 0);
  assert.equal(otherReplay.utilities[0].records_extracted, 0);

  // Only the summary loses county polygons; the source feed is immutable.
  Object.assign(first.by_county[0], { geometry: polygon });
  const before = JSON.stringify(first);
  const summaryPath = await writeSummaryOutput(first, dir);
  const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
  assert.ok(first.by_county.some((c) => c.polygon));
  for (const c of summary.by_county) {
    assert.equal('polygon' in c, false);
    assert.equal('geometry' in c, false);
  }
  assert.deepEqual(summary.totals, first.totals);
  assert.deepEqual(summary.by_utility, first.by_utility);
  assert.deepEqual(
    summary.by_county,
    first.by_county.map(({ polygon: _p, ...c }) => {
      const copy = { ...c } as Record<string, unknown>;
      delete copy.geometry;
      return JSON.parse(JSON.stringify(copy));
    })
  );
  await writeFeedOutputs(first, dir, ['json', 'geojson', 'ndjson']);
  const full = JSON.parse(await readFile(path.join(dir, 'outages-latest.json'), 'utf8'));
  assert.deepEqual(full.outages[0].polygon, polygon);
  assert.deepEqual(full.by_county.find((c: any) => c.name === 'Test County').polygon, polygon);
  assert.equal(JSON.stringify(first), before);
  assert.ok(serializeJson(first).includes('"polygon":'));
  assert.ok(serializeNdjson(first.outages).includes('"polygon":'));
  assert.equal(JSON.parse(serializeGeoJson(first)).features[0].geometry.type, 'Polygon');
  assert.ok(Buffer.byteLength(serializeSummary(first)) < Buffer.byteLength(serializeJson(first)));
  assert.equal(JSON.parse(serializeSummary({ ...first, by_county: undefined as any })).by_county, undefined);

  console.log('AusNet normalization, ArcGIS classification, carry-forward and summary tests passed.');
} finally {
  globalThis.fetch = realFetch;
  globalThis.Date = RealDate;
  Date.now = realNow;
  await rm(dir, { recursive: true, force: true });
}
