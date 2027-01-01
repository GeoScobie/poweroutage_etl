/**
 * International Utility Registry — Europe & Oceania (Spatial-First Wave)
 *
 * Covers live verified public spatial feeds outside North America.
 */

import { ArcGisAdapter } from '../adapters/arcgis.ts';
import { normalizeAusNetFeature } from '../adapters/au-ausnet.ts';
import { BkwAdapter } from '../adapters/bkw.ts';
import { CemigAdapter } from '../adapters/cemig.ts';
import { BrCopelAdapter } from '../adapters/br-copel.ts';
import { BrEnelAdapter } from '../adapters/br-enel.ts';
import { BrLightAdapter } from '../adapters/br-light.ts';
import { EdenorAdapter } from '../adapters/edenor.ts';
import { EdesurAdapter } from '../adapters/edesur.ts';
import { EndeavourEnergyAdapter } from '../adapters/endeavour-energy.ts';
import { UnitedEnergyAdapter } from '../adapters/au-united-energy.ts';
import { AuJemenaAdapter } from '../adapters/au-jemena.ts';
import { MilsoftOutageAdapter } from '../adapters/milsoft.ts';
import { NzCapOutageAdapter } from '../adapters/nz-cap.ts';
import { NzAuroraAdapter } from '../adapters/nz-aurora.ts';
import { NzFirstlightAdapter } from '../adapters/nz-firstlight.ts';
import {
  NzCentralinesAdapter,
  NzEaNetworksAdapter,
  NzNetworkTasmanAdapter,
  NzNetworkWaitakiAdapter,
  NzNorthpowerAdapter,
  NzOrionAdapter,
  NzPccOutageAdapter,
  NzTopEnergyAdapter,
  NzVectorAdapter,
  NzWelNetworksAdapter,
  NzWellingtonElectricityAdapter,
} from '../adapters/nz-edb.ts';
import { EnedisAdapter } from '../adapters/enedis.ts';
import { EsEdistribucionAdapter } from '../adapters/es-edistribucion.ts';
import { EsEredesAdapter } from '../adapters/es-eredes.ts';
import { ItEdistribuzioneAdapter } from '../adapters/it-edistribuzione.ts';
import { ItEdynaAdapter } from '../adapters/it-edyna.ts';
import { IrenSmartPodAdapter } from '../adapters/it-iren-smartpod.ts';
import { DeBbkNinaAdapter } from '../adapters/de-bbk-nina.ts';
import { DeNetzeBwAdapter } from '../adapters/de-netze-bw.ts';
import { DeSwmMunichAdapter } from '../adapters/de-swm-munich.ts';
import { FiAlandAdapter } from '../adapters/fi-aland.ts';
import { FiCarunaAdapter } from '../adapters/fi-caruna.ts';
import { TrimbleDmsOutageAdapter } from '../adapters/fi-trimble-dms.ts';
import { PtEredesPlannedAdapter } from '../adapters/pt-eredes-planned.ts';
import { ItAretiAdapter } from '../adapters/it-areti.ts';
import { SeSkekraftAdapter } from '../adapters/se-skekraft.ts';
import { HuEonAdapter } from '../adapters/hu-eon.ts';
import { HuMvmEmaszAdapter } from '../adapters/hu-mvmemasz.ts';
import { RoDeerAdapter } from '../adapters/ro-deer.ts';
import { IsVeiturAdapter } from '../adapters/is-veitur.ts';
import { GrHednoAdapter } from '../adapters/gr-hedno.ts';
import { SeVattenfallAdapter } from '../adapters/se-vattenfall.ts';
import { SeGoteborgAdapter } from '../adapters/se-goteborg.ts';
import { NoGlitreNettAdapter } from '../adapters/no-glitre-nett.ts';
import { SeEllevioAdapter } from '../adapters/se-ellevio.ts';
import { SkVypadokElektrinyAdapter } from '../adapters/sk-vypadokelektriny.ts';
import { DeEnetzSuedhessenAdapter } from '../adapters/de-enetz-suedhessen.ts';
import { NoElviaAdapter } from '../adapters/no-elvia.ts';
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
import { UkEnwlAdapter } from '../adapters/uk-enwl.ts';
import { UkNgedAdapter } from '../adapters/uk-nged.ts';
import { UkNieAdapter } from '../adapters/uk-nie.ts';
import { UkSpenAdapter } from '../adapters/uk-spen.ts';
import { UkSsenAdapter } from '../adapters/uk-ssen.ts';
import { UkpnAdapter } from '../adapters/ukpn.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';
import { getJapanEgressProxyUrl } from '../utils/http.ts';

export const INTERNATIONAL_COVERAGE: RegionCoverage[] = [
  {
    country: 'GB',
    region: 'GB-ENG',
    region_name: 'United Kingdom (All 7 DNOs)',
    status: 'full',
    estimated_customer_coverage_pct: 100,
    covered_utilities: [
      'UK Power Networks',
      'National Grid Electricity Distribution (UK)',
      'Northern Powergrid',
      'Scottish and Southern Electricity Networks',
      'SP Energy Networks',
      'SP Electricity North West',
      'NIE Networks',
    ],
    known_gaps: [],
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
    known_gaps: [
      'Enexis',
      'Stedin',
      'Energieonderbrekingen.nl (joint portal of the Dutch grid operators; /api/v1/disruptions returns 401; not retried)',
    ],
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
    country: 'RO',
    region: 'RO-ALL',
    region_name: 'Romania',
    status: 'partial',
    estimated_customer_coverage_pct: 75,
    covered_utilities: [
      'Rețele Electrice (Bucharest / Muntenia / Banat / Dobrogea)',
      'DEER — Distribuție Energie Electrică România (Muntenia Nord / Transilvania Sud / Transilvania Nord)',
    ],
    known_gaps: ['Delgaz Grid (HTTP 403 WAF)', 'Distribuție Oltenia'],
  },
  {
    country: 'AU',
    region: 'AU-QLD',
    region_name: 'Queensland (Australia)',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['Energex (SE Queensland)', 'Ergon Energy Network (Regional Queensland)'],
    known_gaps: [],
  },
  {
    country: 'AU',
    region: 'AU-VIC',
    region_name: 'Victoria (Australia)',
    status: 'partial',
    estimated_customer_coverage_pct: 88,
    covered_utilities: ['CitiPower & Powercor (Victoria)', 'AusNet Services (Victoria)', 'United Energy (Victoria)'],
    known_gaps: ['Jemena live faults (poweroutages.jemena.com.au CloudFront geo-restriction outside Australia; au-jemena covers the planned-outages table only)'],
  },
  {
    country: 'AU',
    region: 'AU-NSW',
    region_name: 'New South Wales (Australia)',
    status: 'partial',
    estimated_customer_coverage_pct: 76,
    covered_utilities: ['Ausgrid (Sydney / Central Coast / Hunter)', 'Endeavour Energy (NSW)'],
    known_gaps: ['Essential Energy (regional NSW; OCM Outage API requires approved subscription key)'],
  },
  {
    country: 'AU',
    region: 'AU-WA',
    region_name: 'Western Australia',
    status: 'full',
    estimated_customer_coverage_pct: 92,
    covered_utilities: ['Western Power (WA)'],
    known_gaps: ['Horizon Power (Cloudflare challenge; outages.horizonpower.com.au ALB 403)'],
  },
  {
    country: 'AU',
    region: 'AU-TAS',
    region_name: 'Tasmania (Australia)',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['TasNetworks (Tasmania)'],
    known_gaps: ['Bass Strait islands (King Island, Flinders Island — Hydro Tasmania)'],
  },
  {
    country: 'AU',
    region: 'AU-SA',
    region_name: 'South Australia',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['SA Power Networks (Imperva WAF block on outage.apps.sapowernetworks.com.au)'],
  },
  {
    country: 'AU',
    region: 'AU-ACT',
    region_name: 'Australian Capital Territory',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Evoenergy (www.evoenergy.com.au drops TLS connections from ETL egress)'],
  },
  {
    country: 'AU',
    region: 'AU-NT',
    region_name: 'Northern Territory',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Power and Water Corporation (Cloudflare challenge)'],
  },
  {
    country: 'NZ',
    region: 'NZ-ALL',
    region_name: 'New Zealand',
    status: 'partial',
    estimated_customer_coverage_pct: 63,
    covered_utilities: [
      'Vector (Auckland)',
      'Orion New Zealand (Christchurch)',
      'Wellington Electricity',
      'WEL Networks (Waikato)',
      'Northpower (Whangarei & Kaipara)',
      'Network Tasman (Nelson & Tasman)',
      'MainPower NZ (North Canterbury)',
      'Top Energy (Far North)',
      'Alpine Energy (South Canterbury)',
      'Waipa Networks (Cambridge & Te Awamutu)',
      'Marlborough Lines',
      'The Lines Company (King Country)',
      'EA Networks (Mid-Canterbury)',
      'Westpower (West Coast)',
      'Network Waitaki (North Otago)',
      'Centralines (Central Hawke\'s Bay)',
      'Aurora Energy (Dunedin, Central Otago & Queenstown)',
      'Firstlight Network (Gisborne, Wairoa & East Coast)',
    ],
    known_gaps: [
      'Powerco (CloudFront 403; WAF / geo-blocked outside NZ)',
      'Unison (Cloudflare 403; WAF / geo-blocked)',
      'Electra (Cloudflare 403; WAF / geo-blocked)',
      'Horizon Networks (Cloudflare 403; WAF / geo-blocked)',
      'Counties Energy (AWS ELB 403; WAF / geo-blocked)',
      'Buller Electricity (HTTP 202 bot challenge)',
      'PowerNet (requires written consent; written-consent terms + individual ICP list)',
      'Nelson Electricity (delegates its outages to Network Tasman, nz-networktasman, which is already live)',
      'Scanpower (non-spatial HTML / connection drops)',
    ],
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
    country: 'BR',
    region: 'BR-PR',
    region_name: 'Paraná (Brazil)',
    status: 'full',
    estimated_customer_coverage_pct: 98,
    covered_utilities: ['Copel (Paraná)'],
    known_gaps: [],
  },
  {
    country: 'BR',
    region: 'BR-SP',
    region_name: 'São Paulo (Brazil)',
    status: 'partial',
    estimated_customer_coverage_pct: 42,
    covered_utilities: ['Enel São Paulo'],
    known_gaps: ['CPFL Paulista / Piratininga, Elektro (Neoenergia), EDP São Paulo (WAF-gated)'],
  },
  {
    country: 'BR',
    region: 'BR-RJ',
    region_name: 'Rio de Janeiro (Brazil)',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['Light (Rio de Janeiro)', 'Enel Rio'],
    known_gaps: ['Energisa Nova Friburgo (small interior concession)'],
  },
  {
    country: 'BR',
    region: 'BR-CE',
    region_name: 'Ceará (Brazil)',
    status: 'full',
    estimated_customer_coverage_pct: 99,
    covered_utilities: ['Enel Ceará'],
    known_gaps: [],
  },
  {
    country: 'AR',
    region: 'AR-BA',
    region_name: 'Buenos Aires / AMBA (Argentina)',
    status: 'full',
    estimated_customer_coverage_pct: 96,
    covered_utilities: ['Edesur (Buenos Aires)', 'Edenor (Buenos Aires North)'],
    known_gaps: ['Edelap (La Plata)'],
  },
  {
    country: 'FR',
    region: 'FR-ALL',
    region_name: 'France',
    status: 'partial',
    estimated_customer_coverage_pct: 26,
    covered_utilities: ['Enedis (160 largest communes)'],
    known_gaps: ['Communes outside the 160 largest', 'Local distribution companies (Strasbourg, Grenoble, Metz and other régies)', 'Overseas territories'],
  },
  {
    country: 'ES',
    region: 'ES-ALL',
    region_name: 'Spain',
    status: 'partial',
    estimated_customer_coverage_pct: 50,
    covered_utilities: [
      'e-distribución (Endesa)',
      'E-Redes (EDP Spain)',
      'Begasa (Lugo, Galicia)',
      'Viesgo (Cantabria, parts of Asturias, Galicia, Castile and León)',
    ],
    known_gaps: ['i-DE (Iberdrola)', 'UFD (Naturgy) (HTTP 403 / WAF)'],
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
  {
    country: 'IT',
    region: 'IT-ALL',
    region_name: 'Italy',
    status: 'partial',
    estimated_customer_coverage_pct: 84,
    covered_utilities: [
      'e-distribuzione (Enel)',
      'Edyna (Alto Adige)',
      'Ireti (Gruppo Iren: Torino, Parma)',
      'ASM Vercelli (Gruppo Iren)',
      'Areti (Rome and Formello)',
    ],
    known_gaps: ['Unareti (Milan)', 'A2A', 'Hera', 'Acea', 'other local DSOs'],
  },
  {
    country: 'NO',
    region: 'NO-EAST',
    region_name: 'Eastern Norway (Elvia)',
    status: 'partial',
    estimated_customer_coverage_pct: 40,
    covered_utilities: ['Elvia', 'Lede (Vestfold og Telemark)', 'Glitre Nett (Agder and Glitre, including Norgesnett)'],
    known_gaps: ['Hafslund Nett remaining areas', 'BKK', 'Lyse Elnett', 'other regional DSOs', 'Denmark DSOs'],
  },
  {
    country: 'PT',
    region: 'PT-ALL',
    region_name: 'Portugal (mainland, planned interruptions only)',
    status: 'partial',
    // Planned interruptions only; E-REDES publishes no live fault feed in this dataset.
    estimated_customer_coverage_pct: 0,
    covered_utilities: ['E-REDES (mainland Portugal, scheduled supply interruptions)'],
    known_gaps: ['E-REDES live faults (no public live outage feed found)', 'Azores (EDA) and Madeira (EEM)'],
  },
  {
    country: 'SE',
    region: 'SE-ALL',
    region_name: 'Sweden',
    status: 'partial',
    estimated_customer_coverage_pct: 25,
    covered_utilities: [
      'Vattenfall Eldistribution',
      'Göteborg Energi Elnät (Gothenburg / Partille)',
      'Mälarenergi Elnät (Västerås / Västmanland)',
      'Skellefteå Kraft (Skellefteå, Västerbotten)',
      'Ellevio (Stockholm and Ellevio areas)',
      'Öresundskraft (Helsingborg and Ängelholm)',
    ],
    known_gaps: ['E.ON Energidistribution', 'other regional DSOs'],
  },
  {
    country: 'EE',
    region: 'EE-ALL',
    region_name: 'Estonia',
    status: 'full',
    estimated_customer_coverage_pct: 95,
    covered_utilities: ['Elektrilevi'],
    known_gaps: ['Imatra Elekter', 'VKG Elektrivõrgud'],
  },
  {
    country: 'HU',
    region: 'HU-ALL',
    region_name: 'Hungary',
    status: 'partial',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [
      'E.ON Hungary (planned outages and unexpected outages)',
      'MVM Émász (planned outages and faults shown on its outage map)',
    ],
    known_gaps: [
      'MVM Démász / MVM Émász outside this map',
      'OPUS TITÁSZ',
    ],
  },
  {
    country: 'IS',
    region: 'IS-ALL',
    region_name: 'Iceland',
    status: 'partial',
    estimated_customer_coverage_pct: 65,
    covered_utilities: ['Veitur Utilities (Reykjavík capital area, Akranes, Borgarnes, Stykkishólmur, Árborg)'],
    known_gaps: ['RARIK', 'HS Veitur', 'Norðurorka', 'Orkubú Vestfjarða'],
  },
  {
    country: 'GR',
    region: 'GR-ALL',
    region_name: 'Greece',
    status: 'partial',
    estimated_customer_coverage_pct: 0,
    covered_utilities: ['HEDNO / DEDDIE (planned interruptions and live faults)'],
    known_gaps: ['HEDNO publishes no customer counts', 'No coordinates: placed at municipality centroid, prefecture centroid only as fallback'],
  },
  {
    country: 'SK',
    region: 'SK-ALL',
    region_name: 'Slovakia',
    status: 'partial',
    estimated_customer_coverage_pct: 60,
    covered_utilities: ["ZSD + VSD (vypadokelektriny.sk, the DSOs' joint outage portal)"],
    known_gaps: [
      'Stredoslovenská distribučná (SSD) is not part of vypadokelektriny.sk',
      'vypadokelektriny.sk publishes no customer counts',
    ],
  },
  {
    country: 'AT',
    region: 'AT-ALL',
    region_name: 'Austria',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: [
      'Netz Burgenland (terms forbid reuse beyond personal non-commercial use without written consent; map data request returned a login page)',
      'Wiener Netze',
      'Kärnten Netz',
    ],
  },
  {
    country: 'BE',
    region: 'BE-ALL',
    region_name: 'Belgium',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Fluvius', 'ORES', 'RESA (Liège; operator refused republication)'],
  },
  {
    country: 'LT',
    region: 'LT-ALL',
    region_name: 'Lithuania',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['ESO (Energijos skirstymo operatorius) (HTTP 403 / WAF)'],
  },
  {
    country: 'DE',
    region: 'DE-BW',
    region_name: 'Baden-Württemberg (Germany)',
    status: 'partial',
    estimated_customer_coverage_pct: 45,
    covered_utilities: ['Netze BW (Baden-Württemberg)'],
    known_gaps: ['Stuttgart Netze', 'Syna', 'Netze ODR', 'FairNetz'],
  },
  {
    country: 'DE',
    region: 'DE-BY',
    region_name: 'Bavaria (Germany)',
    status: 'partial',
    estimated_customer_coverage_pct: 15,
    covered_utilities: ['SWM Infrastruktur (Munich)'],
    known_gaps: ['Bayernwerk Netz (HTTP 403 / WAF)', 'N-ERGIE Netz', 'LEW Verteilnetz'],
  },
  {
    country: 'DE',
    region: 'DE-ALL',
    region_name: 'Germany (Federal Civil Power Alerts)',
    status: 'partial',
    estimated_customer_coverage_pct: 10,
    covered_utilities: ['BBK NINA / MoWaS Civil Power Alerts (Germany)'],
    known_gaps: [
      'störungsauskunft.de (excluded: industry aggregator, HTTP 401; direct DSO feeds only)',
      'Westnetz (HTTP 403 / WAF)',
      'E.DIS Netz (HTTP 403 / WAF)',
      'Avacon Netz (HTTP 403 / WAF)',
      'Schleswig-Holstein Netz (HTTP 403 / WAF)',
      'EWE Netz',
      'Stromnetz Berlin',
      'Hamburger Energienetze',
      'MITNETZ STROM',
      'RheinNetz',
    ],
  },
  {
    country: 'FI',
    region: 'FI-ALL',
    region_name: 'Finland',
    status: 'partial',
    estimated_customer_coverage_pct: 49,
    covered_utilities: [
      'Caruna',
      'Elenia Verkko',
      'Vantaan Energia Sähköverkot',
      'Turku Energia Sähköverkot',
      'Järvi-Suomen Energia',
      'PKS Sähkönsiirto',
      'Kajave',
      'Porvoon Sähköverkko',
      'Rovakaira',
      'Herrfors Nät-Verkko',
      'Seiverkot (Seinäjoki)',
      'Kokkolan Energiaverkot',
      'Rauman Energia Sähköverkko',
      'Nurmijärven Sähköverkko',
      'Nivos Verkot',
      'Ålands Elandelslag',
      'Kymenlaakson Sähköverkko',
      'Oulun Seudun Sähkö',
      'Parikkalan Valo',
      'Tornion Energia',
      'Keminmaan Energia',
      'Kronoby Elverk',
    ],
    known_gaps: [
      'Helen Sähköverkko (TLS handshake blocked)',
      'Tampereen Energia Sähköverkko (HTTP 401)',
      'Oulun Energia Sähköverkko (HTTP 401)',
      'Savon Voima Verkko (HTTP 401)',
      'Mariehamns Energi (no public outage map)',
      'Remaining small municipal/regional DSOs',
    ],
  },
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
    known_gaps: ['TEPCO Power Grid (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)'],
  },
  {
    country: 'JP',
    region: 'JP-CB',
    region_name: 'Chubu (Japan)',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Chubu Electric Power Grid (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)'],
  },
  {
    country: 'JP',
    region: 'JP-OK',
    region_name: 'Okinawa (Japan)',
    status: 'uncovered',
    estimated_customer_coverage_pct: 0,
    covered_utilities: [],
    known_gaps: ['Okinawa Electric Power (set JAPAN_EGRESS_PROXY_URL to route through a Japan egress proxy)'],
  },
];

export function getInternationalCoverage(): RegionCoverage[] {
  const hasJpProxy = Boolean(getJapanEgressProxyUrl());
  if (!hasJpProxy) return INTERNATIONAL_COVERAGE;

  return INTERNATIONAL_COVERAGE.map((entry) => {
    if (entry.region === 'JP-KT') {
      return { ...entry, status: 'full', estimated_customer_coverage_pct: 100, covered_utilities: ['TEPCO Power Grid (Tokyo / Kanto)'], known_gaps: [] };
    }
    if (entry.region === 'JP-CB') {
      return { ...entry, status: 'full', estimated_customer_coverage_pct: 100, covered_utilities: ['Chubu Electric Power Grid'], known_gaps: [] };
    }
    if (entry.region === 'JP-OK') {
      return { ...entry, status: 'full', estimated_customer_coverage_pct: 100, covered_utilities: ['Okinawa Electric Power (Okiden)'], known_gaps: [] };
    }
    return entry;
  });
}

// Energy Queensland TYPE is 'PLANNED' | 'UNPLANNED'; 'UNPLANNED' contains 'planned', so classify explicitly.
const IS_EQL_PLANNED = (props: Record<string, unknown>) => String(props.TYPE ?? '').trim().toUpperCase() === 'PLANNED';
const TASNETWORKS_FIELDS = { id: 'OBJECTID', customersAffected: 'CUSTOMERSAFFECTED', crewStatus: 'DISPATCHSTATUS', cause: 'REASON', municipality: 'AFFECTEDAREAS', area: 'AFFECTEDREGIONS' };
const ENERGEX_FIELDS = { id: 'EVENT_ID', customersAffected: 'CUSTOMERS_AFFECTED', crewStatus: 'STATUS', cause: 'REASON', municipality: 'SUBURBS', area: 'STREETS', startTime: 'START', etr: 'EST_FIX_TIME', updatedAt: 'EXTRACTED' };
const POWERCOR_FIELDS = { id: 'ORDER_ID', customersAffected: 'CUSTOMERS', cause: 'CAUSE', crewStatus: 'CREW_STATUS', municipality: 'TOWN', area: 'AREA', updatedAt: 'createDateTime' };
const AUSGRID_FIELDS = { id: 'WebId', customersAffected: 'Customers', cause: 'Cause', crewStatus: 'Status', municipality: 'LGA_NAME', area: 'Area', startTime: 'StartDateTime', etr: 'EstRestTime' };

export function createInternationalAdapters(): OutageAdapter[] {
  return [
    new UkpnAdapter(),
    new UkNgedAdapter(),
    new NorthernPowergridAdapter(),
    new UkSsenAdapter(),
    new UkSpenAdapter(),
    new UkEnwlAdapter(),
    new UkNieAdapter(),
    new ArcGisAdapter({ utility_id: 'ie-esb', utility_name: 'ESB Networks (Ireland)', country: 'IE', region: 'IE-ALL', featureLayerUrl: 'https://services2.arcgis.com/WRtfelnPg3R7bCEW/ArcGIS/rest/services/ESB_Outages/FeatureServer/0', isPlanned: (props) => String(props.Status ?? '').trim().toUpperCase() === 'P', fields: { id: 'OBJECTID', customersAffected: 'Customers', area: 'Fault_line', etr: 'Restore', crewStatus: 'Status' } }),
    new ArcGisAdapter({ utility_id: 'nl-liander', utility_name: 'Liander (Netherlands)', country: 'NL', region: 'NL-ALL', featureLayerUrl: 'https://services1.arcgis.com/v6W5HAVrpgSg3vts/ArcGIS/rest/services/IStoringen_Productie_V7/FeatureServer/0', where: "STORING_ENERGIESOORT='Elektriciteit' AND STORING_STATUS <> 'opgelost'", extraQueryParams: { maxAllowableOffset: '0.0005', geometryPrecision: '4' }, timeoutMs: 18_000, isPlanned: (props) => String(props.STORING_TYPE ?? '').trim().toUpperCase() === 'P', fields: { id: 'STORING_NUMMER', customersAffected: 'STORING_GETROFFEN_KLANTEN', customersAffectedText: 'STORING_GETROFFEN_KLANTEN', cause: 'STORING_OORZAAK', subCause: 'STORING_COMPONENT', crewStatus: 'STORING_STATUS', startTime: 'STORING_DATUM_GEMELD', etr: 'STORING_DATUM_SCHATTING', updatedAt: 'STORING_SERVICE_UPDATE', municipality: 'STORING_GETROFFEN_PLAATSEN', area: 'STORING_GETROFFEN_STRATEN' } }),
    new MonitorOsdPolandAdapter(),
    new ArcGisAdapter({ utility_id: 'ro-retele-electrice', utility_name: 'Rețele Electrice (Romania)', country: 'RO', region: 'RO-ALL', featureLayerUrl: 'https://services-eu1.arcgis.com/ZugzWQbNk6XT3BMo/arcgis/rest/services/OutagesMapViewLayer/FeatureServer/0', isPlanned: (props) => /planif|program|scheduled/i.test(`${String(props.causa_disa_en ?? '')} ${String(props.causa_disa ?? '')}`), fields: { id: 'outage_unique_code', customersAffected: 'num_cli_di', cause: 'causa_disa_en', subCause: 'causa_disa', municipality: 'provincia', area: 'descrizion', startTime: 'data_inter', etr: 'data_prev_en', updatedAt: 'dataultimo' } }),
    new ArcGisAdapter({ utility_id: 'au-energex', utility_name: 'Energex (SE Queensland)', country: 'AU', region: 'AU-QLD', layers: [{ featureLayerUrl: 'https://services.arcgis.com/bfVzktoY0OhzQCDj/ArcGIS/rest/services/VwEnergexOutages/FeatureServer/0', extraQueryParams: { maxAllowableOffset: '0.0005', geometryPrecision: '4' }, isPlanned: IS_EQL_PLANNED, fields: ENERGEX_FIELDS }, { featureLayerUrl: 'https://services.arcgis.com/bfVzktoY0OhzQCDj/ArcGIS/rest/services/VwEnergexOutages/FeatureServer/1', isPlanned: IS_EQL_PLANNED, fields: ENERGEX_FIELDS }] }),
    new ArcGisAdapter({ utility_id: 'au-ergon', utility_name: 'Ergon Energy Network (Regional Queensland)', country: 'AU', region: 'AU-QLD', layers: [{ featureLayerUrl: 'https://services.arcgis.com/33eHbTVqo7gtiCE8/arcgis/rest/services/VwErgonOutages/FeatureServer/0', extraQueryParams: { maxAllowableOffset: '0.0005', geometryPrecision: '4' }, isPlanned: IS_EQL_PLANNED, fields: ENERGEX_FIELDS }, { featureLayerUrl: 'https://services.arcgis.com/33eHbTVqo7gtiCE8/arcgis/rest/services/VwErgonOutages/FeatureServer/1', isPlanned: IS_EQL_PLANNED, fields: ENERGEX_FIELDS }] }),
    new ArcGisAdapter({ utility_id: 'au-powercor', utility_name: 'CitiPower & Powercor (Victoria)', country: 'AU', region: 'AU-VIC', layers: [{ featureLayerUrl: 'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/Powercor_Outages/FeatureServer/2', extraQueryParams: { maxAllowableOffset: '0.0005', geometryPrecision: '4' }, fields: POWERCOR_FIELDS }, { featureLayerUrl: 'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/Powercor_Outages/FeatureServer/1', fields: POWERCOR_FIELDS }] }),
    new ArcGisAdapter({ utility_id: 'au-ausnet', transformOutage: normalizeAusNetFeature, utility_name: 'AusNet Services (Victoria)', country: 'AU', region: 'AU-VIC', featureLayerUrl: 'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/AusNet_Outages/FeatureServer/0', fields: { id: 'incident', customersAffected: 'customerCount', outageType: 'type', cause: 'cause', crewStatus: 'incidentStatus', municipality: 'townName', area: 'LGA', startTime: 'unplannedStartTime', etr: 'latestEstimatedTimeToRestoratio', updatedAt: 'statusLastUpdated' } }),
    new ArcGisAdapter({ utility_id: 'au-western-power', utility_name: 'Western Power (WA)', country: 'AU', region: 'AU-WA', featureLayerUrl: 'https://services2.arcgis.com/tBLxde4cxSlNUxsM/arcgis/rest/services/WP_Outage_Prod/FeatureServer/0', extraQueryParams: { orderByFields: 'TIMEADDED DESC', resultRecordCount: '100', maxAllowableOffset: '0.001', geometryPrecision: '4' }, filterFeature: (props) => { const added = props.TIMEADDED; return typeof added === 'number' && added >= Date.now() - 36 * 3600 * 1000; }, fields: { id: 'INCIDENTREF', customersAffected: 'NOCUSTOMERSIMPACTED', outageType: 'PLANNEDOUTAGE', area: 'AFFECTED_AREA', updatedAt: 'TIMEADDED' } }),
    new ArcGisAdapter({ utility_id: 'au-ausgrid', utility_name: 'Ausgrid (NSW)', country: 'AU', region: 'AU-NSW', layers: [{ featureLayerUrl: 'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/NSW_AusGrid_Outages/FeatureServer/2', where: "WebId IS NOT NULL AND OutageDisplayType <> 'R'", extraQueryParams: { maxAllowableOffset: '0.0005', geometryPrecision: '4' }, filterFeature: (props) => props.WebId !== null && String(props.Status ?? '').trim().toLowerCase() !== 'restored', isPlanned: (props) => String(props.OutageDisplayType ?? '').trim().toUpperCase() === 'P', fields: AUSGRID_FIELDS }, { featureLayerUrl: 'https://services7.arcgis.com/si70weKpzPSa0BGV/arcgis/rest/services/NSW_AusGrid_Outages/FeatureServer/1', where: "WebId IS NOT NULL AND OutageDisplayType <> 'R'", filterFeature: (props) => props.WebId !== null && String(props.Status ?? '').trim().toLowerCase() !== 'restored', isPlanned: (props) => String(props.OutageDisplayType ?? '').trim().toUpperCase() === 'P', fields: AUSGRID_FIELDS }] }),
    new EndeavourEnergyAdapter(),
    new UnitedEnergyAdapter(),
    // AU-1: Jemena planned-outages table (planned only; live map feed is CloudFront geo-restricted outside AU)
    new AuJemenaAdapter(),
    new ArcGisAdapter({ utility_id: 'au-tasnetworks', utility_name: 'TasNetworks (Tasmania)', country: 'AU', region: 'AU-TAS', featureLayerUrl: 'https://services.thelist.tas.gov.au/arcgis/rest/services/Public/Infrastructure/MapServer/72', fields: TASNETWORKS_FIELDS }),
    // New Zealand (18 EDB feeds)
    new NzVectorAdapter(),
    new NzOrionAdapter(),
    new NzWellingtonElectricityAdapter(),
    new NzWelNetworksAdapter(),
    new NzTopEnergyAdapter(),
    new NzCentralinesAdapter(),
    new NzNorthpowerAdapter(),
    new NzPccOutageAdapter({
      utility_id: 'nz-mainpower',
      utility_name: 'MainPower NZ (North Canterbury)',
      url: 'https://outages.mainpower.co.nz/jobs?source=pcc&view=external',
      origin: 'https://outages.mainpower.co.nz',
      bbox: [172.0, -43.5, 174.1, -42.1],
      fallbackCenter: { lat: -43.3036, lng: 172.5981 },
      defaultMunicipality: 'Rangiora',
    }),
    new NzPccOutageAdapter({
      utility_id: 'nz-westpower',
      utility_name: 'Westpower (West Coast)',
      url: 'https://outages.westpower.co.nz/api/outages?public=1',
      origin: 'https://outages.westpower.co.nz',
      bbox: [168.5, -44.1, 172.1, -42.0],
      fallbackCenter: { lat: -42.4504, lng: 171.2108 },
      defaultMunicipality: 'Greymouth',
    }),
    new NzEaNetworksAdapter(),
    new NzNetworkTasmanAdapter(),
    new NzNetworkWaitakiAdapter(),
    new MilsoftOutageAdapter({
      utility_id: 'nz-marlborough',
      utility_name: 'Marlborough Lines',
      country: 'NZ',
      region: 'NZ-ALL',
      baseUrl: 'https://outagemap.marlboroughlines.co.nz',
      bbox: [173.1, -42.1, 174.4, -40.9],
      insecureTls: true,
    }),
    new NzCapOutageAdapter({
      utility_id: 'nz-waipa',
      utility_name: 'Waipa Networks (Cambridge & Te Awamutu)',
      feedUrl: 'https://outages.waipanetworks.co.nz/cap/feed.xml',
      bbox: [174.7, -38.3, 175.8, -37.7],
      fallbackCenter: { lat: -37.8894, lng: 175.4678 },
      defaultMunicipality: 'Cambridge',
    }),
    new NzCapOutageAdapter({
      utility_id: 'nz-alpine',
      utility_name: 'Alpine Energy (South Canterbury)',
      feedUrl: 'https://outages.alpineenergy.co.nz/cap/feed.xml',
      bbox: [169.8, -44.9, 171.5, -43.7],
      fallbackCenter: { lat: -44.397, lng: 171.2536 },
      defaultMunicipality: 'Timaru',
    }),
    new NzCapOutageAdapter({
      utility_id: 'nz-tlc',
      utility_name: 'The Lines Company (King Country)',
      feedUrl: 'https://ifstlc.tvd.co.nz/cap/feed.xml',
      bbox: [174.5, -39.6, 176.0, -38.1],
      fallbackCenter: { lat: -38.335, lng: 175.1644 },
      defaultMunicipality: 'Te Kūiti',
    }),
    // NZ-1
    new NzAuroraAdapter(),
    new NzFirstlightAdapter(),
    new CemigAdapter(),
    new BrCopelAdapter(),
    new BrEnelAdapter({
      utility_id: 'br-sp-enel',
      utility_name: 'Enel São Paulo',
      uf: 'SP',
      site: 'pt-saopaulo',
      bbox: [-24.05, -47.25, -23.15, -46.15],
      fallbackCenter: { lat: -23.5505, lng: -46.6333 },
    }),
    new BrEnelAdapter({
      utility_id: 'br-rj-enel',
      utility_name: 'Enel Rio',
      uf: 'RJ',
      site: 'pt',
      bbox: [-23.4, -44.9, -20.75, -40.95],
      fallbackCenter: { lat: -22.8832, lng: -43.1034 },
    }),
    new BrEnelAdapter({
      utility_id: 'br-ce-enel',
      utility_name: 'Enel Ceará',
      uf: 'CE',
      site: 'pt-ceara',
      bbox: [-7.86, -41.42, -2.78, -37.25],
      fallbackCenter: { lat: -3.7319, lng: -38.5267 },
    }),
    new BrLightAdapter(),
    new EdesurAdapter(),
    new EdenorAdapter(),
    new EnedisAdapter(),
    new EsEdistribucionAdapter(),
    new EsEredesAdapter(),
    new ItEdistribuzioneAdapter(),
    new ItEdynaAdapter(),
    // Gruppo Iren SmartPOD (public guasti/interruzioni JSON, POST {distributore})
    new IrenSmartPodAdapter({
      utility_id: 'it-ireti',
      utility_name: 'Ireti (Gruppo Iren)',
      country: 'IT',
      region: 'IT-ALL',
      distributore: 'IRETI S.p.A.',
      timezone: 'Europe/Rome',
      // Torino + metropolitan fringe / Valle Dora, and Parma
      territoryBbox: [44.6, 7.3, 45.3, 10.6],
    }),
    new IrenSmartPodAdapter({
      utility_id: 'it-asm-vercelli',
      utility_name: 'ASM Vercelli (Gruppo Iren)',
      country: 'IT',
      region: 'IT-21',
      distributore: 'ASM VERCELLI',
      timezone: 'Europe/Rome',
      // Comune di Vercelli
      territoryBbox: [45.25, 8.3, 45.4, 8.55],
    }),
    new BkwAdapter(),
    new NoElviaAdapter(),
    // Germany (Direct individual DSO APIs + Federal BBK NINA/MoWaS civil power alerts)
    new DeNetzeBwAdapter(),
    new DeSwmMunichAdapter(),
    new DeBbkNinaAdapter(),
    // Finland (22 direct individual DSO feeds — Caruna, 20 Trimble DMS DSOs, Ålands Elandelslag)
    new FiCarunaAdapter(),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-elenia',
      utility_name: 'Elenia Verkko',
      baseUrl: 'https://katkokartta.elenia.fi/kartta',
      homepageUrl: 'https://www.elenia.fi/sahkokatkot/sahkokatkokartta',
      bounds: [60.45, 21.63, 64.6, 29.6],
      fallbackCenter: { lat: 61.8, lng: 24.4 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-vantaa',
      utility_name: 'Vantaan Energia Sähköverkot',
      baseUrl: 'https://sahkokatkot.vantaanenergiasahkoverkot.fi',
      bounds: [60.24, 24.78, 60.4, 25.25],
      fallbackCenter: { lat: 60.2934, lng: 25.0378 },
      defaultMunicipality: 'Vantaa',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-turku',
      utility_name: 'Turku Energia Sähköverkot',
      baseUrl: 'https://keskeytyskartta.turkuenergia.fi',
      bounds: [60.33, 22.06, 60.57, 22.39],
      fallbackCenter: { lat: 60.4518, lng: 22.2666 },
      defaultMunicipality: 'Turku',
      insecureTls: true,
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-jse',
      utility_name: 'Järvi-Suomen Energia',
      baseUrl: 'https://utgweb.enerva.fi/keskeytyskartta_jse',
      homepageUrl: 'https://www.jseoy.fi/sahkokatkot/',
      bounds: [61.0, 25.49, 62.58, 29.7],
      fallbackCenter: { lat: 61.75, lng: 27.6 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-pks',
      utility_name: 'PKS Sähkönsiirto',
      baseUrl: 'https://utgweb.enerva.fi/keskeytyskartta_pkss',
      homepageUrl: 'https://www.pkssahkonsiirto.fi/hairiokartta/',
      bounds: [61.72, 27.88, 63.88, 31.59],
      fallbackCenter: { lat: 62.75, lng: 29.75 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-kajave',
      utility_name: 'Kajave',
      baseUrl: 'https://hairioinfo.kajave.fi/keskeytyskartta',
      homepageUrl: 'https://hairioinfo.kajave.fi/',
      bounds: [63.66, 25.97, 65.53, 30.56],
      fallbackCenter: { lat: 64.5, lng: 28.2 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-porvoo',
      utility_name: 'Porvoon Sähköverkko',
      baseUrl: 'https://keskeytyskartta.porvoonenergia.fi',
      bounds: [60.17, 25.27, 60.57, 26.18],
      fallbackCenter: { lat: 60.3923, lng: 25.6651 },
      defaultMunicipality: 'Porvoo',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-rovakaira',
      utility_name: 'Rovakaira',
      baseUrl: 'https://hairiotilanne.rvk.fi',
      bounds: [66.15, 24.1, 68.47, 28.65],
      fallbackCenter: { lat: 67.2, lng: 26.2 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-herrfors',
      utility_name: 'Herrfors Nät-Verkko',
      baseUrl: 'https://avbrottskarta.herrfors.fi',
      bounds: [63.14, 21.66, 64.24, 24.98],
      fallbackCenter: { lat: 63.67, lng: 23.1 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-seiverkot',
      utility_name: 'Seiverkot (Seinäjoki)',
      baseUrl: 'https://kartta.sen.fi/keskeytyskartta',
      homepageUrl: 'https://kartta.sen.fi/',
      bounds: [62.64, 22.68, 62.86, 23.09],
      fallbackCenter: { lat: 62.7903, lng: 22.8403 },
      defaultMunicipality: 'Seinäjoki',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-kokkola',
      utility_name: 'Kokkolan Energiaverkot',
      baseUrl: 'https://keskeytyskartta.kokkolanenergia.fi/keskeytyskartta',
      homepageUrl: 'https://keskeytyskartta.kokkolanenergia.fi/',
      bounds: [63.74, 22.74, 64.0, 23.36],
      fallbackCenter: { lat: 63.8385, lng: 23.1307 },
      defaultMunicipality: 'Kokkola',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-rauma',
      utility_name: 'Rauman Energia Sähköverkko',
      baseUrl: 'https://keskeytyskartta.raumanenergia.fi',
      bounds: [61.09, 21.21, 61.26, 21.65],
      fallbackCenter: { lat: 61.1272, lng: 21.5113 },
      defaultMunicipality: 'Rauma',
      insecureTls: true,
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-nurmijarvi',
      utility_name: 'Nurmijärven Sähköverkko',
      baseUrl: 'https://kartta.nurmijarvensahko.fi/keskeytyskartta',
      homepageUrl: 'https://kartta.nurmijarvensahko.fi/',
      bounds: [60.34, 24.55, 60.59, 25.03],
      fallbackCenter: { lat: 60.464, lng: 24.807 },
      defaultMunicipality: 'Nurmijärvi',
    }),
    // EU-1: six more direct Finnish Trimble DMS DSO maps (enerva.fi paths are per-DSO instances hosted by the vendor)
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-keminmaa',
      utility_name: 'Keminmaan Energia',
      baseUrl: 'https://kartta.keminmaanenergia.fi/OutageMap',
      homepageUrl: 'https://kartta.keminmaanenergia.fi/OutageMap/',
      bounds: [65.7, 24.3, 66.05, 25.05],
      fallbackCenter: { lat: 65.86, lng: 24.67 },
      defaultMunicipality: 'Keminmaa',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-kronoby',
      utility_name: 'Kronoby Elverk',
      baseUrl: 'https://avbrottskarta.kronobyelverk.fi/OutageMap',
      homepageUrl: 'https://kronobyelverk.fi/sv/avbrottskarta-sv/',
      bounds: [63.55, 22.8, 63.95, 23.7],
      fallbackCenter: { lat: 63.703, lng: 23.206 },
      defaultMunicipality: 'Kronoby',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-ksoy',
      utility_name: 'Kymenlaakson Sähköverkko',
      baseUrl: 'https://utgweb.enerva.fi/keskeytyskartta_ksoy',
      homepageUrl: 'https://www.ksoy.fi/sahkojakelun-tilanne/',
      bounds: [60.25, 25.15, 61.3, 28.0],
      fallbackCenter: { lat: 60.68, lng: 26.48 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-ossv',
      utility_name: 'Oulun Seudun Sähkö',
      baseUrl: 'https://utgweb.enerva.fi/keskeytyskartta_ossv',
      homepageUrl: 'https://www.oulunseudunsahko.fi/sahkoverkko/hairiokartta/',
      bounds: [64.45, 24.9, 65.15, 27.0],
      fallbackCenter: { lat: 64.8, lng: 25.96 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-pavo',
      utility_name: 'Parikkalan Valo',
      baseUrl: 'https://kartta.pavo.fi/outagemap',
      homepageUrl: 'https://parikkalanvalo.fi/vikatilanteet/',
      bounds: [61.2, 28.85, 61.95, 30.15],
      fallbackCenter: { lat: 61.59, lng: 29.48 },
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-tornio',
      utility_name: 'Tornion Energia',
      baseUrl: 'https://keskeytyskartta.tornio.fi/OutageMap',
      homepageUrl: 'https://keskeytyskartta.tornio.fi/',
      bounds: [65.7, 23.9, 66.1, 24.6],
      fallbackCenter: { lat: 65.827, lng: 24.229 },
      defaultMunicipality: 'Tornio',
    }),
    // Norway: Lede (Vestfold og Telemark) Trimble DMS outage map
    new TrimbleDmsOutageAdapter({
      utility_id: 'no-lede',
      utility_name: 'Lede',
      baseUrl: 'https://avbruddskart.lede.no/OutageMap',
      homepageUrl: 'https://lede.no/stromstans/kart-over-stromstanser/',
      bounds: [58.85, 7.6, 59.75, 10.6],
      fallbackCenter: { lat: 59.3, lng: 9.75 },
      country: 'NO',
      region: 'NO-ALL',
    }),
    // Portugal: E-REDES scheduled supply interruptions (planned only; OpenDataSoft open data, CC BY 4.0)
    new PtEredesPlannedAdapter(),
    // EU-2: Areti (Rome and Formello) fault + planned map, Skellefteå Kraft disturbances
    new ItAretiAdapter(),
    new SeSkekraftAdapter(),
    // EU-2: Hungarian planned outages from the operators' own public JSON
    new HuEonAdapter(),
    new HuMvmEmaszAdapter(),
    // EU-3: DEER Romania (18 counties, active + scheduled) and Veitur Iceland (electricity)
    new RoDeerAdapter(),
    new IsVeiturAdapter(),
    // EU-2 follow-up: HEDNO / DEDDIE planned interruptions and live faults (read-only GET, cached + rotating)
    new GrHednoAdapter(),
    // EU-3 leads: Elektrilevi (Estonia, Trimble DMS), Vattenfall Eldistribution, Göteborg Energi, Mälarenergi Elnät (Sweden)
    new TrimbleDmsOutageAdapter({
      utility_id: 'ee-elektrilevi',
      utility_name: 'Elektrilevi',
      baseUrl: 'https://rikkekaart.elektrilevi.ee',
      homepageUrl: 'https://www.elektrilevi.ee/en/katkestused/katkestuste-kaart',
      bounds: [57.4, 21.5, 59.9, 28.3],
      fallbackCenter: { lat: 59.437, lng: 24.7536 },
      country: 'EE',
      region: 'EE-ALL',
    }),
    new SeVattenfallAdapter(),
    new SeGoteborgAdapter(),
    new TrimbleDmsOutageAdapter({
      utility_id: 'se-malarenergi',
      utility_name: 'Mälarenergi Elnät',
      baseUrl: 'https://driftinfo.malarenergi.se/NisOutageMap',
      homepageUrl: 'https://www.malarenergi.se/avbrott/',
      bounds: [59.3, 15.6, 60.1, 17.2],
      fallbackCenter: { lat: 59.6099, lng: 16.5448 },
      country: 'SE',
      region: 'SE-U',
    }),
    new TrimbleDmsOutageAdapter({
      utility_id: 'fi-nivos',
      utility_name: 'Nivos Verkot',
      baseUrl: 'https://kartta.nivos.fi/OutageMap',
      homepageUrl: 'https://kartta.nivos.fi/',
      bounds: [60.47, 24.98, 60.99, 25.57],
      fallbackCenter: { lat: 60.635, lng: 25.32 },
      defaultMunicipality: 'Mäntsälä',
    }),
    // EU-4: Glitre Nett (Norway), Ellevio and Öresundskraft (Sweden), ZSD + VSD (Slovakia),
    // e-netz Südhessen (Germany), Begasa and Viesgo (Spain, EDP GCS JSON like es-eredes)
    new NoGlitreNettAdapter(),
    new SeEllevioAdapter(),
    new TrimbleDmsOutageAdapter({
      utility_id: 'se-oresundskraft',
      utility_name: 'Öresundskraft',
      baseUrl: 'https://driftinformation.oresundskraft.se/OutageMap',
      homepageUrl: 'https://www.oresundskraft.se/avbrottsinformation/',
      bounds: [55.95, 12.6, 56.35, 13.15],
      fallbackCenter: { lat: 56.05, lng: 12.7 },
      country: 'SE',
      region: 'SE-M',
    }),
    new SkVypadokElektrinyAdapter(),
    new DeEnetzSuedhessenAdapter(),
    new EsEredesAdapter({
      utility_id: 'es-begasa',
      utility_name: 'Begasa (EDP Spain)',
      url: 'https://storage.googleapis.com/apdes-prd-interactivemap-resources/outages/begasa/latests/outages.json',
      region: 'ES-LU',
      bbox: [42.4, -7.9, 43.8, -6.7],
    }),
    new EsEredesAdapter({
      utility_id: 'es-viesgo',
      utility_name: 'Viesgo (EDP Spain)',
      url: 'https://storage.googleapis.com/apdes-prd-interactivemap-resources/outages/viesgo/latests/outages.json',
      region: 'ES-CB',
      bbox: [41.8, -7.1, 43.5, -3.1],
    }),
    new FiAlandAdapter(),
    new JpHokkaidoAdapter(),
    new JpTohokuAdapter(),
    new JpHokurikuAdapter(),
    new JpKansaiAdapter(),
    new JpChugokuAdapter(),
    new JpShikokuAdapter(),
    new JpKyushuAdapter(),
    ...(getJapanEgressProxyUrl() ? [new JpTepcoAdapter(), new JpChubuAdapter(), new JpOkinawaAdapter()] : []),
  ];
}
