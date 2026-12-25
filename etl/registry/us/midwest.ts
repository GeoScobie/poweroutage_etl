/**
 * United States Utility Registry — Midwest region
 *
 * Regional slice of the US registry. etl/registry/us.ts is the barrel that
 * reassembles every region into the canonical adapter and coverage order.
 */

import { ArcGisAdapter } from '../../adapters/arcgis.ts';
import { KubraAdapter } from '../../adapters/kubra.ts';
import { MilsoftOutageAdapter } from '../../adapters/milsoft.ts';
import { NiscOutageMapAdapter } from '../../adapters/nisc-outagemap.ts';
import { AesOhioAdapter } from '../../adapters/us-aes-ohio.ts';
import { DukeEnergyAdapter } from '../../adapters/us-duke-energy.ts';
import { MidAmericanAdapter } from '../../adapters/us-midamerican.ts';
import { WecEnergyAdapter } from '../../adapters/us-wec-energy.ts';
import type { OutageAdapter, RegionCoverage } from '../../types.ts';

export const MIDWEST_COVERAGE: RegionCoverage[] = [
  {
    country: 'US',
    region: 'US-OH',
    region_name: 'Ohio',
    status: 'partial',
    estimated_customer_coverage_pct: 85,
    covered_utilities: [
      'FirstEnergy Ohio',
      'AEP Ohio',
      'Duke Energy Ohio & Kentucky',
      'Butler Rural Electric Cooperative',
    ],
    known_gaps: ['AES Ohio', 'South Central Power'],
  },
  {
    country: 'US',
    region: 'US-MO',
    region_name: 'Missouri',
    status: 'partial',
    estimated_customer_coverage_pct: 70,
    covered_utilities: ['Ameren'],
    known_gaps: ['Rural co-ops', 'Liberty Utilities'],
  },
  {
    country: 'US',
    region: 'US-KS',
    region_name: 'Kansas',
    status: 'partial',
    estimated_customer_coverage_pct: 76,
    covered_utilities: ['Evergy', 'Bluestem Electric Cooperative'],
    known_gaps: ['Remaining Kansas electric co-ops'],
  },
  {
    country: 'US',
    region: 'US-SD',
    region_name: 'South Dakota',
    status: 'partial',
    estimated_customer_coverage_pct: 5,
    covered_utilities: ['Rosebud Electric Cooperative'],
    known_gaps: ['Black Hills Energy', 'NorthWestern Energy', 'Xcel Energy SD'],
  },
  {
    country: 'US',
    region: 'US-MN',
    region_name: 'Minnesota',
    status: 'partial',
    estimated_customer_coverage_pct: 5,
    covered_utilities: [
      'Lake Region Electric Cooperative',
      "People's Energy Cooperative",
    ],
    known_gaps: ['Xcel Energy MN', 'Minnesota Power', 'Connexus Energy', 'Dakota Electric'],
  },
  {
    country: 'US',
    region: 'US-IN',
    region_name: 'Indiana',
    status: 'partial',
    estimated_customer_coverage_pct: 62,
    covered_utilities: ['Duke Energy Indiana', 'Indiana Michigan Power'],
    known_gaps: ['AES Indiana', 'NIPSCO'],
  },
  {
    country: 'US',
    region: 'US-WI',
    region_name: 'Wisconsin',
    status: 'partial',
    estimated_customer_coverage_pct: 58,
    covered_utilities: ['We Energies', 'Wisconsin Public Service'],
    known_gaps: ['Alliant Energy WI', 'Xcel Energy WI', 'Wisconsin electric co-ops'],
  },
  {
    country: 'US',
    region: 'US-IA',
    region_name: 'Iowa',
    status: 'partial',
    estimated_customer_coverage_pct: 52,
    covered_utilities: ['MidAmerican Energy'],
    known_gaps: ['Alliant Energy IA', 'Iowa electric co-ops'],
  },
  {
    country: 'US',
    region: 'US-MI',
    region_name: 'Michigan',
    status: 'partial',
    estimated_customer_coverage_pct: 46,
    covered_utilities: [
      'Consumers Energy',
      'Cloverland Electric Cooperative',
      'HomeWorks Tri-County Electric Cooperative',
    ],
    known_gaps: ['DTE Energy', 'Great Lakes Energy', 'Western Upper Peninsula utilities'],
  },
];

export function createMidwestAdapters(): OutageAdapter[] {
  return [
    // --- Midwest & South Central (IOUs & Co-ops) ---
    new ArcGisAdapter({
      utility_id: 'us-mi-consumers',
      utility_name: 'Consumers Energy',
      country: 'US',
      region: 'US-MI',
      featureLayerUrl:
        'https://www.consumersenergy.com/arcgispublic/rest/services/CEOutageMap/MapServer/5',
      fields: {
        id: 'JOB_ID',
        customersAffected: 'CUSTOMER_COUNT',
        cause: 'CAUSE_DESC',
        startTime: 'OUTAGE_TIME',
        etr: 'EST_TIME_RESTORATION',
        updatedAt: 'EST_TIME_ETR',
      },
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mi-cloverland',
      utility_name: 'Cloverland Electric Cooperative',
      country: 'US',
      region: 'US-MI',
      coop: 'cloverland',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mi-homeworks',
      utility_name: 'HomeWorks Tri-County Electric Cooperative',
      country: 'US',
      region: 'US-MI',
      coop: 'homeworks',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mn-lrec',
      utility_name: 'Lake Region Electric Cooperative',
      country: 'US',
      region: 'US-MN',
      coop: 'lrec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mn-peoples',
      utility_name: "People's Energy Cooperative",
      country: 'US',
      region: 'US-MN',
      coop: 'peoplesrec',
    }),
    new KubraAdapter({
      utility_id: 'us-oh-firstenergy',
      utility_name: 'FirstEnergy Ohio',
      country: 'US',
      region: 'US-OH',
      instanceId: '6c715f0e-bbec-465f-98cc-0b81623744be',
      viewId: 'db9c3f02-0a06-4672-a357-0f676eb75bfa',
    }),
    new KubraAdapter({
      utility_id: 'us-oh-aepohio',
      utility_name: 'AEP Ohio',
      country: 'US',
      region: 'US-OH',
      instanceId: '9c0735d8-b721-4dce-b80b-558e98ce1083',
      viewId: '9b2feb80-69f8-4035-925e-f2acbcf1728e',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-oh-butlerrural',
      utility_name: 'Butler Rural Electric Cooperative',
      country: 'US',
      region: 'US-OH',
      coop: 'butlerrural',
    }),
    new KubraAdapter({
      utility_id: 'us-in-indianamichigan',
      utility_name: 'Indiana Michigan Power',
      country: 'US',
      region: 'US-IN',
      instanceId: 'e07a4ffb-83dd-4251-8dad-3fe5a26979b6',
      viewId: '1b319a36-d1cf-443d-9ecf-6267acae0c3a',
    }),
    new KubraAdapter({
      utility_id: 'us-mo-ameren',
      utility_name: 'Ameren',
      country: 'US',
      region: 'US-MO',
      instanceId: '92e209c0-35c3-4ec2-9ce9-30d87a55706f',
      viewId: '9b7c2416-cb0c-4845-99c7-7b31041038a2',
    }),
    new KubraAdapter({
      utility_id: 'us-ks-evergy',
      utility_name: 'Evergy',
      country: 'US',
      region: 'US-KS',
      instanceId: 'b1493825-4ee3-4706-a986-99a763a733db',
      viewId: 'c1062d22-2919-487c-9000-e21b72b62278',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ks-bluestem',
      utility_name: 'Bluestem Electric Cooperative',
      country: 'US',
      region: 'US-KS',
      coop: 'bluestemelectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-sd-rosebud',
      utility_name: 'Rosebud Electric Cooperative',
      country: 'US',
      region: 'US-SD',
      coop: 'rosebudcoop',
    }),
    new DukeEnergyAdapter({
      utility_id: 'us-in-duke',
      utility_name: 'Duke Energy Indiana',
      region: 'US-IN',
      jurisdiction: 'DEI',
    }),
    new DukeEnergyAdapter({
      utility_id: 'us-oh-duke',
      utility_name: 'Duke Energy Ohio & Kentucky',
      region: 'US-OH',
      jurisdiction: 'DEM',
    }),
    new WecEnergyAdapter({
      utility_id: 'us-wi-we-energies',
      utility_name: 'We Energies',
      region: 'US-WI',
      feedUrl: 'https://www.we-energies.com/outagesummary/view/OutageEventJSON',
    }),
    new WecEnergyAdapter({
      utility_id: 'us-wi-wps',
      utility_name: 'Wisconsin Public Service',
      region: 'US-WI',
      feedUrl: 'https://www.wisconsinpublicservice.com/outagesummary/view/OutageEventJSON',
    }),
    new MidAmericanAdapter(),
    new ArcGisAdapter({
      utility_id: 'us-mn-mnpower',
      utility_name: 'Minnesota Power',
      country: 'US',
      region: 'US-MN',
      featureLayerUrl:
        'https://services.arcgis.com/ehV0YC56b0w2eenG/arcgis/rest/services/OutageMap2021AGOL_viewLayer/FeatureServer/0',
      fields: {
        id: 'ORDERID',
        customersAffected: 'CUSTCOUNT',
        cause: 'CAUSE',
        crewStatus: 'STATUS',
        startTime: 'DATEOFF',
        etr: 'ETR',
        updatedAt: 'LASTUPDATE',
        municipality: 'LOCATION',
      },
    }),
    // US Wave 3 — Midwest
    new AesOhioAdapter(),
    new MilsoftOutageAdapter({
      utility_id: 'us-mn-otpco',
      utility_name: 'Otter Tail Power Company',
      country: 'US',
      region: 'US-MN',
      baseUrl: 'https://outages.otpco.com',
      bbox: [43.5, -101.0, 49.1, -93.0],
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mi-gle',
      utility_name: 'Great Lakes Energy',
      country: 'US',
      region: 'US-MI',
      coop: 'glenergy',
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-mo-cuivre',
      utility_name: 'Cuivre River Electric Cooperative',
      country: 'US',
      region: 'US-MO',
      baseUrl: 'https://outage.cuivre.com',
      bbox: [38.4, -92.0, 39.6, -90.2],
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mn-ece',
      utility_name: 'East Central Energy',
      country: 'US',
      region: 'US-MN',
      coop: 'ecemn',
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-nd-casscounty',
      utility_name: 'Cass County Electric Cooperative',
      country: 'US',
      region: 'US-ND',
      baseUrl: 'https://outage.kwh.com',
      bbox: [46.0, -98.5, 47.6, -96.4],
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-mn-whe',
      utility_name: 'Wright-Hennepin Cooperative Electric Association',
      country: 'US',
      region: 'US-MN',
      baseUrl: 'https://outage.whe.org',
      bbox: [44.7, -94.5, 45.6, -93.2],
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-mi-mec',
      utility_name: 'Midwest Energy & Communications',
      country: 'US',
      region: 'US-MI',
      coop: 'teammidwest',
    }),
  ];
}
