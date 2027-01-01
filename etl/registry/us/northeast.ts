/**
 * United States Utility Registry — Northeast region
 *
 * Regional slice of the US registry. etl/registry/us.ts is the barrel that
 * reassembles every region into the canonical adapter and coverage order.
 */

import { FuturaOmsAdapter } from '../../adapters/futura-oms.ts';
import { IFactorStormCenterAdapter } from '../../adapters/ifactor.ts';
import { DataCapableAdapter } from '../../adapters/datacapable.ts';
import { DataVoiceOutageEntryAdapter } from '../../adapters/datavoice-outageentry.ts';
import { KubraAdapter } from '../../adapters/kubra.ts';
import { MilsoftOutageAdapter } from '../../adapters/milsoft.ts';
import { NiscOutageMapAdapter } from '../../adapters/nisc-outagemap.ts';
import { AvangridAdapter } from '../../adapters/us-avangrid.ts';
import { CentralMainePowerAdapter } from '../../adapters/us-me-cmp.ts';
import { UnitedIlluminatingAdapter } from '../../adapters/us-ct-ui.ts';
import { GreenMountainPowerAdapter } from '../../adapters/us-vt-gmp.ts';
import { createVtOutagesMunicipalAdapters } from '../../adapters/vtoutages.ts';
import { SurvalentSmartVuAdapter } from '../../adapters/survalent-smartvu.ts';
import { PplElectricAdapter } from '../../adapters/us-pa-ppl.ts';
import { UgiUtilitiesAdapter } from '../../adapters/us-pa-ugi.ts';
import type { OutageAdapter, RegionCoverage } from '../../types.ts';

export const NORTHEAST_COVERAGE: RegionCoverage[] = [
  {
    country: 'US',
    region: 'US-NY',
    region_name: 'New York',
    status: 'partial',
    estimated_customer_coverage_pct: 68,
    covered_utilities: ['Con Edison', 'PSEG Long Island', 'Central Hudson'],
    known_gaps: ['National Grid NY (via ODIN)', 'NYSEG / RG&E (via ODIN)'],
  },
  {
    country: 'US',
    region: 'US-ME',
    region_name: 'Maine',
    status: 'full',
    estimated_customer_coverage_pct: 98,
    covered_utilities: [
      'Central Maine Power',
      'Versant Power',
      'Eastern Maine Electric Cooperative',
    ],
    known_gaps: [
      'Small municipal & island utilities without live public maps (Kennebunk Light & Power, Houlton Water, Madison Electric, Fox Islands EC)',
    ],
  },
  {
    country: 'US',
    region: 'US-CT',
    region_name: 'Connecticut',
    status: 'full',
    estimated_customer_coverage_pct: 98,
    covered_utilities: [
      'Eversource (Connecticut)',
      'The United Illuminating Company',
      'South Norwalk Electric Works (via ODIN)',
      'Norwich Public Utilities (via ODIN)',
    ],
    known_gaps: [
      'Wallingford Electric Division, Groton Utilities, Bozrah Light & Power, Third Taxing District East Norwalk (no public machine-readable feeds)',
    ],
  },
  {
    country: 'US',
    region: 'US-MA',
    region_name: 'Massachusetts',
    status: 'partial',
    estimated_customer_coverage_pct: 60,
    covered_utilities: ['Eversource (Massachusetts)'],
    known_gaps: ['National Grid MA (via ODIN)', 'Unitil (via ODIN)', 'Municipal light plants'],
  },
  {
    country: 'US',
    region: 'US-NH',
    region_name: 'New Hampshire',
    status: 'partial',
    estimated_customer_coverage_pct: 75,
    covered_utilities: ['Eversource NH', 'New Hampshire Electric Cooperative'],
    known_gaps: ['Liberty Utilities NH', 'Unitil NH'],
  },
  {
    country: 'US',
    region: 'US-VT',
    region_name: 'Vermont',
    status: 'partial',
    estimated_customer_coverage_pct: 10,
    covered_utilities: [
      'Washington Electric Cooperative',
      'Green Mountain Power',
      'Vermont Electric Cooperative',
      'Stowe Electric Department',
      // US Wave 28 — VTOutages municipal utilities
      'Burlington Electric Dept',
      'Lyndonville Electric Dept',
      'Hardwick Electric Dept',
      'Village of Morrisville Water & Light Dept',
      'Swanton Village Electric',
      'Barton Village Electric Dept',
      'Village of Northfield Electric Dept',
      'Enosburg Falls Electric & Water Dept',
      'Village of Jacksonville Electric Dept',
      'Village of Johnson Electric Dept',
      'Village of Orleans',
      'Village of Hyde Park',
    ],
    known_gaps: ['Ludlow Electric Light Dept (VTOutages feed stale since 2024-08-05; ODIN)'],
  },
  {
    country: 'US',
    region: 'US-NJ',
    region_name: 'New Jersey',
    status: 'full',
    estimated_customer_coverage_pct: 88,
    covered_utilities: ['PSE&G', 'JCP&L (FirstEnergy NJ)'],
    known_gaps: ['Atlantic City Electric', 'Rockland Electric'],
  },
  {
    country: 'US',
    region: 'US-PA',
    region_name: 'Pennsylvania',
    status: 'partial',
    estimated_customer_coverage_pct: 43,
    covered_utilities: [
      'FirstEnergy Pennsylvania (Met-Ed / Penelec / Penn Power / West Penn)',
      'Adams Electric Cooperative',
      'Central Electric Cooperative',
      'Tri-County Rural Electric Cooperative',
      'Northwestern Rural Electric Cooperative',
      'Claverack Rural Electric Cooperative',
      'Somerset Rural Electric Cooperative',
      'Bedford Rural Electric Cooperative',
      'Valley Rural Electric Cooperative',
      'Warren Electric Cooperative',
      "Citizens' Electric Company",
      'Wellsboro Electric Company',
      'PECO Energy',
      'Duquesne Light',
      'Sullivan County REC',
      'United Electric Cooperative',
      'PPL Electric Utilities',
      'UGI Utilities',
    ],
    known_gaps: ['REA Energy (via ODIN)', 'Remaining Pennsylvania municipal utilities and cooperatives', 'UGI Utilities (us-pa-ugi; flaky upstream, HTTP 403 or timeouts)'],
  },
  {
    country: 'US',
    region: 'US-RI',
    region_name: 'Rhode Island',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['Rhode Island Energy'],
    known_gaps: ['Block Island Utility District', 'Pascoag Utility District'],
  },
];

export function createNortheastAdapters(): OutageAdapter[] {
  return [
    // --- Northeast (IOUs & Co-ops) ---
    // Maine (98% statewide meter coverage)
    new CentralMainePowerAdapter(),
    new KubraAdapter({
      utility_id: 'us-me-versant',
      utility_name: 'Versant Power',
      country: 'US',
      region: 'US-ME',
      viewId: '05bfafbb-0ad1-4ff1-8287-d32fd1ed7fce',
      bbox: [44.0, -70.0, 47.48, -66.9],
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-me-emec',
      utility_name: 'Eastern Maine Electric Cooperative',
      country: 'US',
      region: 'US-ME',
      baseUrl: 'https://outages.emec.com',
      bbox: [44.8, -68.6, 46.2, -66.9],
    }),
    new IFactorStormCenterAdapter({
      utility_id: 'us-ny-coned',
      utility_name: 'Con Edison',
      country: 'US',
      region: 'US-NY',
      intervalDataBaseUrl:
        'https://outagemap.coned.com/resources/data/external/interval_generation_data',
      bbox: [40.48, -74.26, 41.37, -73.48],
      startZoom: 8,
    }),
    new KubraAdapter({
      utility_id: 'us-ny-psegliny',
      utility_name: 'PSEG Long Island',
      country: 'US',
      region: 'US-NY',
      instanceId: '48006d55-45bb-40a4-99a6-1289326f0d0d',
      viewId: 'fb50e444-70e5-4b69-b868-28463b5dbd19',
    }),
    new KubraAdapter({
      utility_id: 'us-ny-centralhudson',
      utility_name: 'Central Hudson',
      country: 'US',
      region: 'US-NY',
      instanceId: 'd19170d4-3357-4f67-bc30-e88f85fc85c8',
      viewId: '7e22d4b2-8c3d-4625-adc1-ffcdd2944de0',
    }),
    // --- Connecticut, Massachusetts & New Hampshire (Eversource shared single-crawl + UI) ---
    new IFactorStormCenterAdapter({
      utility_id: 'us-ct-eversource',
      utility_name: 'Eversource (Connecticut)',
      country: 'US',
      region: 'US-CT',
      intervalDataBaseUrl:
        'https://outagemap.eversource.com/resources/data/external/interval_generation_data',
      bbox: [40.98, -73.73, 42.06, -71.78],
      crawlBbox: [40.98, -73.73, 45.31, -69.92],
      stateFilter: 'CT',
      startZoom: 6,
    }),
    new UnitedIlluminatingAdapter(),
    new IFactorStormCenterAdapter({
      utility_id: 'us-ma-eversource',
      utility_name: 'Eversource (Massachusetts)',
      country: 'US',
      region: 'US-MA',
      intervalDataBaseUrl:
        'https://outagemap.eversource.com/resources/data/external/interval_generation_data',
      bbox: [41.23, -73.51, 42.89, -69.92],
      crawlBbox: [40.98, -73.73, 45.31, -69.92],
      stateFilter: 'MA',
      startZoom: 6,
    }),
    new IFactorStormCenterAdapter({
      utility_id: 'us-nh-eversource',
      utility_name: 'Eversource (New Hampshire)',
      country: 'US',
      region: 'US-NH',
      intervalDataBaseUrl:
        'https://outagemap.eversource.com/resources/data/external/interval_generation_data',
      bbox: [42.69, -72.56, 45.31, -70.6],
      crawlBbox: [40.98, -73.73, 45.31, -69.92],
      stateFilter: 'NH',
      startZoom: 6,
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-nh-nhec',
      utility_name: 'New Hampshire Electric Cooperative',
      country: 'US',
      region: 'US-NH',
      coop: 'nhec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-vt-wec',
      utility_name: 'Washington Electric Cooperative',
      country: 'US',
      region: 'US-VT',
      coop: 'washingtonelectric',
    }),
    new KubraAdapter({
      utility_id: 'us-nj-pseg',
      utility_name: 'PSE&G',
      country: 'US',
      region: 'US-NJ',
      instanceId: '79d82478-c10a-4956-a045-89de3cda618c',
      viewId: 'bdb7f5be-1c1a-46fa-862e-ebdf21851d2e',
    }),
    new KubraAdapter({
      utility_id: 'us-nj-jcpl',
      utility_name: 'JCP&L (FirstEnergy NJ)',
      country: 'US',
      region: 'US-NJ',
      instanceId: '6c715f0e-bbec-465f-98cc-0b81623744be',
      viewId: 'fcd7c23d-de37-4471-8ca3-37c3260f94fa',
    }),
    new KubraAdapter({
      utility_id: 'us-pa-firstenergy',
      utility_name: 'FirstEnergy Pennsylvania',
      country: 'US',
      region: 'US-PA',
      instanceId: '6c715f0e-bbec-465f-98cc-0b81623744be',
      viewId: '8587e451-e258-4692-b5e8-28010506d51a',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-adamsec',
      utility_name: 'Adams Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'adamsec',
    }),
    new KubraAdapter({
      utility_id: 'us-ri-rienergy',
      utility_name: 'Rhode Island Energy',
      country: 'US',
      region: 'US-RI',
      instanceId: '393d3a78-496f-47b2-8b2b-37dba783f74d',
      viewId: 'a7550a16-7c24-4db6-9905-24ae444ff947',
    }),
    new AvangridAdapter({
      utility_id: 'us-ny-nyseg',
      utility_name: 'New York State Electric & Gas (NYSEG)',
      region: 'US-NY',
      opco: 'nyseg',
      apiKey: 'aafa73f8e0e347039fcf83a7186ab00c',
      apiKeyEnvVar: 'NYSEG_APIM_SUBSCRIPTION_KEY',
      sourceUrl: 'https://portal.nyseg.com/outages/map',
      bbox: [40.4, -79.8, 45.1, -71.8],
    }),
    new AvangridAdapter({
      utility_id: 'us-ny-rge',
      utility_name: 'Rochester Gas & Electric (RG&E)',
      region: 'US-NY',
      opco: 'rge',
      apiKey: 'b900a863e62c43858cc8ab73ec9ff885',
      apiKeyEnvVar: 'RGE_APIM_SUBSCRIPTION_KEY',
      sourceUrl: 'https://portal.rge.com/outages/map',
      bbox: [42.0, -79.0, 43.6, -76.5],
    }),
    new IFactorStormCenterAdapter({
      utility_id: 'us-ny-oru',
      utility_name: 'Orange & Rockland Utilities',
      country: 'US',
      region: 'US-NY',
      intervalDataBaseUrl:
        'https://outagemap.oru.com/resources/data/external/interval_generation_data',
      bbox: [40.95, -75.05, 41.65, -73.80],
      startZoom: 8,
    }),
    // US Wave 6 — verified NISC OutageMap direct utility feeds
    new NiscOutageMapAdapter({
      utility_id: 'us-vt-vec',
      utility_name: 'Vermont Electric Cooperative',
      country: 'US',
      region: 'US-VT',
      coop: 'vermontelectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-central',
      utility_name: 'Central Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'central',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-tricountyrec',
      utility_name: 'Tri-County Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'tricountyrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-northwesternrec',
      utility_name: 'Northwestern Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'northwesternrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-claverack',
      utility_name: 'Claverack Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'claverack',
    }),
    // US Wave 7 — verified NISC OutageMap direct utility feeds
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-somersetrec',
      utility_name: 'Somerset Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'somersetrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ma-belmontlight',
      utility_name: 'Belmont Light',
      country: 'US',
      region: 'US-MA',
      coop: 'belmontlight',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-bedfordrec',
      utility_name: 'Bedford Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'bedfordrec',
    }),
    // --- US Wave 8 direct utilities ---
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-valleyrec',
      utility_name: 'Valley Rural Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'valleyrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-warrenec',
      utility_name: 'Warren Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'warrenec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ma-concord',
      utility_name: 'Concord Municipal Light Plant',
      country: 'US',
      region: 'US-MA',
      coop: 'concord',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-citizenselectric',
      utility_name: 'Citizens\' Electric Company',
      country: 'US',
      region: 'US-PA',
      coop: 'citizenselectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ny-steubenrec',
      utility_name: 'Steuben Rural Electric Cooperative',
      country: 'US',
      region: 'US-NY',
      coop: 'steubenrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-wellsboro',
      utility_name: 'Wellsboro Electric Company',
      country: 'US',
      region: 'US-PA',
      coop: 'wellsboroelectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ny-delawarecounty',
      utility_name: 'Delaware County Electric Cooperative',
      country: 'US',
      region: 'US-NY',
      coop: 'dce',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ny-otsegoec',
      utility_name: 'Otsego Electric Cooperative',
      country: 'US',
      region: 'US-NY',
      coop: 'otsegoec',
    }),

    // US Wave 9 verified direct utility feeds
    new DataVoiceOutageEntryAdapter({
      utility_id: 'us-nj-vineland',
      utility_name: 'Vineland Municipal Electric Utility',
      country: 'US',
      region: 'US-NJ',
      client: 'vineland',
      defaultMunicipality: 'Vineland',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-vt-stowe',
      utility_name: 'Stowe Electric Department',
      country: 'US',
      region: 'US-VT',
      coop: 'stoweelectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ri-blockisland',
      utility_name: 'Block Island Utility District',
      country: 'US',
      region: 'US-RI',
      coop: 'blockisland',
    }),
    // === US Wave 10 ===
    new DataCapableAdapter({
      utility_id: 'us-ma-beld',
      utility_name: 'Braintree Electric Light Department',
      country: 'US',
      region: 'US-MA',
      eventsUrl: 'https://beld.datacapable.com/datacapable/v2/p/beld/map/events',
    }),
    new DataCapableAdapter({
      utility_id: 'us-ma-norwood',
      utility_name: 'Norwood Light Department',
      country: 'US',
      region: 'US-MA',
      eventsUrl: 'https://norwood.datacapable.com/datacapable/v2/p/norwood/map/events',
    }),
    new DataCapableAdapter({
      utility_id: 'us-ma-naed',
      utility_name: 'North Attleborough Electric Department',
      country: 'US',
      region: 'US-MA',
      eventsUrl: 'https://naelectric.datacapable.com/datacapable/v2/p/naelectric/map/events',
    }),
    new DataCapableAdapter({
      utility_id: 'us-ma-hmlp',
      utility_name: 'Hingham Municipal Lighting Plant',
      country: 'US',
      region: 'US-MA',
      eventsUrl: 'https://hingham.datacapable.com/datacapable/v2/p/hingham/map/events',
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-nj-sussexrec',
      utility_name: 'Sussex Rural Electric Cooperative',
      country: 'US',
      region: 'US-NJ',
      baseUrl: 'https://outages.sussexrec.com',
    }),
    new DataVoiceOutageEntryAdapter({
      utility_id: 'us-ma-taunton',
      utility_name: 'Taunton Municipal Lighting Plant',
      country: 'US',
      region: 'US-MA',
      client: 'taunton',
      defaultMunicipality: 'Taunton',
    }),
    new DataVoiceOutageEntryAdapter({
      utility_id: 'us-ma-westfield',
      utility_name: 'Westfield Gas & Electric',
      country: 'US',
      region: 'US-MA',
      client: 'westfield',
      defaultMunicipality: 'Westfield',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ma-hged',
      utility_name: 'Holyoke Gas & Electric',
      country: 'US',
      region: 'US-MA',
      coop: 'hged',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-me-klpd',
      utility_name: 'Kennebunk Light & Power District',
      country: 'US',
      region: 'US-ME',
      coop: 'klpd',
    }),
    // --- US Wave 11 (Major US IOUs & Munis) ---
    new KubraAdapter({
      utility_id: 'us-pa-peco',
      utility_name: 'PECO Energy',
      country: 'US',
      region: 'US-PA',
      instanceId: '39e6d9f3-fdea-4539-848f-b8631945da6f',
      viewId: '789577bd-d2c6-42b8-af4b-b51ae6f52b6c',
      bbox: [39.65, -76.7, 40.65, -74.65],
    }),
    new KubraAdapter({
      utility_id: 'us-ny-nationalgrid',
      utility_name: 'National Grid (New York)',
      country: 'US',
      region: 'US-NY',
      instanceId: '9cb2e5b7-d321-4575-a552-4ae7078cbc31',
      viewId: '1b69b604-7588-4753-8591-9f135a962a2f',
      summaryPath: 'public/summary-2/data.json',
      bbox: [40.45, -79.85, 45.05, -73.32],
      filterToBbox: true,
    }),
    new KubraAdapter({
      utility_id: 'us-ma-nationalgrid',
      utility_name: 'National Grid (Massachusetts)',
      country: 'US',
      region: 'US-MA',
      instanceId: '9cb2e5b7-d321-4575-a552-4ae7078cbc31',
      viewId: 'ec79df5b-2c54-4fb9-a86a-b20775678236',
      summaryPath: 'public/summary-1/data.json',
      bbox: [41.2, -73.52, 42.9, -69.9],
      filterToBbox: true,
    }),
    new DataCapableAdapter({
      utility_id: 'us-pa-duquesne',
      utility_name: 'Duquesne Light',
      country: 'US',
      region: 'US-PA',
      eventsUrl: 'https://utilisocial.io/datacapable/v2/p/dlc/map/events',
      bbox: [40.15, -80.55, 40.85, -79.65],
    }),
    new KubraAdapter({
      utility_id: 'us-nj-ace',
      utility_name: 'Atlantic City Electric',
      country: 'US',
      region: 'US-NJ',
      instanceId: '4b4c1b8f-d2fe-4d2a-877d-a704f764db98',
      viewId: 'f9accd4d-75d9-4e7a-ad5b-d81abd62b2ed',
      bbox: [38.9, -75.6, 40.1, -74.05],
    }),
    new GreenMountainPowerAdapter(),

    // --- US Wave 13 (20k-100k+ regional co-ops, munis & IOUs) ---
    new SurvalentSmartVuAdapter({
      utility_id: 'us-ma-reading',
      utility_name: 'Reading Municipal Light Department',
      country: 'US',
      region: 'US-MA',
      updatePushpinUrl: 'https://rmldoutages.com/Outages/Home/UpdatePushpin',
      timezone: 'America/New_York',
      bbox: [42.35, -71.29, 42.72, -70.92],
    }),

    // --- US Waves 16 & 17 (GridAudit verified direct co-ops & munis) ---
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-sullivancountyrec',
      utility_name: 'Sullivan County REC',
      country: 'US',
      region: 'US-PA',
      coop: 'sullivancorec',
      bbox: [41.24, -77.15, 41.63, -76.29],
    }),

    // --- US Wave 18 (Futura OMS direct muni) ---
    new FuturaOmsAdapter({
      utility_id: 'us-ma-chicopee',
      utility_name: 'Chicopee Electric Light',
      country: 'US',
      region: 'US-MA',
      baseUrl: 'https://outage.celd.com/OMSWebMap',
      version: 'v1',
      bbox: [42.1238, -72.6286, 42.2187, -72.5139],
    }),
// --- US Wave 19 (GridAudit verified direct co-op & muni: NISC) ---
    new NiscOutageMapAdapter({
      utility_id: 'us-pa-unitedelectric',
      utility_name: 'United Electric Cooperative',
      country: 'US',
      region: 'US-PA',
      coop: 'unitedpa',
      bbox: [40.534, -79.487, 41.612, -77.814],
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ct-snew',
      utility_name: 'South Norwalk Electric and Water',
      country: 'US',
      region: 'US-CT',
      coop: 'snew',
      bbox: [40.87, -73.625, 41.322, -73.23],
    }),
    // --- Pennsylvania Wave ---
    new PplElectricAdapter(), // EIA 14715
    new UgiUtilitiesAdapter(), // EIA 19390
    // --- US Wave 28 (Vermont municipal utilities via shared VTOutages feed) ---
    ...createVtOutagesMunicipalAdapters(),
  ];
}
