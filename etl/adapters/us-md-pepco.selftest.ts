import assert from 'node:assert/strict';
import { getAllAdapters, getRegionCoverage, selectAdapters } from '../registry/index.ts';
import { runOutageEtl } from '../pipeline.ts';
import type { AdapterCountyArea, AdapterExtractResult, NormalizedOutage, OutageAdapter } from '../types.ts';
import { getOdinCoveredEiaIds, getOdinDirectUtility, OdinAdapter } from './odin.ts';
import { resolvePepcoRegion, withPepcoStateRegions } from './us-md-pepco.ts';

const registered = getAllAdapters().filter((a) => a.meta.utility_id === 'us-md-pepco');
assert.equal(registered.length, 1);
assert.deepEqual(selectAdapters({ regions: ['US-DC'] }).map((a) => a.meta.utility_id), ['us-md-pepco']);
assert.equal(getOdinCoveredEiaIds().filter((id) => id === '15270').length, 1);
assert.equal(getOdinDirectUtility('15270', 'US-DC'), 'us-md-pepco');
assert.equal(getOdinDirectUtility('15270', 'US-MD'), 'us-md-pepco');

const md = getRegionCoverage({ regions: ['US-MD'] })[0];
for (const name of ['BGE', 'Pepco', 'Delmarva Power', 'SMECO']) {
  assert.ok(md.covered_utilities.includes(name), name);
  assert.ok(!md.known_gaps.includes(name), name);
}

assert.equal(resolvePepcoRegion({ lat: 38.9072, lng: -77.0369 }), 'US-DC');
assert.equal(resolvePepcoRegion({ lat: 38.9847, lng: -77.0947 }), 'US-MD'); // Bethesda
assert.equal(resolvePepcoRegion({ lat: 38.9907, lng: -77.0261 }), 'US-MD'); // Silver Spring
assert.equal(resolvePepcoRegion({ lat: 38.9897, lng: -76.9378 }), 'US-MD'); // College Park
assert.equal(resolvePepcoRegion(null), 'US-MD');

function outage(id: string, lat: number, lng: number, customers: number): NormalizedOutage {
  return {
    id: 'us-md-pepco:' + id,
    source_outage_id: id,
    utility_id: 'us-md-pepco',
    utility_name: 'Pepco',
    source_platform: 'kubra-v2',
    country: 'US',
    region: 'US-MD',
    municipality: null,
    area: null,
    outage_type: 'unplanned',
    customers_affected: customers,
    customers_affected_masked: false,
    cause_category: 'unknown',
    cause_raw: null,
    crew_status: 'unassigned',
    crew_status_raw: null,
    start_time: null,
    etr: null,
    source_updated_at: null,
    ingested_at: new Date().toISOString(),
    location: { lat, lng },
    polygon: null,
  };
}

function fixture(dcActive: boolean, missingCounties = false): AdapterExtractResult {
  const dc = dcActive ? [outage('dc', 38.9072, -77.0369, 7)] : [];
  const maryland = [outage('md', 38.9847, -77.0947, 11)];
  const area = (name: string, served: number, count: number, affected: number): AdapterCountyArea => ({
    country: 'US',
    region: 'US-MD',
    name,
    area_type: 'county',
    outages_count: count,
    customers_affected: affected,
    customers_served: served,
    location: null,
  });
  return {
    source_updated_at: new Date().toISOString(),
    customers_served: 918_474,
    customers_affected_reported: dcActive ? 18 : 11,
    outages_reported: dcActive ? 2 : 1,
    outages: [...dc, ...maryland],
    county_areas: missingCounties ? [] : [
      area('District of Columbia County', 324_393, dc.length, dcActive ? 7 : 0),
      area('Montgomery County', 339_053, 1, 11),
      area("Prince George's County", 255_028, 0, 0),
    ],
  };
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('odin-real-time-outages-county')) {
    return Response.json({
      total_count: 2,
      results: [
        ['District of Columbia', 'District of Columbia', '11001', 7],
        ['Maryland', 'Montgomery', '24031', 11],
      ].map(([state, county, fips, meters]) => ({
        name: 'POTOMAC ELECTRIC POWER CO,15270',
        state,
        county,
        communitydescriptor: fips,
        metersaffected: meters,
        cause: null,
        causekind: null,
        reportedstarttime: new Date().toISOString(),
        estimatedrestorationtime: null,
        statuskind: null,
        centroid: null,
        geo_point_2d: null,
      })),
    });
  }
  throw new Error('Unexpected network request in test: ' + url);
}) as typeof fetch;

try {
  for (const dcActive of [true, false]) {
    for (const missingCounties of [false, true]) {
      const adapter = withPepcoStateRegions({
        meta: registered[0].meta,
        fetch: async () => fixture(dcActive, missingCounties),
      });
      const feed = await runOutageEtl({ adapters: [adapter, new OdinAdapter()] });
      assert.equal(feed.outages.length, dcActive ? 2 : 1);
      assert.equal(new Set(feed.outages.map((o) => o.id)).size, feed.outages.length);
      assert.equal(feed.outages.filter((o) => o.source_platform === 'ornl-odin').length, 0);
      for (const [region, served, count, affected] of [
        ['US-DC', 324_393, dcActive ? 1 : 0, dcActive ? 7 : 0],
        ['US-MD', 594_081, 1, 11],
      ] as const) {
        const r = feed.by_region.find((x) => x.region === region);
        assert.ok(r, region);
        assert.equal(r.customers_served, served);
        assert.equal(r.outages_count, count);
        assert.equal(r.customers_affected, affected);
        const u = feed.by_utility.filter((x) => x.region === region);
        assert.equal(u.length, 1);
        assert.equal(u[0].customers_tracked, served);
        assert.equal(u[0].outages_count, count);
        assert.equal(u[0].customers_out, affected);
        if (!missingCounties) {
          const counties = feed.by_county.filter((c) => c.region === region);
          assert.equal(counties.reduce((n, c) => n + (c.customers_served ?? 0), 0), served);
        }
      }
      assert.equal(feed.totals.customers_tracked, 918_474);
      assert.equal(feed.by_region.reduce((n, r) => n + (r.customers_served ?? 0), 0), 918_474);
    }
  }

  const failed: OutageAdapter = withPepcoStateRegions({
    meta: registered[0].meta,
    fetch: async () => { throw new Error('simulated Pepco failure'); },
  });
  const fallback = await runOutageEtl({ adapters: [failed, new OdinAdapter()] });
  const odin = fallback.outages.filter((o) => o.source_platform === 'ornl-odin');
  assert.equal(odin.length, 2);
  assert.deepEqual(odin.map((o) => o.region).sort(), ['US-DC', 'US-MD']);
  assert.equal(fallback.by_region.find((r) => r.region === 'US-DC')?.customers_affected, 7);
  assert.equal(fallback.by_region.find((r) => r.region === 'US-MD')?.customers_affected, 11);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Pepco DC/MD split, zero-outage, missing-county, and ODIN fallback tests passed');
