/**
 * Canada Consolidated Utility Registry
 *
 * Covers 31 live Canadian electric utilities spanning ALL 10 provinces:
 * - British Columbia (CA-BC): BC Hydro, FortisBC Electric
 * - Alberta          (CA-AB): ENMAX Power (Calgary), EPCOR (Edmonton), FortisAlberta, EQUS REA, City of Lethbridge Electric
 * - Saskatchewan     (CA-SK): SaskPower, Saskatoon Light & Power
 * - Manitoba         (CA-MB): Manitoba Hydro
 * - Ontario          (CA-ON): Hydro One, Toronto Hydro, Hydro Ottawa, Alectra Utilities,
 *                             London Hydro, Enova Power, GrandBridge Energy, ENWIN Utilities,
 *                             FortisOntario (Canadian Niagara Power), Niagara Peninsula Energy (NPEI),
 *                             Milton Hydro, Bluewater Power, PUC Distribution (Sault Ste. Marie),
 *                             North Bay Hydro, Lakeland Power
 * - Quebec           (CA-QC): Hydro-Québec
 * - New Brunswick    (CA-NB): NB Power
 * - Nova Scotia      (CA-NS): Nova Scotia Power
 * - Prince Edward Is (CA-PE): Maritime Electric
 * - Newfoundland/Lab (CA-NL): Newfoundland Power, Newfoundland & Labrador Hydro
 */

import { ArcGisAdapter } from '../adapters/arcgis.ts';
import { BcHydroAdapter } from '../adapters/bc-hydro.ts';
import { FortisOntarioAdapter } from '../adapters/ca-fortisontario.ts';
import { LhiKmlAdapter } from '../adapters/ca-lhi-kml.ts';
import { NlHydroAdapter } from '../adapters/ca-nl-hydro.ts';
import { NorthBayHydroAdapter } from '../adapters/ca-northbay.ts';
import { SsmPucAdapter } from '../adapters/ca-ssmpuc.ts';
import { EnmaxAdapter } from '../adapters/enmax.ts';
import { FortisAlbertaAdapter } from '../adapters/fortis-alberta.ts';
import { FortisBcAdapter } from '../adapters/fortis-bc.ts';
import { HydroQuebecAdapter } from '../adapters/hydro-quebec.ts';
import { IFactorStormCenterAdapter } from '../adapters/ifactor.ts';
import { KubraAdapter } from '../adapters/kubra.ts';
import { MilsoftOutageAdapter } from '../adapters/milsoft.ts';
import { NbPowerAdapter } from '../adapters/nb-power.ts';
import { SaskPowerAdapter } from '../adapters/saskpower.ts';
import { SurvalentSmartVuAdapter } from '../adapters/survalent-smartvu.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';

export const CANADA_COVERAGE: RegionCoverage[] = [
  {
    country: 'CA',
    region: 'CA-BC',
    region_name: 'British Columbia',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['BC Hydro', 'FortisBC Electric'],
    known_gaps: ['Small municipal utilities (New Westminster, Penticton, Nelson)'],
  },
  {
    country: 'CA',
    region: 'CA-AB',
    region_name: 'Alberta',
    status: 'partial',
    estimated_customer_coverage_pct: 89,
    covered_utilities: ['ENMAX Power', 'EPCOR', 'FortisAlberta', 'EQUS REA', 'City of Lethbridge Electric'],
    known_gaps: ['ATCO Electric (Northern & Eastern Alberta — authenticated Firebase app)', 'Small municipal wires'],
  },
  {
    country: 'CA',
    region: 'CA-SK',
    region_name: 'Saskatchewan',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['SaskPower', 'Saskatoon Light & Power'],
    known_gaps: ['Swift Current Light & Power'],
  },
  {
    country: 'CA',
    region: 'CA-MB',
    region_name: 'Manitoba',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Manitoba Hydro'],
    known_gaps: [],
  },
  {
    country: 'CA',
    region: 'CA-ON',
    region_name: 'Ontario',
    status: 'full',
    estimated_customer_coverage_pct: 91,
    covered_utilities: [
      'Hydro One',
      'Toronto Hydro',
      'Hydro Ottawa',
      'Alectra Utilities',
      'London Hydro',
      'Enova Power',
      'GrandBridge Energy',
      'ENWIN Utilities',
      'FortisOntario (Canadian Niagara Power)',
      'Niagara Peninsula Energy (NPEI)',
      'Milton Hydro',
      'Bluewater Power',
      'PUC Distribution (Sault Ste. Marie)',
      'North Bay Hydro',
      'Lakeland Power',
    ],
    known_gaps: ['Elexicon Energy (Cloudflare WAF)', 'Oakville Hydro', 'Burlington Hydro', 'Oshawa Power', 'Entegrus', 'Synergy North', 'Greater Sudbury Hydro', 'Utilities Kingston'],
  },
  {
    country: 'CA',
    region: 'CA-QC',
    region_name: 'Quebec',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['Hydro-Québec'],
    known_gaps: ['Small municipal distributors (Hydro-Sherbrooke, Hydro-Westmount, etc.)'],
  },
  {
    country: 'CA',
    region: 'CA-NB',
    region_name: 'New Brunswick',
    status: 'full',
    estimated_customer_coverage_pct: 90,
    covered_utilities: ['NB Power'],
    known_gaps: ['Saint John Energy', 'Edmundston Energy', 'Perth-Andover Electric'],
  },
  {
    country: 'CA',
    region: 'CA-NS',
    region_name: 'Nova Scotia',
    status: 'full',
    estimated_customer_coverage_pct: 97,
    covered_utilities: ['Nova Scotia Power'],
    known_gaps: ['Small municipal electric utilities (Berwick, Antigonish, Lunenburg, etc.)'],
  },
  {
    country: 'CA',
    region: 'CA-PE',
    region_name: 'Prince Edward Island',
    status: 'full',
    estimated_customer_coverage_pct: 95,
    covered_utilities: ['Maritime Electric'],
    known_gaps: ['Summerside Electric (municipal)'],
  },
  {
    country: 'CA',
    region: 'CA-NL',
    region_name: 'Newfoundland and Labrador',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Newfoundland Power', 'Newfoundland & Labrador Hydro'],
    known_gaps: [],
  },
  {
    country: 'CA',
    region: 'CA-YT',
    region_name: 'Yukon',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['ATCO Electric Yukon', 'Yukon Energy'],
  },
  {
    country: 'CA',
    region: 'CA-NT',
    region_name: 'Northwest Territories',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Northwest Territories Power Corporation (NTPC)', 'Northland Utilities'],
  },
  {
    country: 'CA',
    region: 'CA-NU',
    region_name: 'Nunavut',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Qulliq Energy Corporation'],
  },
];

export function createCanadaAdapters(): OutageAdapter[] {
  return [
    // --- British Columbia (CA-BC) ---
    new BcHydroAdapter(),
    new FortisBcAdapter(),

    // --- Alberta (CA-AB) ---
    new EnmaxAdapter(),
    new FortisAlbertaAdapter(),
    new ArcGisAdapter({
      utility_id: 'ca-ab-epcor',
      utility_name: 'EPCOR',
      country: 'CA',
      region: 'CA-AB',
      defaultMunicipality: 'Edmonton',
      featureLayerUrl:
        'https://services6.arcgis.com/Ji2rusuWXDFSqNsP/ArcGIS/rest/services/ocps_prod_av/FeatureServer/0',
      fields: {
        id: 'id',
        customersAffected: 'affcusts',
        cause: 'cause',
        startTime: 'faulted',
        etr: 'estresto',
        area: 'nbhoods',
      },
    }),
    new MilsoftOutageAdapter({
      utility_id: 'ca-ab-equs',
      utility_name: 'EQUS REA',
      country: 'CA',
      region: 'CA-AB',
      baseUrl: 'https://ems2.equs.ca:7576',
      bbox: [49.0, -116.5, 55.5, -110.0],
    }),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-ab-lethbridge',
      utility_name: 'City of Lethbridge Electric',
      country: 'CA',
      region: 'CA-AB',
      updatePushpinUrl: 'https://electricoutages.lethbridge.ca/Home/UpdatePushpin',
      timezone: 'America/Edmonton',
      bbox: [49.55, -113.1, 49.85, -112.6],
      defaultMunicipality: 'Lethbridge',
    }),

    // --- Saskatchewan (CA-SK) ---
    new SaskPowerAdapter(),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-sk-saskatoon',
      utility_name: 'Saskatoon Light & Power',
      country: 'CA',
      region: 'CA-SK',
      updatePushpinUrl: 'https://outages.saskatoon.ca/Outages/Home/UpdatePushpin',
      timezone: 'America/Regina',
      bbox: [51.95, -106.95, 52.3, -106.4],
      defaultMunicipality: 'Saskatoon',
    }),

    // --- Manitoba (CA-MB) ---
    new ArcGisAdapter({
      utility_id: 'ca-mb-manitobahydro',
      utility_name: 'Manitoba Hydro',
      country: 'CA',
      region: 'CA-MB',
      featureLayerUrl:
        'https://services2.arcgis.com/QoeQkfdOG126FqSi/arcgis/rest/services/Manitoba_Hydro_Current_Power_Outages/FeatureServer/0',
      fields: {
        id: 'OUTAGE_ID',
        customersAffected: 'NUM_CUST_NOPOWER',
        customersAffectedText: 'NUM_CUST_NOPOWERTXT',
        cause: 'CAUSE',
        subCause: 'SUBCAUSE',
        crewStatus: 'CREW_STATUS',
        startTime: 'TIME_OF_OUTAGE',
        etr: 'ETR',
        updatedAt: 'DATA_LAST_UPDATE',
        outageType: 'OUTAGE_TYPE',
      },
      // Filter out Manitoba Hydro's ArcGIS sentinel placeholder record at (-102, 60)
      filterFeature: (props) =>
        String(props.OUTAGE_ID ?? '') !== '11111111' &&
        props.TIME_OF_OUTAGE !== null,
    }),

    // --- Ontario (CA-ON) ---
    new KubraAdapter({
      utility_id: 'ca-on-hydroone',
      utility_name: 'Hydro One',
      country: 'CA',
      region: 'CA-ON',
      instanceId: 'b8d8094c-3809-49e5-bf8b-1ddd27f6e12d',
      viewId: '5c2283d7-eff9-4f7e-966b-3afd90d8a6b9',
      bbox: [41.67, -95.16, 56.86, -74.32],
    }),
    new KubraAdapter({
      utility_id: 'ca-on-torontohydro',
      utility_name: 'Toronto Hydro',
      country: 'CA',
      region: 'CA-ON',
      instanceId: 'c3ecf8d4-47fb-4846-9070-70cb83d5368d',
      viewId: 'b7626c3d-feea-40d6-ae65-944aa67ffeea',
      bbox: [43.58, -79.64, 43.86, -79.11],
    }),
    new KubraAdapter({
      utility_id: 'ca-on-hydroottawa',
      utility_name: 'Hydro Ottawa',
      country: 'CA',
      region: 'CA-ON',
      instanceId: '75aa35eb-53c1-42e0-b705-d8abcf71334a',
      viewId: '671ab4e4-6e66-453f-9179-040b44c3f155',
      bbox: [44.95, -77.06, 45.69, -74.99],
    }),
    new ArcGisAdapter({
      utility_id: 'ca-on-alectra',
      utility_name: 'Alectra Utilities',
      country: 'CA',
      region: 'CA-ON',
      featureLayerUrl:
        'https://services8.arcgis.com/BiisLrqUuQvkdMCP/arcgis/rest/services/DEV_Outage_Layers/FeatureServer/1',
      where: 'ShowOnMap=1',
      fields: {
        id: 'CaseIDOnMap',
        customersAffected: 'CURCUST',
        cause: 'OutageCausePublic',
        startTime: 'OutageTime',
        etr: 'EstRestoreTime',
        area: 'PUBLICMSG',
      },
    }),
    new LhiKmlAdapter({
      utility_id: 'ca-on-londonhydro',
      utility_name: 'London Hydro',
      country: 'CA',
      region: 'CA-ON',
      kmlUrl: 'https://storage.googleapis.com/londonhydro-website-prod-www/outagemap/outage_polygons_live.kml',
      timezone: 'America/Toronto',
      bbox: [42.8, -81.55, 43.15, -81.0],
      defaultMunicipality: 'London',
    }),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-on-enova',
      utility_name: 'Enova Power',
      country: 'CA',
      region: 'CA-ON',
      updatePushpinUrl: 'https://oms.enovapower.com/Outages/Home/UpdatePushpin',
      timezone: 'America/Toronto',
      bbox: [43.25, -80.9, 43.7, -80.25],
      defaultMunicipality: 'Kitchener',
    }),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-on-grandbridge',
      utility_name: 'GrandBridge Energy',
      country: 'CA',
      region: 'CA-ON',
      updatePushpinUrl: 'https://outages.grandbridgeenergy.com/Outages/Home/UpdatePushpin',
      timezone: 'America/Toronto',
      bbox: [42.95, -80.7, 43.55, -80.0],
      defaultMunicipality: 'Cambridge',
    }),
    new ArcGisAdapter({
      utility_id: 'ca-on-enwin',
      utility_name: 'ENWIN Utilities',
      country: 'CA',
      region: 'CA-ON',
      defaultMunicipality: 'Windsor',
      featureLayerUrl:
        'https://services1.arcgis.com/0IrnZVYhnEoPl7Kr/arcgis/rest/services/Interruptions_view/FeatureServer/0',
      where: 'CUSTOMERS_OUT > 0 OR OUTAGE_COUNT > 0',
      fields: {
        id: 'OBJECTID',
        customersAffected: 'CUSTOMERS_OUT',
        customersAffectedText: 'CUSTOMERS_OUT_TXT',
        etr: 'EST_TIME_REST',
        area: 'REGIONNAME',
      },
      filterFeature: (props) =>
        Number(props.CUSTOMERS_OUT ?? 0) > 0 || Number(props.OUTAGE_COUNT ?? 0) > 0,
    }),
    new FortisOntarioAdapter(),
    new LhiKmlAdapter({
      utility_id: 'ca-on-npei',
      utility_name: 'Niagara Peninsula Energy (NPEI)',
      country: 'CA',
      region: 'CA-ON',
      kmlUrl: 'https://www.npei.ca/sites/npei/files/kml/outage_polygons_public.kml',
      timezone: 'America/Toronto',
      bbox: [42.85, -79.85, 43.35, -78.95],
      defaultMunicipality: 'Niagara Falls',
    }),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-on-milton',
      utility_name: 'Milton Hydro',
      country: 'CA',
      region: 'CA-ON',
      updatePushpinUrl: 'https://outages.miltonhydro.com/Outages/Home/UpdatePushpin',
      timezone: 'America/Toronto',
      bbox: [43.35, -80.15, 43.65, -79.7],
      defaultMunicipality: 'Milton',
    }),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-on-bluewater',
      utility_name: 'Bluewater Power',
      country: 'CA',
      region: 'CA-ON',
      updatePushpinUrl: 'https://outages.bluewaterpower.com/Outages/Home/UpdatePushpin',
      timezone: 'America/Toronto',
      bbox: [42.6, -82.6, 43.2, -81.85],
      defaultMunicipality: 'Sarnia',
    }),
    new SsmPucAdapter(),
    new NorthBayHydroAdapter(),
    new SurvalentSmartVuAdapter({
      utility_id: 'ca-on-lakeland',
      utility_name: 'Lakeland Power',
      country: 'CA',
      region: 'CA-ON',
      updatePushpinUrl: 'https://outages.lakelandpower.on.ca/Home/UpdatePushpin',
      timezone: 'America/Toronto',
      bbox: [44.8, -80.3, 45.8, -78.9],
      defaultMunicipality: 'Bracebridge',
    }),

    // --- Quebec (CA-QC) ---
    new HydroQuebecAdapter(),

    // --- New Brunswick (CA-NB) ---
    new NbPowerAdapter(),

    // --- Nova Scotia (CA-NS) ---
    new IFactorStormCenterAdapter({
      utility_id: 'ca-ns-nspower',
      utility_name: 'Nova Scotia Power',
      country: 'CA',
      region: 'CA-NS',
      intervalDataBaseUrl:
        'https://outagemap.nspower.ca/resources/data/external/interval_generation_data',
      bbox: [43.35, -66.45, 47.05, -59.65],
      startZoom: 6,
    }),

    // --- Prince Edward Island (CA-PE) ---
    new ArcGisAdapter({
      utility_id: 'ca-pe-maritimeelectric',
      utility_name: 'Maritime Electric',
      country: 'CA',
      region: 'CA-PE',
      featureLayerUrl:
        'https://services.arcgis.com/IUHS0rm95L1JaTkq/arcgis/rest/services/PublicOutageRT_PROD/FeatureServer/1',
      fields: {
        id: 'OBJECTID',
        customersAffected: 'customers_out',
        municipality: 'community',
        area: 'county',
        updatedAt: 'trans_date',
      },
    }),

    // --- Newfoundland and Labrador (CA-NL) ---
    new ArcGisAdapter({
      utility_id: 'ca-nl-newfoundlandpower',
      utility_name: 'Newfoundland Power',
      country: 'CA',
      region: 'CA-NL',
      layers: [
        {
          featureLayerUrl:
            'https://services1.arcgis.com/X4jBywOcHsB7HKqU/arcgis/rest/services/Public_Outage_Map_Prod/FeatureServer/0',
          defaultOutageType: 'unplanned',
          fields: {
            id: 'ID',
            customersAffected: 'CUSTOMER_COUNT',
            cause: 'CAUSE',
            crewStatus: 'CREW_STATUS',
            startTime: 'TIME_OUTAGE',
            etr: 'TIME_RESTORED_EST',
            municipality: 'REGIONNAME',
            area: 'POLYGONS_AFFECTED',
          },
        },
        {
          featureLayerUrl:
            'https://services1.arcgis.com/X4jBywOcHsB7HKqU/arcgis/rest/services/Public_Outage_Map_Prod/FeatureServer/1',
          defaultOutageType: 'planned',
          fields: {
            id: 'ID',
            customersAffected: 'CUSTOMER_COUNT',
            cause: 'CAUSE',
            crewStatus: 'CREW_STATUS',
            startTime: 'TIME_BEGIN',
            etr: 'TIME_END',
            municipality: 'REGIONNAME',
            area: 'POLYGONS_AFFECTED',
          },
        },
      ],
    }),
    new NlHydroAdapter(),
  ];
}
