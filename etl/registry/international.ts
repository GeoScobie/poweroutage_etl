/**
 * International Utility Registry — Europe & Oceania (Spatial-First Wave)
 *
 * Covers live verified public spatial feeds outside North America:
 *   - United Kingdom (GB): UK Power Networks (OpenDataSoft) + National Grid Electricity Distribution (WPD CSV)
 *   - Ireland (IE): ESB Networks (ArcGIS FeatureServer)
 *   - Netherlands (NL): Liander (ArcGIS FeatureServer active MultiPolygons)
 *   - Poland (PL): Monitor OSD Polska (PGE / TAURON / ENERGA / ENEA / Stoen)
 *   - Australia (AU): Energex (QLD), CitiPower & Powercor (VIC), AusNet Services (VIC), Western Power (WA)
 */

import { ArcGisAdapter } from '../adapters/arcgis.ts';
import { CemigAdapter } from '../adapters/cemig.ts';
import { EdesurAdapter } from '../adapters/edesur.ts';
import {
  JpChubuAdapter,
  JpChugokuAdapter,
  JpHokkaidoAdapter,
  JpHokurikuAdapter,
  JpKansaiAdapter,
  JpKyushuAdapter,
  JpOkinawaAdapter,
  JpShikokuAdapter,
  JpTepcoAdapter,
  JpTohokuAdapter,
} from '../adapters/japan-utilities.ts';
import { MonitorOsdPolandAdapter } from '../adapters/monitor-osd.ts';
import { UkNgedAdapter } from '../adapters/uk-nged.ts';
import { UkpnAdapter } from '../adapters/ukpn.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';
import { getJapanEgressProxyUrl } from '../utils/http.ts';

export const INTERNATIONAL_COVERAGE: RegionCoverage[] = [
  {
    country: 'GB',
    region: 'GB-ENG',
    region_name: 'England & Wales (UK)',
    status: 'partial',
    estimated_customer_coverage_pct: 58,
    covered_utilities: ['UK Power Networks', 'National Grid Electricity Distribution (UK)'],
    known_gaps: ['SSEN Power Track (portal auth)', 'Northern Powergrid', 'SP Energy Networks'],
  },
  {
    country: 'IE',
    region: 'IE-ALL',
    region_name: 'Ireland',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['ESB Networks (Ireland)'],
    known_gaps: [],
  },
  {
    country: 'NL',
    region: 'NL-ALL',
    region_name: 'Netherlands',
    status: 'partial',
    estimated_customer_coverage_pct: 37,
    covered_utilities: ['Liander (Netherlands)'],
    known_gaps: ['Enexis', 'Stedin'],
  },
  {
    country: 'PL',
    region: 'PL-ALL',
    region_name: 'Poland',
    status: 'full',
    estimated_customer_coverage_pct: 95,
    covered_utilities: ['Monitor OSD Polska (PGE / TAURON / ENERGA / ENEA / Stoen)'],
    known_gaps: [],
  },
  {
    country: 'AU',
    region: 'AU-QLD',
    region_name: 'Queensland (Australia)',
    status: 'partial',
    estimated_customer_coverage_pct: 68,
    covered_utilities: ['Energex (SE Queensland)'],
    known_gaps: ['Ergon Energy (Cloudflare WAF)'],
  },
  {
    country: 'AU',
    region: 'AU-VIC',
    region_name: 'Victoria (Australia)',
    status: 'partial',
    estimated_customer_coverage_pct: 65,
    covered_utilities: ['CitiPower & Powercor (Victoria)', 'AusNet Services (Victoria)'],
    known_gaps: ['United Energy', 'Jemena'],
  },
  {
    country: 'AU',
    region: 'AU-WA',
    region_name: 'Western Australia',
    status: 'full',
    estimated_customer_coverage_pct: 92,
    covered_utilities: ['Western Power (WA)'],
    known_gaps: ['Horizon Power'],
  },
  {
    country: 'NZ',
    region: 'NZ-ALL',
    region_name: 'New Zealand',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Powerco / Vector / Electra / Orion (public ArcGIS endpoints returned 400/403)'],
  },
  {
    country: 'BR',
    region: 'BR-MG',
    region_name: 'Minas Gerais (Brazil)',
    status: 'full',
    estimated_customer_coverage_pct: 96,
    covered_utilities: ['CEMIG (Minas Gerais)'],
    known_gaps: ['Energisa Minas Rio (Zona da Mata)'],
  },
  {
    country: 'AR',
    region: 'AR-BA',
    region_name: 'Buenos Aires / AMBA (Argentina)',
    status: 'partial',
    estimated_customer_coverage_pct: 46,
    covered_utilities: ['Edesur (Buenos Aires)'],
    known_gaps: ['Edenor (AMBA North)', 'Edelap (La Plata)'],
  },
  // ── JAPAN (JP) — 7 of 10 regional T&D utilities live ───────────────────────
  {
    country: 'JP',
    region: 'JP-HK',
    region_name: 'Hokkaido (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Hokkaido Electric Power Network (HEPCO)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-TH',
    region_name: 'Tohoku & Niigata (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Tohoku Electric Power Network'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-HR',
    region_name: 'Hokuriku (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Hokuriku Electric Power T&D (Rikuden)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-KS',
    region_name: 'Kansai (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Kansai Electric Power T&D (KEPCO)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-CG',
    region_name: 'Chugoku (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Chugoku Electric Power Network (Energia)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-SK',
    region_name: 'Shikoku (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Shikoku Electric Power T&D (Yonden)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-KY',
    region_name: 'Kyushu (Japan)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: ['Kyushu Electric Power T&D (Kyuden)'],
    known_gaps: [],
  },
  {
    country: 'JP',
    region: 'JP-KT',
    region_name: 'Kanto / Tokyo (Japan)',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: [
      'TEPCO Power Grid (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)',
    ],
  },
  {
    country: 'JP',
    region: 'JP-CB',
    region_name: 'Chubu (Japan)',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: [
      'Chubu Electric Power Grid (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)',
    ],
  },
  {
    country: 'JP',
    region: 'JP-OK',
    region_name: 'Okinawa (Japan)',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: [
      'Okinawa Electric Power (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)',
    ],
  },
];

export function getInternationalCoverage(): RegionCoverage[] {
  const hasJpProxy = Boolean(getJapanEgressProxyUrl());
  if (!hasJpProxy) return INTERNATIONAL_COVERAGE;

  return INTERNATIONAL_COVERAGE.map((entry) => {
    if (entry.region === 'JP-KT') {
      return {
        ...entry,
        status: 'full',
        estimated_customer_coverage_pct: 100,
        covered_utilities: ['TEPCO Power Grid (Tokyo / Kanto)'],
        known_gaps: [],
      };
    }
    if (entry.region === 'JP-CB') {
      return {
        ...entry,
        status: 'full',
        estimated_customer_coverage_pct: 100,
        covered_utilities: ['Chubu Electric Power Grid'],
        known_gaps: [],
      };
    }
    if (entry.region === 'JP-OK') {
      return {
        ...entry,
        status: 'full',
        estimated_customer_coverage_pct: 100,
        covered_utilities: ['Okinawa Electric Power (Okiden)'],
        known_gaps: [],
      };
    }
    return entry;
  });
}

const ENERGEX_FIELDS = {
  id: 'EVENT_ID',
  customersAffected: 'CUSTOMERS_AFFECTED',
  outageType: 'TYPE',
  crewStatus: 'STATUS',
  cause: 'REASON',
  municipality: 'SUBURBS',
  area: 'STREETS',
  startTime: 'START',
  etr: 'EST_FIX_TIME',
  updatedAt: 'EXTRACTED',
};

const POWERCOR_FIELDS = {
  id: 'ORDER_ID',
  customersAffected: 'CUSTOMERS',
  cause: 'CAUSE',
  crewStatus: 'CREW_STATUS',
  municipality: 'TOWN',
  area: 'AREA',
  updatedAt: 'createDateTime',
};

export function createInternationalAdapters(): OutageAdapter[] {
  return [
    // ── UNITED KINGDOM (GB) ────────────────────────────────────────────────────
    new UkpnAdapter(),
    new UkNgedAdapter(),

    // ── IRELAND (IE) ───────────────────────────────────────────────────────────
    new ArcGisAdapter({
      utility_id: 'ie-esb',
      utility_name: 'ESB Networks (Ireland)',
      country: 'IE',
      region: 'IE-ALL',
      featureLayerUrl:
        'https://services2.arcgis.com/WRtfelnPg3R7bCEW/ArcGIS/rest/services/ESB_Outages/FeatureServer/0',
      isPlanned: (props) => String(props.Status ?? '').trim().toUpperCase() === 'P',
      fields: {
        id: 'OBJECTID',
        customersAffected: 'Customers',
        area: 'Fault_line',
        etr: 'Restore',
        crewStatus: 'Status',
      },
    }),

    // ── NETHERLANDS (NL) ───────────────────────────────────────────────────────
    new ArcGisAdapter({
      utility_id: 'nl-liander',
      utility_name: 'Liander (Netherlands)',
      country: 'NL',
      region: 'NL-ALL',
      featureLayerUrl:
        'https://services1.arcgis.com/v6W5HAVrpgSg3vts/ArcGIS/rest/services/IStoringen_Productie_V7/FeatureServer/0',
      where: "STORING_ENERGIESOORT='Elektriciteit' AND STORING_STATUS <> 'opgelost'",
      extraQueryParams: {
        maxAllowableOffset: '0.0005',
        geometryPrecision: '4',
      },
      timeoutMs: 18_000,
      isPlanned: (props) => String(props.STORING_TYPE ?? '').trim().toUpperCase() === 'P',
      fields: {
        id: 'STORING_NUMMER',
        customersAffected: 'STORING_GETROFFEN_KLANTEN',
        customersAffectedText: 'STORING_GETROFFEN_KLANTEN',
        cause: 'STORING_OORZAAK',
        subCause: 'STORING_COMPONENT',
        crewStatus: 'STORING_STATUS',
        startTime: 'STORING_DATUM_GEMELD',
        etr: 'STORING_DATUM_SCHATTING',
        updatedAt: 'STORING_SERVICE_UPDATE',
        municipality: 'STORING_GETROFFEN_PLAATSEN',
        area: 'STORING_GETROFFEN_STRATEN',
      },
    }),

    // ── POLAND (PL) ────────────────────────────────────────────────────────────
    new MonitorOsdPolandAdapter(),

    // ── AUSTRALIA (AU) ─────────────────────────────────────────────────────────
    new ArcGisAdapter({
      utility_id: 'au-energex',
      utility_name: 'Energex (SE Queensland)',
      country: 'AU',
      region: 'AU-QLD',
      layers: [
        {
          featureLayerUrl:
            'https://services.arcgis.com/bfVzktoY0OhzQCDj/ArcGIS/rest/services/VwEnergexOutages/FeatureServer/0',
          extraQueryParams: {
            maxAllowableOffset: '0.0005',
            geometryPrecision: '4',
          },
          fields: ENERGEX_FIELDS,
        },
        {
          featureLayerUrl:
            'https://services.arcgis.com/bfVzktoY0OhzQCDj/ArcGIS/rest/services/VwEnergexOutages/FeatureServer/1',
          fields: ENERGEX_FIELDS,
        },
      ],
    }),

    new ArcGisAdapter({
      utility_id: 'au-powercor',
      utility_name: 'CitiPower & Powercor (Victoria)',
      country: 'AU',
      region: 'AU-VIC',
      layers: [
        {
          featureLayerUrl:
            'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/Powercor_Outages/FeatureServer/2',
          extraQueryParams: {
            maxAllowableOffset: '0.0005',
            geometryPrecision: '4',
          },
          fields: POWERCOR_FIELDS,
        },
        {
          featureLayerUrl:
            'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/Powercor_Outages/FeatureServer/1',
          fields: POWERCOR_FIELDS,
        },
      ],
    }),

    new ArcGisAdapter({
      utility_id: 'au-ausnet',
      utility_name: 'AusNet Services (Victoria)',
      country: 'AU',
      region: 'AU-VIC',
      featureLayerUrl:
        'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/AusNet_Outages/FeatureServer/0',
      fields: {
        id: 'incident',
        customersAffected: 'customerCount',
        outageType: 'type',
        cause: 'cause',
        crewStatus: 'incidentStatus',
        municipality: 'townName',
        area: 'LGA',
        startTime: 'unplannedStartTime',
        etr: 'latestEstimatedTimeToRestoratio',
        updatedAt: 'statusLastUpdated',
      },
    }),

    new ArcGisAdapter({
      utility_id: 'au-western-power',
      utility_name: 'Western Power (WA)',
      country: 'AU',
      region: 'AU-WA',
      featureLayerUrl:
        'https://services2.arcgis.com/tBLxde4cxSlNUxsM/arcgis/rest/services/WP_Outage_Prod/FeatureServer/0',
      extraQueryParams: {
        orderByFields: 'TIMEADDED DESC',
        resultRecordCount: '100',
        maxAllowableOffset: '0.001',
        geometryPrecision: '4',
      },
      filterFeature: (props) => {
        const added = props.TIMEADDED;
        return typeof added === 'number' && added >= Date.now() - 36 * 3600 * 1000;
      },
      fields: {
        id: 'INCIDENTREF',
        customersAffected: 'NOCUSTOMERSIMPACTED',
        outageType: 'PLANNEDOUTAGE',
        area: 'AFFECTED_AREA',
        updatedAt: 'TIMEADDED',
      },
    }),

    // ── SOUTH AMERICA (BR, AR) ─────────────────────────────────────────────────
    new CemigAdapter(),
    new EdesurAdapter(),

    // ── JAPAN (JP) ─────────────────────────────────────────────────────────────
    new JpHokkaidoAdapter(),
    new JpTohokuAdapter(),
    new JpHokurikuAdapter(),
    new JpKansaiAdapter(),
    new JpChugokuAdapter(),
    new JpShikokuAdapter(),
    new JpKyushuAdapter(),
    // Geo-blocked Japanese utilities auto-enabled when JAPAN_EGRESS_PROXY_URL is set
    ...(getJapanEgressProxyUrl()
      ? [new JpTepcoAdapter(), new JpChubuAdapter(), new JpOkinawaAdapter()]
      : []),
  ];
}
