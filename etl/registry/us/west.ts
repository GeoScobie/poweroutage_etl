/**
 * United States Utility Registry — West region
 *
 * Regional slice of the US registry. etl/registry/us.ts is the barrel that
 * reassembles every region into the canonical adapter and coverage order.
 */

import { ArcGisAdapter } from '../../adapters/arcgis.ts';
import { DataCapableAdapter } from '../../adapters/datacapable.ts';
import { EatonvilleOutiFiAdapter } from '../../adapters/eatonville-outifi.ts';
import { HawaiianElectricAdapter } from '../../adapters/hawaiian-electric.ts';
import { KubraAdapter } from '../../adapters/kubra.ts';
import { SmudAdapter } from '../../adapters/us-ca-smud.ts';
import { LumaPuertoRicoAdapter } from '../../adapters/luma-pr.ts';
import { MilsoftOutageAdapter } from '../../adapters/milsoft.ts';
import { NiscOutageMapAdapter } from '../../adapters/nisc-outagemap.ts';
import { PeninsulaLightAdapter } from '../../adapters/peninsula-light.ts';
import { PugetSoundEnergyAdapter } from '../../adapters/puget-sound-energy.ts';
import { SnohomishPudAdapter } from '../../adapters/snohomish-pud.ts';
import { UsCaPgeAdapter } from '../../adapters/us-ca-pge.ts';
import { IdahoPowerAdapter } from '../../adapters/us-idaho-power.ts';
import { PacifiCorpAdapter } from '../../adapters/us-pacificorp.ts';
import { ViwapaAdapter } from '../../adapters/viwapa.ts';
import type { OutageAdapter, RegionCoverage } from '../../types.ts';

export const WEST_COVERAGE: RegionCoverage[] = [
  {
    country: 'US',
    region: 'US-CA',
    region_name: 'California',
    status: 'partial',
    estimated_customer_coverage_pct: 46,
    covered_utilities: [
      'PG&E (direct ArcGIS)',
      'SDG&E (direct Kubra)',
      'Plumas-Sierra Rural Electric Cooperative',
    ],
    known_gaps: ['SCE (direct)', 'SMUD (direct)', 'LADWP', 'Smaller municipal utilities'],
  },
  {
    country: 'US',
    region: 'US-WA',
    region_name: 'Washington',
    status: 'full',
    estimated_customer_coverage_pct: 92,
    covered_utilities: [
      'Puget Sound Energy',
      'Seattle City Light',
      'Snohomish County PUD',
      'Tacoma Power',
      'Benton PUD',
      'Cowlitz PUD',
      'Inland Power & Light',
      'Grays Harbor PUD',
      'Peninsula Light Company',
      'Mason County PUD No. 3',
      'Lewis County PUD',
      'Clallam County PUD',
      'Franklin PUD',
      'Douglas County PUD',
      'Jefferson County PUD',
      'Benton REA',
      'Elmhurst Mutual Power & Light',
      'Orcas Power & Light Cooperative (OPALCO)',
      'Columbia REA',
      'Lakeview Light & Power',
      'Pend Oreille County PUD',
      'Tanner Electric Cooperative',
      'Ohop Mutual Light Company',
      'Town of Eatonville',
    ],
    known_gaps: [
      'Avista Utilities (Eastern WA)',
      'Clark Public Utilities (Vancouver, WA)',
      'Chelan County PUD & Grant County PUD',
      'Big Bend Electric Co-op & Okanogan PUD/Co-op',
    ],
  },
  {
    country: 'US',
    region: 'US-OR',
    region_name: 'Oregon',
    status: 'partial',
    estimated_customer_coverage_pct: 42,
    covered_utilities: [
      'Pacific Power (Oregon)',
      'Central Electric Cooperative',
      'Douglas Electric Cooperative',
    ],
    known_gaps: ['Portland General Electric', 'Eugene Water & Electric Board'],
  },
  {
    country: 'US',
    region: 'US-ID',
    region_name: 'Idaho',
    status: 'partial',
    estimated_customer_coverage_pct: 78,
    covered_utilities: [
      'Idaho Power',
      'Rocky Mountain Power (Idaho)',
      'Clearwater Power Company',
    ],
    known_gaps: ['Avista ID', 'Kootenai Electric Co-op'],
  },
  {
    country: 'US',
    region: 'US-CO',
    region_name: 'Colorado',
    status: 'partial',
    estimated_customer_coverage_pct: 5,
    covered_utilities: ['Poudre Valley REA'],
    known_gaps: ['Xcel Energy CO', 'CORE Electric Co-op', 'United Power', 'Colorado Springs Utilities'],
  },
  {
    country: 'US',
    region: 'US-WY',
    region_name: 'Wyoming',
    status: 'partial',
    estimated_customer_coverage_pct: 62,
    covered_utilities: ['Rocky Mountain Power (Wyoming)', 'Powder River Energy Corporation'],
    known_gaps: ['Black Hills Energy WY', 'Lower Valley Energy'],
  },
  {
    country: 'US',
    region: 'US-UT',
    region_name: 'Utah',
    status: 'partial',
    estimated_customer_coverage_pct: 84,
    covered_utilities: ['Rocky Mountain Power (Utah)', 'Dixie Power'],
    known_gaps: ['Utah municipal utilities'],
  },
  {
    country: 'US',
    region: 'US-NM',
    region_name: 'New Mexico',
    status: 'partial',
    estimated_customer_coverage_pct: 68,
    covered_utilities: [
      'Public Service Company of New Mexico (PNM)',
      'Central New Mexico Electric Cooperative',
    ],
    known_gaps: ['Xcel Energy (SPS)', 'El Paso Electric'],
  },
  {
    country: 'US',
    region: 'US-AK',
    region_name: 'Alaska',
    status: 'partial',
    estimated_customer_coverage_pct: 24,
    covered_utilities: ['Matanuska Electric Association (MEA)'],
    known_gaps: ['Chugach Electric Association', 'Golden Valley Electric Association', 'Homer Electric'],
  },
  {
    country: 'US',
    region: 'US-HI',
    region_name: 'Hawaii',
    status: 'full',
    estimated_customer_coverage_pct: 95,
    covered_utilities: ['Hawaiian Electric (Oʻahu / Hawaiʻi Island / Maui County)'],
    known_gaps: ['KIUC (Kauaʻi Island Utility Cooperative)'],
  },
  {
    country: 'US',
    region: 'US-PR',
    region_name: 'Puerto Rico',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['LUMA Energy'],
    known_gaps: [],
  },
  {
    country: 'US',
    region: 'US-VI',
    region_name: 'U.S. Virgin Islands',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Virgin Islands Water & Power Authority (VIWAPA)'],
    known_gaps: [],
  },
];

export function createWestAdapters(): OutageAdapter[] {
  return [
    // --- California ---
    new UsCaPgeAdapter(),
    new KubraAdapter({
      utility_id: 'us-ca-sdge',
      utility_name: 'San Diego Gas & Electric',
      country: 'US',
      region: 'US-CA',
      instanceId: 'baefd37d-17f9-4bb7-befb-f2f2b38b8cb8',
      viewId: '031b05f7-e0fe-4bd0-98fa-a70f017e8a5e',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ca-psrec',
      utility_name: 'Plumas-Sierra Rural Electric Cooperative',
      country: 'US',
      region: 'US-CA',
      coop: 'psrec',
    }),

    // --- Washington: IOUs, Munis, PUDs & Co-ops (Western + Central + Eastern WA) ---
    new PugetSoundEnergyAdapter(),
    new DataCapableAdapter({
      utility_id: 'us-wa-scl',
      utility_name: 'Seattle City Light',
      country: 'US',
      region: 'US-WA',
      eventsUrl: 'https://scl.datacapable.com/datacapable/v2/p/scl/map/events',
      bbox: [47.4, -122.45, 47.75, -122.2],
    }),
    new SnohomishPudAdapter(),
    new ArcGisAdapter({
      utility_id: 'us-wa-tacoma',
      utility_name: 'Tacoma Power',
      country: 'US',
      region: 'US-WA',
      featureLayerUrl:
        'https://services8.arcgis.com/WmwtIvhWFFy9A5go/arcgis/rest/services/Outage_Point/FeatureServer/2',
      fields: {
        id: 'OutageID',
        customersAffected: 'CustAffected',
        cause: 'Cause',
        subCause: 'Outage_Cause_Details',
        crewStatus: 'Status',
        startTime: 'Created',
        etr: 'ETR',
      },
    }),
    new PeninsulaLightAdapter(),
    new EatonvilleOutiFiAdapter(),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-opalco',
      utility_name: 'Orcas Power & Light Cooperative (OPALCO)',
      country: 'US',
      region: 'US-WA',
      coop: 'opalco',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-tanner',
      utility_name: 'Tanner Electric Cooperative',
      country: 'US',
      region: 'US-WA',
      coop: 'tannerelectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-lakeview',
      utility_name: 'Lakeview Light & Power',
      country: 'US',
      region: 'US-WA',
      coop: 'lakeviewlight',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-elmhurst',
      utility_name: 'Elmhurst Mutual Power & Light',
      country: 'US',
      region: 'US-WA',
      coop: 'elmhurstmutual',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-ohop',
      utility_name: 'Ohop Mutual Light Company',
      country: 'US',
      region: 'US-WA',
      coop: 'ohopmutual',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-masonpud3',
      utility_name: 'Mason County PUD No. 3',
      country: 'US',
      region: 'US-WA',
      coop: 'masonpud3',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-ghpud',
      utility_name: 'Grays Harbor PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'ghpud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-lcpud',
      utility_name: 'Lewis County PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'lcpud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-jeffpud',
      utility_name: 'Jefferson County PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'jeffpud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-clallampud',
      utility_name: 'Clallam County PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'clallampud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-cowlitzpud',
      utility_name: 'Cowlitz PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'cowlitzpud',
    }),
    // Eastern & Central Washington Co-ops & PUDs
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-inlandpower',
      utility_name: 'Inland Power & Light',
      country: 'US',
      region: 'US-WA',
      coop: 'inlandpower',
    }),
    new MilsoftOutageAdapter({
      utility_id: 'us-wa-bentonrea',
      utility_name: 'Benton REA',
      country: 'US',
      region: 'US-WA',
      baseUrl: 'https://outagemap.bentonrea.org:8443',
      bbox: [45.95, -121.35, 46.75, -119.1],
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-columbiarea',
      utility_name: 'Columbia REA',
      country: 'US',
      region: 'US-WA',
      coop: 'columbiarea',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-bentonpud',
      utility_name: 'Benton PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'bentonpud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-franklinpud',
      utility_name: 'Franklin PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'franklinpud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-douglaspud',
      utility_name: 'Douglas County PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'douglaspud',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wa-popud',
      utility_name: 'Pend Oreille County PUD',
      country: 'US',
      region: 'US-WA',
      coop: 'popud',
    }),

    // --- Oregon, Idaho, Mountain West, Alaska, Hawaii & Caribbean ---
    new NiscOutageMapAdapter({
      utility_id: 'us-or-cec',
      utility_name: 'Central Electric Cooperative',
      country: 'US',
      region: 'US-OR',
      coop: 'cec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-or-douglaselectric',
      utility_name: 'Douglas Electric Cooperative',
      country: 'US',
      region: 'US-OR',
      coop: 'douglaselectric',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-id-clearwater',
      utility_name: 'Clearwater Power Company',
      country: 'US',
      region: 'US-ID',
      coop: 'clearwaterpower',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-co-pvrea',
      utility_name: 'Poudre Valley REA',
      country: 'US',
      region: 'US-CO',
      coop: 'pvrea',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-wy-precorp',
      utility_name: 'Powder River Energy Corporation',
      country: 'US',
      region: 'US-WY',
      coop: 'precorp',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ut-dixiepower',
      utility_name: 'Dixie Power',
      country: 'US',
      region: 'US-UT',
      coop: 'dixiepower',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-nm-cnmec',
      utility_name: 'Central New Mexico Electric Cooperative',
      country: 'US',
      region: 'US-NM',
      coop: 'cnmec',
    }),
    new NiscOutageMapAdapter({
      utility_id: 'us-ak-mea',
      utility_name: 'Matanuska Electric Association (MEA)',
      country: 'US',
      region: 'US-AK',
      coop: 'mea',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-ut-rmp',
      utility_name: 'Rocky Mountain Power (Utah)',
      region: 'US-UT',
      brand: 'rmp',
      stateCode: 'UT',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-wy-rmp',
      utility_name: 'Rocky Mountain Power (Wyoming)',
      region: 'US-WY',
      brand: 'rmp',
      stateCode: 'WY',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-id-rmp',
      utility_name: 'Rocky Mountain Power (Idaho)',
      region: 'US-ID',
      brand: 'rmp',
      stateCode: 'ID',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-or-pacific-power',
      utility_name: 'Pacific Power (Oregon)',
      region: 'US-OR',
      brand: 'pacificpower',
      stateCode: 'OR',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-wa-pacific-power',
      utility_name: 'Pacific Power (Washington)',
      region: 'US-WA',
      brand: 'pacificpower',
      stateCode: 'WA',
    }),
    new PacifiCorpAdapter({
      utility_id: 'us-ca-pacific-power',
      utility_name: 'Pacific Power (California)',
      region: 'US-CA',
      brand: 'pacificpower',
      stateCode: 'CA',
    }),
    new IdahoPowerAdapter(),
    new KubraAdapter({
      utility_id: 'us-nm-pnm',
      utility_name: 'Public Service Company of New Mexico (PNM)',
      country: 'US',
      region: 'US-NM',
      instanceId: 'b6fe87bc-3c82-4afe-b7f0-7eee93a32dfa',
      viewId: '92a8c818-17ed-401d-89be-73e5ae60ee5b',
    }),
    new SmudAdapter(),
    new KubraAdapter({
      utility_id: 'us-wa-avista',
      utility_name: 'Avista Utilities',
      country: 'US',
      region: 'US-WA',
      instanceId: 'b9478e86-d9d9-45b2-9579-b2639f77f3fe',
      viewId: '00763684-dd19-4651-b33f-51aa17a491a6',
    }),
    new HawaiianElectricAdapter(),
    new LumaPuertoRicoAdapter(),
    new ViwapaAdapter(),
  ];
}
