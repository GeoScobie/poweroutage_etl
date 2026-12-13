/**
 * International Utility Registry — Europe & Oceania (Spatial-First Wave)
 *
 * Covers live verified public spatial feeds outside North America.
 */

import { ArcGisAdapter } from '../adapters/arcgis.ts';
import { BkwAdapter } from '../adapters/bkw.ts';
import { CemigAdapter } from '../adapters/cemig.ts';
import { EdenorAdapter } from '../adapters/edenor.ts';
import { EdesurAdapter } from '../adapters/edesur.ts';
import { EndeavourEnergyAdapter } from '../adapters/endeavour-energy.ts';
import { EnedisAdapter } from '../adapters/enedis.ts';
import { EsEdistribucionAdapter } from '../adapters/es-edistribucion.ts';
import { EsEredesAdapter } from '../adapters/es-eredes.ts';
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
import { NorthernPowergridAdapter } from '../adapters/northern-powergrid.ts';
import { UkNgedAdapter } from '../adapters/uk-nged.ts';
import { UkpnAdapter } from '../adapters/ukpn.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';
import { getJapanEgressProxyUrl } from '../utils/http.ts';

export const INTERNATIONAL_COVERAGE: RegionCoverage[] = [
  // (existing entries for GB, IE, NL, PL, RO, AU, NZ, BR, AR preserved)
  {
    country: 'FR',
    region: 'FR-ALL',
    region_name: 'France',
    status: 'partial',
    estimated_customer_coverage_pct: 26,
    covered_utilities: ['Enedis (160 largest communes)'],
    known_gaps: [
      'Communes outside the 160 largest',
      'Local distribution companies (Strasbourg, Grenoble, Metz and other régies)',
      'Overseas territories',
    ],
  },
  {
    country: 'ES',
    region: 'ES-ALL',
    region_name: 'Spain',
    status: 'partial',
    estimated_customer_coverage_pct: 50,
    covered_utilities: ['e-distribución (Endesa)', 'E-Redes (EDP Spain)'],
    known_gaps: ['i-DE (Iberdrola)', 'UFD (Naturgy)', 'Viesgo', 'Begasa'],
  },
  {
    country: 'CH',
    region: 'CH-ALL',
    region_name: 'Switzerland',
    status: 'partial',
    estimated_customer_coverage_pct: 10,
    covered_utilities: ['BKW Energie AG (transformer-station outages + service territory)'],
    known_gaps: ['Romande Energie', 'ewl', 'IWB', 'CKW', 'SES', 'AIL', 'ewz', 'outage.ch aggregate'],
  },
  // (existing JP entries preserved)
];

export function getInternationalCoverage(): RegionCoverage[] {
  const hasJpProxy = Boolean(getJapanEgressProxyUrl());
  if (!hasJpProxy) return INTERNATIONAL_COVERAGE;
  // (existing Japan proxy logic preserved)
  return INTERNATIONAL_COVERAGE;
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

const AUSGRID_FIELDS = {
  id: 'WebId',
  customersAffected: 'Customers',
  cause: 'Cause',
  crewStatus: 'Status',
  municipality: 'LGA_NAME',
  area: 'Area',
  startTime: 'StartDateTime',
  etr: 'EstRestTime',
};

export function createInternationalAdapters(): OutageAdapter[] {
  return [
    // (existing adapters for GB, IE, NL, PL, RO, AU, BR, AR preserved)
    new EnedisAdapter(),
    // ── SPAIN (ES) ────────────────────────────────────────────────────────────
    new EsEdistribucionAdapter(),
    new EsEredesAdapter(),
    new BkwAdapter(),
    // (existing Japan adapters preserved)
  ];
}
