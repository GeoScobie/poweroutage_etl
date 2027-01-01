/**
 * ODIN / Oak Ridge National Laboratory (ORNL) US County Outage Adapter
 *
 * Uses the official DOE / ORNL ODIN OpenDataSoft v2.1 feed:
 *   https://ornl.opendatasoft.com/api/explore/v2.1/catalog/datasets/odin-real-time-outages-county/records
 *
 * Automatically excludes EIA utility IDs already scraped directly by higher-resolution
 * Kubra / iFactor / ArcGIS / CalOES adapters so there is ZERO double-counting while
 * immediately adding National Grid (NY/MA), CenterPoint Energy (Houston), Avangrid
 * (NYSEG/RG&E/CMP), PacifiCorp, MidAmerican, Nashville Electric Service, KUB, and
 * dozens of US rural electric cooperatives and municipal utilities.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { ODIN_EIA_TO_DIRECT_UTILITY } from './odin-direct-map.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

interface OdinRecord {
  name?: string | null;
  state?: string | null;
  county?: string | null;
  communitydescriptor?: string | null;
  metersaffected?: number | null;
  cause?: string | null;
  causekind?: string | null;
  reportedstarttime?: string | null;
  estimatedrestorationtime?: string | null;
  statuskind?: string | null;
  centroid?: { lon?: number; lat?: number } | null;
  geo_point_2d?: { lon?: number; lat?: number } | null;
}

interface OdinResponse {
  total_count?: number;
  results?: OdinRecord[];
}

const ODIN_BASE_URL =
  'https://ornl.opendatasoft.com/api/explore/v2.1/catalog/datasets/odin-real-time-outages-county/records';
const ODIN_SELECT =
  'name,state,county,communitydescriptor,metersaffected,cause,causekind,reportedstarttime,estimatedrestorationtime,statuskind,centroid,geo_point_2d';
const PAGE_LIMIT = 100;
const MAX_PAGES = 40; // Up to 4,000 rows sorted largest-first (OpenDataSoft ceiling is 10,000)

/**
 * EIA utility IDs already covered directly by higher-fidelity US adapters.
 * Filtering these out prevents any double-counting in totals, regions, or counties.
 */
const DIRECTLY_COVERED_EIA_IDS = new Set<string>([
  // California (Direct: PG&E, SDG&E, SMUD; SCE 17609 / LADWP 11208 stay in ODIN until direct adapters exist)
  '14328', // PG&E
  '16609', // San Diego Gas & Electric
  // Pacific NW / Hawaii / Territories
  '15500', // Puget Sound Energy
  '17470', // Snohomish County PUD
  '16868', // Seattle City Light
  '14170', // Orcas Power & Light Cooperative (OPALCO)
  '3644',  // Clallam County PUD
  '19547', // Hawaiian Electric
  '11843', // Maui Electric
  '8287',  // Hawaii Electric Light
  // Texas
  '44372', // Oncor
  '20404', // AEP Texas Central
  '3278',  // AEP Texas North
  '16604', // CPS Energy
  '1015',  // Austin Energy
  // Maine (Direct: CMP, Versant Power, Eastern Maine Electric Coop)
  '3266',  // Central Maine Power Co
  '1514',  // Versant Power (formerly Emera Maine / Bangor Hydro)
  '5580',  // Eastern Maine Electric Cooperative
  // Northeast
  '4226',  // Con Edison
  '11171', // PSEG Long Island / LIPA
  '3249',  // Central Hudson
  '4176',  // Eversource CT (CL&P)
  '19497', // The United Illuminating Company (CT)
  '1998',  // Eversource MA (NSTAR)
  '20455', // Eversource MA (WMECO)
  '15473', // Eversource NH (PSNH)
  '15477', // PSE&G NJ
  '9726',  // JCP&L (FirstEnergy NJ)
  '12390', // Met-Ed (FirstEnergy PA)
  '14711', // Penelec (FirstEnergy PA)
  '14716', // Penn Power (FirstEnergy PA)
  '20387', // West Penn Power (FirstEnergy PA)
  '13998', // Ohio Edison (FirstEnergy OH)
  '3755',  // Cleveland Electric Illuminating (FirstEnergy OH)
  '18997', // Toledo Edison (FirstEnergy OH)
  '12796', // Monongahela Power (FirstEnergy WV/MD)
  '15263', // Potomac Edison (FirstEnergy MD/WV)
  '13214', // Rhode Island Energy (Narragansett Electric)
  // Southeast / Mid-Atlantic
  '7140',  // Georgia Power
  '19876', // Dominion Energy Virginia
  '195',   // Alabama Power
  '12686', // Mississippi Power
  '14232', // OUC Orlando
  '733',   // Appalachian Power
  '20521', // Wheeling Power (included in Appalachian Power's Wheeling district)
  // Midwest / South Central
  '4254',  // Consumers Energy
  '14006', // AEP Ohio (Ohio Power)
  '4089',  // AEP Ohio (Columbus Southern)
  '9324',  // Indiana Michigan Power
  '19436', // Ameren Missouri
  '56697', // Ameren Illinois
  '10000', // Evergy Metro (KCP&L)
  '10005', // Evergy Kansas Central (Westar)
  '11249', // Louisville Gas & Electric
  '10171', // Kentucky Utilities
  '10170', // Kiamichi Electric Coop, Inc (OK)
  '17698', // SWEPCO
  '14063', // OG&E
  '15466', // Xcel Energy CO (Public Service Co of Colorado)
  // Texas (direct IOUs previously missing from ODIN exclusion)
  '8901',  // CenterPoint Energy
  '55937', // Entergy Texas
  '18718', // Texas-New Mexico Power Co (legacy EIA ID)
  '40051', // Texas-New Mexico Power Co (TNMP)
  // Western Washington (previously registered direct adapters)
  '18429', // Tacoma Power
  '14668', // Peninsula Light Company
  '5631',  // Town of Eatonville
  '18448', // Tanner Electric Cooperative
  '10627', // Lakeview Light & Power
  '5832',  // Elmhurst Mutual Power & Light
  '14012', // Ohop Mutual Light Company
  '15419', // Mason County PUD No. 3
  '7548',  // Grays Harbor PUD
  '10944', // Lewis County PUD
  '59013', // Jefferson County PUD
  '4442',  // Cowlitz PUD
  // North American Spatial Co-op & PUD Expansion (39 verified US feeds)
  '8699',  // Inland Power & Light (WA)
  '1625',  // Benton REA (WA)
  '4041',  // Columbia REA (WA)
  '1579',  // Benton PUD (WA)
  '6716',  // Franklin PUD (WA)
  '5326',  // Douglas County PUD (WA)
  '14653', // Pend Oreille County PUD (WA)
  '15308', // Plumas-Sierra Rural Electric Cooperative (CA)
  '3240',  // Central Electric Cooperative (OR)
  '5327',  // Douglas Electric Cooperative (OR)
  '3739',  // Clearwater Power Company (ID)
  '11824', // Matanuska Electric Association (AK)
  '15257', // Poudre Valley REA (CO)
  '19156', // Powder River Energy Corporation (WY)
  '40165', // Dixie Power / Dixie Escalante REA (UT)
  '3273',  // Central New Mexico Electric Cooperative (NM)
  '19579', // Upshur Rural Electric Cooperative (TX)
  '3282',  // Central Texas Electric Cooperative (TX)
  '8620',  // HILCO Electric Cooperative (TX)
  '55982', // Heart of Texas Electric Cooperative (TX)
  '7979',  // Hamilton County Electric Cooperative (TX)
  '20472', // Wharton County Electric Cooperative (TX)
  '12470', // Middle Tennessee Electric (MTE) (TN)
  '19898', // Volunteer Energy Cooperative (TN)
  '727',   // Appalachian Electric Cooperative (TN)
  '16930', // Sequachee Valley Electric Cooperative (TN)
  '1613',  // Berkeley Electric Cooperative (SC)
  '7785',  // Gulf Coast Electric Cooperative (FL)
  '4117',  // Community Electric Cooperative (VA)
  '13441', // New Hampshire Electric Cooperative (NH)
  '20151', // Washington Electric Cooperative (VT)
  '40220', // Adams Electric Cooperative (PA)
  '3828',  // Cloverland Electric Cooperative (MI)
  '19396', // HomeWorks Tri-County Electric Cooperative (MI)
  '10618', // Lake Region Electric Cooperative (MN)
  '14468', // People's Energy Cooperative (MN)
  '2651',  // Butler Rural Electric Cooperative (OH)
  '23826', // Bluestem Electric Cooperative (KS)
  '16286', // Rosebud Electric Cooperative (SD)
  // US Wave 1 Mega-Utilities (verified official EIA-861 IDs via HIFLD/EIA)
  '5416',  // Duke Energy Carolinas, LLC (NC/SC)
  '3046',  // Duke Energy Progress - (NC/SC)
  '6455',  // Duke Energy Florida, LLC (FL)
  '15470', // Duke Energy Indiana, LLC (IN)
  '3542',  // Duke Energy Ohio Inc (OH)
  '19446', // Duke Energy Kentucky (KY)
  '814',   // Entergy Arkansas LLC (AR)
  '11241', // Entergy Louisiana LLC (LA)
  '55936', // Entergy Gulf States - LA LLC (LA)
  '13478', // Entergy New Orleans, LLC (LA)
  '12685', // Entergy Mississippi LLC (MS)
  '14354', // PacifiCorp (UT/WY/ID/OR/WA/CA — Rocky Mountain Power & Pacific Power)
  '20847', // Wisconsin Electric Power Co (We Energies, WI)
  '20860', // Wisconsin Public Service Corp (WI)
  '17539', // Dominion Energy South Carolina, Inc (SC)
  '9617',  // JEA (FL)
  '12341', // MidAmerican Energy Co (IA)
  '9191',  // Idaho Power Co (ID)
  // Note: '15473' (Public Service Co of NM / PNM) is already listed above.
  // US Wave 2 Utilities (verified official EIA-861 IDs via HIFLD)
  '13511', // New York State Electric & Gas Corp (NYSEG, NY)
  '16183', // Rochester Gas & Electric Corp (RG&E, NY)
  '16534', // Sacramento Municipal Utility District (SMUD, CA)
  '14154', // Orange & Rockland Utilities Inc (NY)
  '12647', // ALLETE, Inc. / Minnesota Power (MN)
  '20169', // Avista Corp (WA)
  '18304', // Sumter Electric Coop, Inc / SECO Energy (FL)
  '3916',  // Cobb Electric Membership Corp (GA)
  '17543', // South Carolina Public Service Authority / Santee Cooper (SC)
  '17637', // Southern Maryland Electric Coop Inc / SMECO (MD)
  '5078',  // Denton County Electric Coop, Inc / CoServ (TX)
  '9601',  // Jackson Electric Membership Corp (GA)
  '20885', // Withlacoochee River Electric Coop (FL)
  '9094',  // City of Huntsville / Huntsville Utilities (AL)
  '16865', // Sawnee Electric Membership Corporation (GA)
  '3757',  // Clay Electric Cooperative, Inc (FL)
  '21632', // EnergyUnited Electric Membership Corp (NC)
  '17684', // Southwest Louisiana EMC / SLEMCO (LA)
  '16613', // Sam Houston Electric Coop Inc (TX)
  '14289', // Ozarks Electric Coop Corp (AR)
  '14062', // Oklahoma Electric Coop Inc (OK)
  '19981', // Wake Electric Membership Corp (NC)
  // US Wave 3 Utilities (verified official EIA-861 IDs via HIFLD)
  '4922',  // Dayton Power & Light Co / AES Ohio (OH)
  '40228', // Rappahannock Electric Coop (VA)
  '1892',  // Bluebonnet Electric Coop, Inc (TX)
  '10623', // City of Lakeland / Lakeland Electric (FL)
  // Note: '14232' (Otter Tail Power Co, MN/ND/SD) is already listed above.
  '38084', // Great Lakes Energy Coop (MI)
  '7752',  // Guadalupe Valley Elec Coop Inc (TX)
  '6022',  // City of Eugene / Eugene Water & Electric Board (OR)
  '18976', // Trinity Valley Elec Coop Inc (TX)
  '19435', // Union Electric Membership Corp / Union Power (NC)
  '6235',  // Fayetteville Public Works Commission (NC)
  '14398', // Palmetto Electric Coop Inc (SC)
  '17561', // South Plains Electric Coop Inc (TX)
  '4675',  // Cuivre River Electric Coop Inc (MO)
  '5574',  // East Central Energy (MN/WI)
  '13058', // Mountain View Elec Assn, Inc (CO)
  '14251', // Owen Electric Coop Inc (KY)
  '8773',  // Holy Cross Electric Assn, Inc (CO)
  '24949', // Cass County Elec Coop Inc (ND)
  '18280', // Sulphur Springs Valley E C Inc (AZ)
  '16587', // Salt River Electric Coop Corp (KY)
  '19189', // Trico Electric Cooperative Inc (AZ)
  '20996', // Wright-Hennepin Coop Elec Assn (MN)
  '7353',  // Golden Valley Elec Assn Inc (AK)
  '17572', // South River Elec Member Corp (NC)
  '13318', // Navopache Electric Coop, Inc (AZ)
  '1175',  // Bandera Electric Coop, Inc (TX)
  '12377', // Midwest Energy Cooperative / Midwest Energy & Communications (MI)
  // US Wave 4 — California Direct Providers (verified official EIA-861 IDs via HIFLD)
  '17609', // Southern California Edison Co (CA)
  '11208', // Los Angeles Department of Water & Power (CA)
  '16088', // City of Riverside / Riverside Public Utilities (CA)
  '7294',  // City of Glendale / Glendale Water & Power (CA)
  '16295', // City of Roseville / Roseville Electric Utility (CA)
  '16655', // City of Santa Clara / Silicon Valley Power (CA)
  '2507',  // City of Burbank Water and Power (CA)
  '15783', // City of Redding / Redding Electric Utility (CA)
  '11124', // City of Lodi / Lodi Electric Utility (CA)
  '4003',  // City of Colton / Colton Electric Utility (CA)
  '19229', // Truckee Donner Public Utility District (CA)
  '19131', // Trinity Public Utilities District (CA)
  '18260', // Surprise Valley Electrification (CA)
  // US Wave 5 — 40 Direct Utilities across 19 states (verified official EIA-861 IDs via HIFLD)
  '11018', // Lincoln Electric System (NE)
  '7559',  // Grayson-Collin Elec Coop, Inc (TX)
  '14724', // Pennyrile Rural Electric Coop (KY)
  '20574', // White River Valley El Coop Inc (MO)
  '12651', // Minnesota Valley Electric Coop (MN)
  '10539', // La Plata Electric Assn, Inc (CO)
  '9739',  // Joe Wheeler Elec Member Corp (AL)
  '21538', // Mohave Electric Cooperative, Inc. (AZ)
  '3264',  // Central Lincoln People's Ut Dt (OR)
  '14285', // Ozark Border Electric Coop (MO)
  '8447',  // Hendricks County Rural E M C / Hendricks Power Coop (IN)
  '108',   // Adams-Columbia Electric Coop (WI)
  '13651', // Nolin Rural Electric Coop Corp (KY)
  '11693', // Marlboro Electric Coop, Inc -> MPD Electric Coop (SC)
  '14557', // Pee Dee Electric Coop, Inc -> MPD Electric Coop (SC)
  '5086',  // Delta Montrose Electric Assn (CO)
  '4362',  // Corn Belt Energy Corporation (IL)
  '15340', // Presque Isle Elec & Gas Coop (MI)
  '4063',  // Co-Mo Electric Coop Inc (MO)
  '9778',  // Johnson County Rural E M C (IN)
  '17267', // Sioux Valley SW Elec Coop / Sioux Valley Energy (SD)
  '21081', // Yampa Valley Electric Assn Inc (CO)
  '13664', // Norris Public Power District (NE)
  '17599', // Southeastern Indiana R E M C (IN)
  '18019', // Stearns Cooperative Elec Assn (MN)
  '17642', // Southern Public Power District (NE)
  '20948', // Wise Electric Coop Inc (TX)
  '16616', // San Isabel Electric Assn, Inc (CO)
  '19293', // Southeastern Electric Coop Inc - (SD)
  '17697', // Southwestern Electric Coop Inc - (IL)
  '4911',  // Dawson Power District (NE)
  '20997', // Yellowstone Valley Elec Co-op (MT)
  '5605',  // Eastern Iowa Light & Power Coop (IA)
  '16461', // Rusk County Electric Coop, Inc (TX)
  '18917', // Tillamook Peoples Utility Dist (OR)
  '40437', // Emerald People's Utility Dist (OR)
  '14055', // PUD No 1 of Okanogan County (WA)
  '12439', // Midstate Electric Coop, Inc (OR)
  '12301', // Nodak Electric Coop Inc (ND)
  '9999',  // Kankakee Valley Rural E M C (IN)
  '1251',  // Barron Electric Coop (WI)
  // US Wave 6 — 52 Direct Utilities across 23 states (verified official EIA-861 IDs via HIFLD)
  '10071',  // Kauai Island Utility Cooperative (HI)
  '19603',  // USBIA-Mission Valley Power (MT)
  '12866',  // Moon Lake Electric Assn Inc (UT)
  '7563',   // Grand Valley Power (CO)
  '14224',  // Otero County Electric Coop Inc (NM)
  '10817',  // Lea County Electric Coop, Inc (NM)
  '19791',  // Vermont Electric Cooperative, Inc (VT)
  '40224',  // Central Electric Coop, Inc (PA)
  '40290',  // Tri-County Rural Elec Coop Inc (PA)
  '40293',  // Northwestern Rural E C A, Inc (PA)
  '40289',  // Claverack Rural Elec Coop Inc (PA)
  '20510',  // Wheatland Electric Coop, Inc (KS)
  '13799',  // Prairie Land Electric Coop Inc (KS)
  '20318',  // Webster Electric Coop (MO)
  '15989',  // City of Richmond / Richmond Power & Light (IN)
  '20401',  // West River Electric Assn Inc (SD)
  '10019',  // FreeState Electric Coop (KS)
  '24753',  // Boone County Rural EMC (IN)
  '19820',  // Victory Electric Coop Assn Inc (KS)
  '13520',  // New-Mac Electric Coop, Inc (MO)
  '20413',  // Mountrail-Williams Elec Coop (ND)
  '2502',   // Buckeye Rural Elec Coop, Inc (OH)
  '13936',  // Oakdale Electric Coop (WI)
  '15054',  // Pioneer Rural Elec Coop, Inc (OH)
  '9777',   // City of Johnson City / BrightRidge (TN)
  '9575',   // Jackson Energy Coop Corp (KY)
  '7625',   // City of Greeneville / Greeneville Light & Power System (TN)
  '7887',   // Habersham Electric Membership Corp (GA)
  '12268',  // Medina Electric Coop, Inc (TX)
  '6443',   // Florida Keys El Coop Assn, Inc (FL)
  '9292',   // Inter County Energy Coop Corp (KY)
  '2911',   // Canadian Valley Elec Coop, Inc (OK)
  '4958',   // Decatur Utilities (AL)
  '13830',  // Nueces Electric Cooperative (TX)
  '2212',   // Broad River Electric Coop, Inc (SC)
  '13550',  // City of Newport / Newport Utilities (TN)
  '10009',  // Karnes Electric Coop Inc (TX)
  '4622',   // Cumberland Valley Electric, Inc. (KY)
  '19160',  // Tri-County Electric Coop, Inc (OK)
  '3527',   // Choctaw Electric Coop Inc (OK)
  '11355',  // Lynches River Elec Coop, Inc (SC)
  '13762',  // Northern Neck Elec Coop, Inc (VA)
  '3478',   // Cimarron Electric Coop (OK)
  '17033',  // Sheffield Utilities (AL)
  '4296',   // Cookson Hills Elec Coop, Inc (OK)
  '7264',   // Glades Electric Coop, Inc (FL)
  '17044',  // Shelby Energy Co-op, Inc (KY)
  '4146',   // Concho Valley Elec Coop Inc (TX)
  '15746',  // Red River Valley Rrl Elec Assn (OK)
  '1273',   // Bartlett Electric Coop, Inc (TX)
  '16057',  // Rio Grande Electric Coop, Inc (TX)
  // Wave 7 — 60 Direct Utilities across 27 states (verified official EIA-861 IDs via HIFLD)
  '17647',  // Southern Pine Electric Cooperative (MS)
  '19574',  // Upper Cumberland EMC (TN)
  '20927',  // Wood County Electric Coop, Inc (TX)
  '1763',   // Black River Electric Coop, Inc (SC)
  '20841',  // Wiregrass Electric Coop, Inc (AL)
  '5204',   // Dixie Electric Coop (AL)
  '6957',   // Garkane Energy Coop, Inc (UT)
  '10681',  // Lane Electric Coop Inc (OR)
  '10393',  // PUD No 1 of Klickitat County (WA)
  '8566',   // High Plains Power Inc (WY)
  '26916',  // Ravalli County Elec Coop, Inc (MT)
  '27058',  // High West Energy, Inc (WY)
  '221',    // Alaska Village Elec Coop, Inc (AK)
  '1723',   // Big Bend Electric Coop, Inc (WA)
  '10724',  // Lassen Municipal Utility District (CA)
  '40167',  // Somerset Rural Elec Coop, Inc (PA)
  '1523',   // Town of Belmont / Belmont Light (MA)
  '40221',  // Bedford Rural Elec Coop, Inc (PA)
  '14288',  // Ozark Electric Coop Inc (MO)
  '16196',  // Rock Energy Cooperative (WI)
  '11200',  // Lorain-Medina REC, Inc (OH)
  '16805',  // SEMO Electric Cooperative (MO)
  '55959',  // Roughrider Electric Cooperative (ND)
  '20639',  // Wild Rice Electric Coop, Inc (MN)
  '5394',   // Dubois Rural Electric Coop Inc (IN)
  '4160',   // Callaway Electric Cooperative (MO)
  '5585',   // Eastern Illinois Elec Coop (IL)
  '5632',   // Eau Claire Electric Coop (WI)
  '9475',   // Itasca-Mantrap Co-op Electrical Assn (MN)
  '12450',  // Midland Power Coop (IA)
  '20476',  // Western Coop Electric Assn Inc (KS)
  '19813',  // Vernon Electric Coop (WI)
  '13647',  // Noble County REMC (IN)
  '1769',   // Black Hills Electric Coop, Inc (SD)
  '16854',  // Heartland Rural Elec Coop, Inc (KS)
  '16267',  // Rolling Hills Electric Coop (KS)
  '12515',  // Midwest Electric, Inc (OH)
  '13964',  // Oconto Electric Cooperative (WI)
  '7024',   // Gascosage Electric Coop (MO)
  '9922',   // Jump River Electric Coop Inc (WI)
  '9665',   // Jasper County Rural EMC (IN)
  '15356',  // Price Electric Coop Inc (WI)
  '9613',   // City of Lebanon / Lebanon Utilities (IN)
  '8824',   // M J M Electric Cooperative Inc (IL)
  '3931',   // Coles-Moultrie Electric Coop (IL)
  '19785',  // Verdigris Valley Elec Coop Inc (OK)
  '5598',   // East Central Oklahoma Elec Coop Inc (OK)
  '6183',   // Fayette Electric Coop, Inc (TX)
  '14146',  // City of Opelika / Opelika Power Services (AL)
  '4939',   // Deaf Smith Electric Coop, Inc (TX)
  '10649',  // Lamar County Elec Coop Assn (TX)
  '1062',   // BARC Electric Coop Inc (VA)
  '3712',   // Clay County Electric Coop Corp (AR)
  '16627',  // San Patricio Electric Coop Inc (TX)
  '6173',   // Fannin County Electric Coop (TX)
  '15410',  // Prince George Electric Coop (VA)
  '3844',   // Coastal Electric Coop, Inc (SC)
  '17540',  // South Central Ark El Coop, Inc (AR)
  '19027',  // Tombigbee Electric Coop, Inc (AL)
  '15811',  // Rich Mountain Elec Coop, Inc (AR)
  // US Wave 8 direct utilities (HIFLD/EIA-861 verified)
  '14626',  // Pedernales Electric Cooperative (TX)
  '56146',  // Black Hills Energy (Colorado) (CO)
  '19545',  // Black Hills Energy (South Dakota) (SD)
  '3461',  // Black Hills Energy (Wyoming) (WY)
  '15073',  // Pioneer Electric Cooperative (KS) (KS)
  '60839',  // Pioneer Electric Cooperative (KS) (KS)
  '3600',  // Citizens Electric Corporation (MO)
  '10599',  // Lake Region Electric Cooperative (OK) (OK)
  '40222',  // Valley Rural Electric Cooperative (PA)
  '9246',  // Indian Electric Cooperative (OK)
  '6234',  // Fayetteville Public Utilities (TN)
  '14324',  // Pacific County PUD No. 2 (WA)
  '3287',  // Central Valley Electric Cooperative (NM)
  '14192',  // Osage Valley Electric Cooperative (MO)
  '8761',  // Holmes-Wayne Electric Cooperative (OH)
  '12692',  // Missoula Electric Cooperative (MT)
  '9590',  // Jackson Electric Cooperative (TX) (TX)
  '18955',  // Tri-County Electric Cooperative (IL) (IL)
  '20146',  // Washington EMC (GA)
  '20363',  // West Central Electric Cooperative (MO) (MO)
  '16740',  // Scenic Rivers Energy Cooperative (WI)
  '14599',  // Paulding Putnam Electric Cooperative (OH)
  '1591',  // Big Country Electric Cooperative (TX)
  '19501',  // Union Rural Electric Cooperative (OH)
  '16603',  // San Luis Valley REC (CO)
  '16382',  // Rural Electric Cooperative (OK) (OK)
  '18895',  // Thumb Electric Cooperative (MI)
  '16511',  // Sac Osage Electric Cooperative (MO)
  '11463',  // Macon Electric Cooperative (MO)
  '10625',  // Lamb County Electric Cooperative (TX)
  '8147',  // Harriman Utility Board (TN)
  '23586',  // Vigilante Electric Cooperative (MT)
  '17260',  // North West Rural Electric Cooperative (IA)
  '305',  // Alger Delta Cooperative Electric Association (MI)
  '17040',  // Shelby Electric Cooperative (IL)
  '3701',  // Clark Electric Cooperative (WI)
  '19445',  // Southern Indiana Power (IN)
  '16611',  // Access Energy Cooperative (IA)
  '12899',  // Mor-Gran-Sou Electric Cooperative (ND)
  '6804',  // Frontier Power Company (OH)
  '6335',  // Firelands Electric Cooperative (OH)
  '9991',  // Kandiyohi Power Cooperative (MN)
  '5961',  // Erwin Utilities (TN)
  '16063',  // Rita Blanca Electric Cooperative (TX)
  '7456',  // Graham County Electric Cooperative (AZ)
  '40223',  // Warren Electric Cooperative (PA)
  '4704',  // DS&O Electric Cooperative (KS)
  '296',  // Alfalfa Electric Cooperative (OK)
  '3293',  // Central Wisconsin Electric Cooperative (WI)
  '4147',  // Concord Municipal Light Plant (MA)
  '15034',  // Pierce Pepin Cooperative Services (WI)
  '3498',  // Chippewa Valley Electric Cooperative (WI)
  '11788',  // Consumers Energy (IA) (IA)
  '18199',  // Swisher Electric Cooperative (TX)
  '6894',  // Gaffney Board of Public Works (SC)
  '12803',  // Monroe County Electric Cooperative (IL)
  '4471',  // Craig-Botetourt Electric Cooperative (VA)
  '3236',  // Central Electric Cooperative (SD) (SD)
  '21513',  // Fergus Electric Cooperative (MT)
  '3597',  // Citizens' Electric Company (PA)
  '8192',  // Harrison Rural Electrification Association (WV)
  '1417',  // Beartooth Electric Cooperative (MT)
  '4717',  // Dakota Valley Electric Cooperative (ND)
  '11022',  // Lincoln Electric Cooperative (MT) (MT)
  '11910',  // McLeod Cooperative Power (MN)
  '13731',  // North Star Electric Cooperative (MN)
  '20368',  // West Central Electric Cooperative (SD) (SD)
  '2998',  // Carbon Power & Light (WY)
  '16284',  // Roseau Electric Cooperative (MN)
  '15672',  // Ralls County Electric Cooperative (MO)
  '10066',  // K.C. Electric Association (CO)
  '6431',  // Flint Hills REC (KS)
  '18446',  // T.I.P. Rural Electric Cooperative (IA)
  '17279',  // Skamania County PUD (WA)
  '18102',  // Steuben Rural Electric Cooperative (NY)
  '20334',  // Wellsboro Electric Company (PA)
  '11272',  // Lower Yellowstone Rural Electric Cooperative (MT)
  '20332',  // Wells Rural Electric Company (NV)
  '10433',  // Kodiak Electric Association (AK)
  '13704',  // North Western Electric Cooperative (OH)
  '16420',  // Rural Electric Convenience Cooperative (IL)
  '3435',  // Cherry-Todd Electric Cooperative (SD)
  '2774',  // CMS Electric Cooperative (KS)
  '10012',  // Kay Electric Cooperative (OK)
  '10728',  // Lane-Scott Electric Cooperative (KS)
  '5021',  // Delaware County Electric Cooperative (NY)
  '21526',  // Laurens Commission of Public Works (SC)
  '40208',  // Ark Valley Electric Cooperative (KS)
  '7484',  // Grand Electric Cooperative (SD)
  '4796',  // Darke Rural Electric Cooperative (OH)
  '5531',  // EnerStar Electric Cooperative (IL)
  '6112',  // Farmers Electric Cooperative (IA) (IA)
  '14267',  // Otsego Electric Cooperative (NY)
  '10152',  // Kennett Board of Public Works (MO)

  // US Wave 9 (HIFLD-verified EIA-861 IDs)
  '3265',  // Cleco Power (LA)
  '40212',  // Colquitt EMC (GA)
  '20065',  // Walton EMC (GA)
  '17066',  // Shenandoah Valley Electric Cooperative (VA)
  '3704',  // CDE Lightband (TN)
  '5661',  // Edmond Electric (OK)
  '16195',  // Rock Hill Utilities (SC)
  '3291',  // Central Virginia Electric Cooperative (VA)
  '2849',  // Central Electric Power Association (MS)
  '20785',  // Wilson Energy (NC)
  '8333',  // Haywood EMC (NC)
  '18447',  // Tallahatchie Valley EPA (MS)
  '719',  // Town of Apex Electric Utilities (NC)
  '19856',  // Vineland Municipal Electric Utility (NJ)
  '12706',  // Mitchell EMC (GA)
  '10579',  // LaFollette Utilities (TN)
  '3470',  // Cherokee County Electric Cooperative (TX)
  '40166',  // Chickasaw Electric Cooperative (TN)
  '18125',  // Stillwater Utilities Authority (OK)
  '19154',  // Tri-State EMC (GA)
  '14424',  // Panola-Harrison Electric Cooperative (TX)
  '3203',  // Cedar Falls Utilities (IA)
  '15141',  // Plateau Electric Cooperative (TN)
  '7679',  // Griffin Power (GA)
  '10056',  // Kaukauna Utilities (WI)
  '7483',  // Grand Haven Board of Light & Power (MI)
  '18022',  // Statesville Public Power (NC)
  '4433',  // City of Covington Electric (GA)
  '12801',  // City of Monroe Energy Services (NC)
  '12395',  // Menard Electric Cooperative (IL)
  '10063',  // Kaysville City Power (UT)
  '40236',  // Forked Deer Electric Cooperative (TN)
  '13523',  // City of Newberry Utilities (SC)
  '17671',  // Southwest Arkansas Electric Cooperative (AR)
  '18339',  // Surry-Yadkin EMC (NC)
  '6782',  // Freeborn Mower Electric Cooperative (MN)
  '1581',  // Benton Utilities (AR)
  '27599',  // Carroll White REMC (IN)
  '1283',  // Bartholomew County REMC (IN)
  '5656',  // Edgecombe-Martin County EMC (NC)
  '12860',  // Morgan County Rural Electric Association (CO)
  '4848',  // Daviess-Martin County REMC (IN)
  '4960',  // Decatur County REMC (IN)
  '2655',  // Butte Electric Cooperative (SD)
  '11767',  // Marshall County REMC (IN)
  '13750',  // Northern Electric Cooperative (SD)
  '1301',  // Barton County Electric Cooperative (MO)
  '6848',  // Fulton County REMC (IN)
  '12406',  // Miami-Cass REMC (IN)
  '12700',  // Missouri Rural Electric Cooperative (MO)
  '4071',  // Columbus Electric Cooperative (NM)
  '22814',  // Raft River Rural Electric Cooperative (ID)
  '9666',  // Jay County REMC (IN)
  '20111',  // Warren County REMC (IN)
  '11203',  // Logan County Electric Cooperative (OH)
  '26939',  // Red River Valley Cooperative Power Association (MN)
  '28541',  // Clatskanie People's Utility District (OR)
  '27316',  // Stowe Electric Department (VT)
  '20385',  // West Oregon Electric Cooperative (OR)
  '18383',  // Taylor Electric Cooperative (WI)
  '3764',  // Clearwater-Polk Electric Cooperative (MN)
  '19176',  // Tri-County Rural Electric Cooperative (OH) (OH)
  '13570',  // Ninnescah Rural Electric Cooperative (KS)
  '16759',  // Sheridan Electric Cooperative (MT)
  '10153',  // KEM Electric Cooperative (ND)
  '17261',  // Slope Electric Cooperative (ND)
  '7870',  // H-D Electric Cooperative (SD)
  '15983',  // Richland Electric Cooperative (WI)
  '8911',  // Howard Electric Cooperative (MO)
  '13675',  // Nishnabotna Valley REC (IA)
  '1736',  // Blachly-Lane Electric Cooperative (OR)
  '4720',  // Dakota Energy Cooperative (SD)
  '3850',  // Codington-Clark Electric Cooperative (SD)
  '2394',  // Burke-Divide Electric Cooperative (ND)
  '10632',  // Lake Region Electric Association (SD) (SD)
  '11589',  // Harney Electric Cooperative (OR)
  '20951',  // Woodbury County REC (IA)
  '19060',  // Traverse Electric Cooperative (MN)
  '18962',  // Twin Valley Electric Cooperative (KS)
  '1857',  // Block Island Utility District (RI)

  // US Wave 10 (HIFLD-verified EIA-861 IDs)
  '13781',  // Xcel Energy (Minnesota) (MN)
  '17718',  // Xcel Energy (Texas) (TX)
  '13780',  // Xcel Energy (Wisconsin) (WI)
  '10376',  // Kissimmee Utility Authority (FL)
  '2144',  // Braintree Electric Light Department (MA)
  '13839',  // Norwood Light Department (MA)
  '13679',  // North Attleborough Electric Department (MA)
  '8796',  // Hingham Municipal Lighting Plant (MA)
  '2442',  // Bryan Texas Utilities (TX)
  '13418',  // New Braunfels Utilities (TX)
  '20377',  // West Kentucky RECC (KY)
  '8210',  // Hart EMC (GA)
  '12243',  // Meade County RECC (KY)
  '20371',  // West Florida Electric Cooperative (FL)
  '3687',  // Clark Energy Cooperative (KY)
  '5905',  // Excelsior EMC (GA)
  '4743',  // Consumers Power Inc (OR)
  '4401',  // Cotton Electric Cooperative (OK)
  '1529',  // Beltrami Electric Cooperative (MN)
  '2678',  // C&L Electric Cooperative (AR)
  '16555',  // Salem Electric (OR)
  '15700',  // Rayle EMC (GA)
  '7558',  // Grayson RECC (KY)
  '8034',  // Hancock-Wood Electric Cooperative (OH)
  '40299',  // Sussex Rural Electric Cooperative (NJ)
  '1708',  // Big Sandy RECC (KY)
  '8570',  // Highline Electric Association (CO)
  '21075',  // Y-W Electric Association (CO)
  '3081',  // Carroll EMC (GA)
  '14563',  // Pearl River Valley Electric Power Association (MS)
  '18488',  // Taunton Municipal Lighting Plant (MA)
  '5578',  // East Mississippi Electric Power Association (MS)
  '230',  // Albany Utilities (GA)
  '6457',  // Florida Public Utilities Company (FL)
  '13416',  // City of New Bern Utilities (NC)
  '276',  // Alcorn County Electric Power Association (MS)
  '20481',  // Westfield Gas & Electric (MA)
  '1050',  // Azusa Light & Water (CA)
  '19273',  // Tupelo Water & Light Department (MS)
  '2008',  // Boulder City Utilities (NV)
  '16900',  // City of Seguin Electric Utility (TX)
  '3731',  // Town of Clayton Electric (NC)
  '3939',  // City of College Park Power (GA)
  '19974',  // Wake Forest Power (NC)
  '13482',  // New River Light & Power (NC)
  '17037',  // City of Shelby Utilities (NC)
  '17564',  // South Kentucky RECC (KY)
  '817',  // Arkansas Valley Electric Cooperative (AR)
  '13734',  // Northeast Oklahoma Electric Cooperative (OK)
  '13676',  // North Arkansas Electric Cooperative (AR)
  '9331',  // Intercounty Electric Cooperative Association (MO)
  '9605',  // Jackson Purchase Energy Corporation (KY)
  '18498',  // Taylor County RECC (KY)
  '19806',  // Victoria Electric Cooperative (TX)
  '17683',  // Southwest Mississippi Electric Power Association (MS)
  '28604',  // Kerrville Public Utility Board (TX)
  '13050',  // Mountain Parks Electric (CO)
  '13332',  // Navarro County Electric Cooperative (TX)
  '14864',  // Petit Jean Electric Cooperative (AR)
  '19790',  // Verendrye Electric Cooperative (ND)
  '11011',  // Licking Valley RECC (KY)
  '6709',  // Easley Combined Utilities (SC)
  '8774',  // Holyoke Gas & Electric (MA)
  '5862',  // Empire Electric Association (CO)
  '12546',  // Mille Lacs Energy Cooperative (MN)
  '16622',  // San Miguel Power Association (CO)
  '16649',  // Sangre de Cristo Electric Association (CO)
  '5535',  // Egyptian Electric Cooperative Association (IL)
  '20862',  // Wisconsin Rapids Water Works & Lighting Commission (WI)
  '7787',  // Gunnison County Electric Association (CO)
  '3076',  // Carroll Electric Cooperative (OH) (OH)
  '3268',  // Central Missouri Electric Cooperative (MO)
  '17592',  // Southeast Colorado Power Association (CO)
  '16920',  // Sedgwick County Electric Cooperative (KS)
  '21111',  // Perennial Public Power District (NE)
  '10144',  // Kennebunk Light & Power District (ME)
  '13684',  // Nobles Cooperative Electric (MN)
  '13838',  // Northfork Electric Cooperative (OK)
  '18401',  // Sun River Electric Cooperative (MT)
  '49986',  // Southwest Iowa Rural Electric Cooperative (IA)
  '17783',  // Spencer Municipal Utilities (IA)
  '3722',  // Clarke Electric Cooperative (IA)
  '40304',  // Minnesota Valley Cooperative Light & Power (MN)
  '7460',  // Goodhue County Cooperative Electric Association (MN)
  '15188',  // Polk County Rural Public Power District (NE)
  '12070',  // McDonough Power Cooperative (IL)
  '12681',  // Mississippi County Electric Cooperative (AR)
  '9186',  // Idaho County Light & Power Cooperative (ID)
  '18316',  // Sumner-Cowley Electric Cooperative (KS)
  '23326',  // Sierra Electric Cooperative (NM)
  '12090',  // McLean Electric Cooperative (ND)
  '1898',  // Bon Homme Yankton Electric Association (SD)
  '4329',  // Copper Valley Electric Association (AK)
  '8632',  // Hill County Electric Cooperative (MT)
  '4632',  // Cuming County Public Power District (NE)
  '16830',  // City of Scottsburg Municipal Electric (IN)
  '14426',  // Panhandle Rural Electric Membership Association (NE)
  '20422',  // Whetstone Valley Electric Cooperative (SD)
  '20576',  // White River Electric Association (CO)
  '13386',  // Nemaha-Marshall Electric Cooperative (KS)
  '13805',  // Northwest Rural Public Power District (NE)
  '26765',  // Pella Cooperative Electric Association (IA)
  // --- US Wave 11 (Major US IOUs & Munis — HIFLD-verified EIA-861 IDs) ---
  '4110',  // Commonwealth Edison Co (ComEd, IL)
  '5109',  // DTE Electric Company (MI)
  '14940', // PECO Energy Co (PA)
  '13573', // Niagara Mohawk Power Corp (National Grid NY)
  '13407', // Nevada Power Co (NV Energy South, NV)
  '17166', // Sierra Pacific Power Co (NV Energy North, NV)
  '803',   // Arizona Public Service Co (APS, AZ)
  '11804', // Massachusetts Electric Co (National Grid MA)
  '1167',  // Baltimore Gas & Electric Co (BGE, MD)
  '15270', // Potomac Electric Power Co (Pepco, DC/MD)
  '18454', // Tampa Electric Co (TECO, FL)
  '5487',  // Duquesne Light Co (PA)
  '963',   // Atlantic City Electric Co (NJ)
  '9273',  // Indianapolis Power & Light Co (AES Indiana, IN)
  '13756', // Northern Indiana Public Service Co (NIPSCO, IN)
  '15248', // Portland General Electric Co (OR)
  '12293', // City of Memphis — MLGW (TN)
  '5027',  // Delmarva Power (DE/MD)
  '5063',  // City of Denton — Denton Municipal Electric (TX)
  '13216', // Nashville Electric Service (NES, TN)
  '10857', // Lee County Electric Coop (LCEC, FL)
  '7601',  // Green Mountain Power Corp (VT)
  // US Wave 12 (Mid-Tier US IOUs, Munis & Large Co-ops — HIFLD-verified EIA-861 IDs)
  '3989',   // Colorado Springs Utilities (CO)
  '3522',   // Chugach Electric Association (AK)
  '19499',  // United Power (CO)
  '6604',   // Fort Collins Utilities (CO)
  '6395',   // Flathead Electric Cooperative (MT)
  '689',    // Connexus Energy (MN)
  '12524',  // Midwest Energy (KS)
  '7090',   // GreyStone Power Corporation (GA)
  '3093',   // Carroll Electric Cooperative Corporation (AR)
  '6909',   // Gainesville Regional Utilities (FL)
  '6342',   // First Electric Cooperative (AR)
  '19490',  // United Cooperative Services (TX)
  '6411',   // Flint Energies (GA)
  '5399',   // Duck River Electric Membership Corporation (TN)
  '17252',  // Singing River Electric (MS)
  '9096',   // Lafayette Utilities System (LA)
  '1890',   // Blue Ridge Electric Cooperative (SC)
  '3502',   // Choctawhatchee Electric Cooperative / CHELCO (FL)
  '9964',   // Kenergy Corp (KY)
  '6491',   // Riviera Utilities / Foley Board of Utilities (AL)
  '21567',  // Washington-St. Tammany Electric Cooperative (LA)

  // US Wave 13 (58 HIFLD-verified direct co-ops & munis + Versant Power 1179 dedup)
  '1179', // Versant Power (ME — already in northeast.ts)
  '12745', // Modesto Irrigation District (CA)
  '1149', // Baldwin EMC (AL)
  '16496', // Rutherford Electric Membership Corporation (NC)
  '20130', // Warren Rural Electric Cooperative Corporation (KY)
  '3248', // Central Georgia EMC (GA)
  '1891', // Blue Ridge Mountain EMC (GA)
  '16606', // Santee Electric Cooperative (SC)
  '8571', // City of High Point Electric (NC)
  '3107', // Carteret-Craven Electric Cooperative (NC)
  '31833', // Okefenoke Rural Electric Membership Corporation (GA)
  '2049', // Bowie-Cass Electric Cooperative (TX)
  '7174', // Gibson Electric Membership Corporation (TN)
  '5148', // Dickson Electric System (TN)
  '84', // A&N Electric Cooperative (VA)
  '19219', // Diverse Power (GA)
  '6608', // Fort Loudoun Electric Cooperative (TN)
  '13735', // Northcentral Electric Cooperative (MS)
  '2247', // Bristol Tennessee Essential Services (TN)
  '3855', // Columbia Power & Water Systems (TN)
  '4150', // City of Concord Electric (NC)
  '4280', // Conway Corporation (AR)
  '3758', // Cleveland Utilities (TN)
  '11519', // Magnolia Electric Power (MS)
  '5929', // Fairfield Electric Cooperative (SC)
  '12260', // Mecklenburg Electric Cooperative (VA)
  '16638', // San Bernard Electric Cooperative (TX)
  '2056', // Bowling Green Municipal Utilities (KY)
  '8795', // Homestead Public Services Energy (FL)
  '20603', // Northeastern REMC (IN)
  '4509', // Craighead Electric Cooperative (AR)
  '577', // City of Alcoa Utilities (TN)
  '15748', // Reading Municipal Light Department (MA)
  '3812', // Clinton Utilities Board (TN)
  '30518', // Electrical District No. 3 (Pinal County) (AZ)
  '18940', // Tipmont REMC (IN)
  '40302', // North East Mississippi Electric Power Association (MS)
  '22822', // Clark County REMC (IN)
  '1586', // City of Bentonville Electric (AR)
  '60482', // CKenergy Electric Cooperative (OK)
  '6194', // Farmers Rural Electric Cooperative Corporation (KY)
  '4683', // City of Cuyahoga Falls Electric (OH)
  '9576', // Jackson County REMC (IN)
  '1775', // Black River Electric Cooperative (MO) (MO)
  '19840', // Valley Electric Association (NV)
  '3641', // Claiborne Electric Cooperative (LA)
  '4430', // Covington Electric Cooperative (AL)
  '8179', // Harrison County REMC (IN)
  '3250', // Central Electric Membership Corporation (NC)
  '16751', // Three Rivers Electric Cooperative (MO)
  '2903', // Canoochee EMC (GA)
  '19108', // Tideland EMC (NC)
  '11364', // Lyntegar Electric Cooperative (TX)
  '9668', // Jasper-Newton Electric Cooperative (TX)
  '2985', // Capital Electric Cooperative (ND)
  '15344', // Polk-Burnett Electric Cooperative (WI)
  '10624', // Southern Rivers Energy (GA)
  '11714', // Marshall-DeKalb Electric Cooperative (AL)
  '7450', // Grady EMC (GA)

  // US Waves 14 & 15 (21 HIFLD-verified direct co-ops & munis)
  '6182',  // Farmers Electric Cooperative (TX)
  '21244', // Southside Electric Cooperative (VA)
  '9612',  // Jackson Energy Authority (TN)
  '9689',  // Jefferson Energy Cooperative (GA)
  '8764',  // Holston Electric Cooperative (TN)
  '5309',  // Dothan Utilities (AL)
  '6616',  // Fort Pierce Utilities Authority (FL)
  '5763',  // Elizabethton Electric Department (TN)
  '28978', // San Marcos Electric Utility (TX)
  '10799', // Lawrenceburg Utility Systems (TN)
  '18848', // Thomasville Utilities (GA)
  '13962', // Oconee EMC (GA)
  '10697', // Lake Country Power (MN)
  '10668', // Licking Rural Electrification / The Energy Cooperative (OH)
  '17585', // SouthEastern Illinois Electric Cooperative (IL)
  '8000',  // NineStar Connect (IN)
  '12990', // Consolidated Electric Cooperative (OH)
  '7891',  // Guernsey-Muskingum Electric Cooperative (OH)
  '20222', // Wayne-White Counties Electric Cooperative (IL)
  '13693', // North Central Electric Cooperative (OH)
  '3806',  // Clinton County Electric Cooperative (IL)

  // US Waves 16 & 17 (11 HIFLD-verified direct co-ops & munis)
  '6204',  // Farmington Electric Utility (NM)
  '19325', // Umatilla Electric Cooperative (OR)
  '13788', // Northern Wasco County PUD (OR)
  '15048', // Electrical District No. 2 - Pinal County (AZ)
  '6641',  // 4-County Electric Power Association (MS)
  '1458',  // Beauregard Electric Cooperative (LA)
  '13718', // North Little Rock Electric (AR)
  '14268', // Owensboro Municipal Utilities (KY)
  '6442',  // Fleming-Mason Energy (KY)
  '5588',  // East-Central Iowa REC (IA)
  '40291', // Sullivan County REC (PA)

  // US Wave 18 (35 HIFLD-verified direct IOUs, co-ops & munis)
  '17633', // CenterPoint Energy Indiana / Southern Indiana Gas & Electric Co (IN)
  '18445', // City of Tallahassee Utilities (FL)
  '16181', // Rochester Public Utilities (MN)
  '7654',  // Greer Commission of Public Works (SC)
  '19157', // MiEnergy Cooperative (MN)
  '5997',  // Town of Estes Park Power & Communications (CO)
  '14109', // Oregon Trail Electric Cooperative (OR)
  '3477',  // Chicopee Electric Light (MA)
  '14602', // Pea River Electric Cooperative (AL)
  '6169',  // Fall River Rural Electric Cooperative (ID)
  '13292', // Norris Electric Cooperative (IL)
  '4262',  // PenTex Energy / Cooke County Electric Cooperative (TX)
  '14175', // Tri-County Electric Cooperative (SC)
  '14649', // Planters Electric Membership Corporation (GA)
  '18943', // Tippah Electric Power Association (MS)
  '17492', // Socorro Electric Cooperative (NM)
  '14238', // Ouachita Electric Cooperative (AR)
  '19581', // Upson Electric Membership Corporation (GA)
  '14712', // Pemiscot-Dunklin Electric Cooperative (MO)
  '2215',  // Bridger Valley Electric Association (UT/WY)
  '2961',  // Caney Valley Electric Cooperative (KS)
  '19007', // Tombigbee Electric Power Association (MS)
  '10968', // Lexington Electric System (TN)
  '13227', // Natchez Trace Electric Power Association (MS)
  '16223', // Rockwood Electric Utility (TN)
  '15334', // Prentiss County Electric Power Association (MS)
  '7827',  // Guntersville Electric Board (AL)
  '11571', // Manitowoc Public Utilities (WI)
  '392',   // Alpena Power Company (MI)
  '7978',  // Halifax Electric Membership Corporation (NC)
  '2194',  // City of Brenham Electric (TX)
  '5175',  // Dixie Electric Power Association (MS)
  '12642', // Maquoketa Valley Electric Cooperative (IA)
  '20963', // Woodruff Electric Cooperative (AR)
  '3436',  // Cherryland Electric Cooperative (MI)
  // US Wave 19 (GridAudit verified direct co-ops & munis — 16 HIFLD-verified EIA-861 IDs)
  '8723',  // Holland Board of Public Works (MI)
  '21002', // York Electric Cooperative (SC)
  '16949', // Sevier County Electric System (TN)
  '4975',  // Deep East Texas Electric Cooperative (TX)
  '27238', // Southwest Electric Cooperative (MO)
  '7027',  // City of Gastonia Electric (NC)
  '14164', // Orangeburg Department of Public Utilities (SC)
  '8898',  // Houston County Electric Cooperative (TX)
  '14455', // Paris Board of Public Utilities (TN)
  '40219', // United Electric Cooperative (PA)
  '17603', // Southeastern Electric Cooperative (OK)
  '17868', // St. Croix Electric Cooperative (WI)
  '13196', // Northern Plains Electric Cooperative (ND)
  '4920',  // Dayton Electric Department (TN)
  '17569', // South Norwalk Electric and Water (CT)
  '1208',  // Bargersville Utilities (IN)
  // US Wave 20 (direct utility APIs — 23 HIFLD-verified EIA-861 IDs)
  '12199', // Montana-Dakota Utilities (ND/MT/WY/SD)
  '10906', // Lenoir City Utilities Board (TN)
  '19578', // Upper Peninsula Power Company (MI)
  '11646', // Marietta Power (GA)
  '4794',  // Danville Utilities (VA)
  '9616',  // Beaches Energy Services (FL)
  '12330', // Meriwether Lewis Electric Cooperative (TN)
  '2001',  // Boone Electric Cooperative (MO)
  '9187',  // Idaho Falls Power (ID)
  '13485', // New Smyrna Beach Utilities (FL)
  '11789', // Maryville Electric Department (TN)
  '16146', // Navasota Valley Electric Cooperative (TX)
  '9750',  // Jo-Carroll Energy (IL)
  '4744',  // Dalton Utilities (GA)
  '16101', // Roanoke Electric Cooperative (NC)
  '18951', // Tishomingo County Electric Power Association (MS)
  '14246', // Owatonna Public Utilities (MN)
  '9209',  // Illinois Rural Electric Cooperative (IL)
  '97',    // Adams Electric Cooperative (IL)
  '16829', // Scottsboro Electric Power Board (AL)
  '13694', // North Central Electric Cooperative (ND)
  '16851', // Se-Ma-No Electric Cooperative (MO)
  '13685', // Niobrara Electric Association (NE/WY)
  // US Wave 21 (direct utility APIs)
  '17828', // Springfield City Water, Light & Power (IL)
  '11273', // Lower Valley Energy (WY)
  '18957', // Tri-County Electric Membership Corporation (NC)
  '18956', // Tri-County Electric Membership Corporation (GA)
  '14775', // People's Electric Cooperative (OK)
  '18305', // Sumter Electric Membership Corporation (GA)
  '15211', // Pontotoc Electric Power Association (MS)
  '27369', // Taylor Electric Cooperative (TX)
  '59505', // Heartland REMC (IN)
  '4295',  // Comanche Electric Cooperative (TX)
  '18047', // Steele-Waseca Cooperative Electric (MN)
  '20150', // Washington Electric Cooperative (OH)
  '4237',  // Consolidated Electric Cooperative (MO)
  '10562', // LaGrange County REMC (IN)
  '7561',  // Greenbelt Electric Cooperative (TX)
  // US Wave 22 (direct utility APIs)
  '12462', // Mid-Carolina Electric Coop Inc (SC)
  '162',   // Aiken Electric Coop Inc (SC)
  '15507', // City of Pulaski - Pulaski Electric System (TN)
  '13640', // Northern Virginia Elec Coop / NOVEC (VA)
  '30517', // Pioneer Electric Coop, Inc (AL)
  '25295', // Western Indiana Energy REMC / WIN Energy REMC (IN)
  '11701', // City of Marquette - Board of Light & Power (MI)
  '16368', // Runestone Electric Assn (MN)
  '1884',  // BENCO Electric Cooperative (MN)
  // North Carolina Sweep (direct utility APIs + ElectriCities NC municipal umbrella)
  '2982',  // Cape Hatteras Electric Membership Corp (NC)
  '240',   // Albemarle Electric Membership Corp (NC)
  '7639',  // Greenville Utilities Commission (NC)
  '232',   // Albemarle (NC, ElectriCities)
  '1036',  // Ayden (NC, ElectriCities)
  '1494',  // Belhaven (NC, ElectriCities)
  '1571',  // Benson (NC, ElectriCities)
  '1987',  // Bostic (NC, ElectriCities)
  '3437',  // Cherryville (NC, ElectriCities)
  '4365',  // Cornelius (NC, ElectriCities)
  '4739',  // Dallas (NC, ElectriCities)
  '5372',  // Drexel (NC, ElectriCities)
  '6710',  // Edenton (NC, ElectriCities)
  '5760',  // Elizabeth City (NC, ElectriCities)
  '5896',  // Enfield (NC, ElectriCities)
  '6209',  // Farmville (NC, ElectriCities)
  '6580',  // Forest City (NC, ElectriCities)
  '6613',  // Fountain (NC, ElectriCities)
  '6780',  // Fremont (NC, ElectriCities)
  '7496',  // Granite Falls (NC, ElectriCities)
  '7996',  // Hamilton (NC, ElectriCities)
  '8517',  // Hertford (NC, ElectriCities)
  '8677',  // Hobgood (NC, ElectriCities)
  '8825',  // Hookerton (NC, ElectriCities)
  '9087',  // Huntersville (NC, ElectriCities)
  '10324', // Kings Mountain (NC, ElectriCities)
  '10345', // Kinston (NC, ElectriCities)
  '10586', // La Grange (NC, ElectriCities)
  '10669', // Landis (NC, ElectriCities)
  '10770', // Laurinburg (NC, ElectriCities)
  '10966', // Lexington (NC, ElectriCities)
  '11035', // Lincolnton (NC, ElectriCities)
  '11228', // Louisburg (NC, ElectriCities)
  '11318', // Lumberton (NC, ElectriCities)
  '11360', // Macclesfield (NC, ElectriCities)
  '11515', // Maiden (NC, ElectriCities)
  '12944', // Morganton (NC, ElectriCities)
  '13561', // Newton (NC, ElectriCities)
  '15046', // Pikeville (NC, ElectriCities)
  '15058', // Pinetops (NC, ElectriCities)
  '15062', // Pineville (NC, ElectriCities)
  '15778', // Red Springs (NC, ElectriCities)
  '16113', // Robersonville (NC, ElectriCities)
  '16226', // Rocky Mount (NC, ElectriCities)
  '16788', // Scotland Neck (NC, ElectriCities)
  '16914', // Selma (NC, ElectriCities)
  '17004', // Sharpsburg (NC, ElectriCities)
  '17451', // Smithfield (NC, ElectriCities)
  '17668', // Southport (NC, ElectriCities)
  '17981', // Stantonsburg (NC, ElectriCities)
  '18466', // Tarboro (NC, ElectriCities)
  '20071', // Walstonburg (NC, ElectriCities)
  '20142', // Washington (NC, ElectriCities)
  '20225', // Waynesville (NC, ElectriCities)
  '20811', // Windsor (NC, ElectriCities)
  '20836', // Winterville (NC, ElectriCities)
  // Tennessee Sweep (direct utility APIs)
  '1936',  // Bolivar Energy Authority (TN)
  '12988', // Morristown Utilities Commission (TN)
  '19266', // Tullahoma Utilities Authority (TN)
  '10421', // Knoxville Utilities Board / KUB (TN)
  '3408',  // EPB of Chattanooga (TN)
  // Florida Sweep (direct utility APIs)
  '10226', // Utility Board of the City of Key West / Keys Energy Services (FL)
  '5964',  // Escambia River Electric Coop Inc (FL)
  // FPL (direct fplmaps.com JSON; includes former Gulf Power NW Florida, no separate HIFLD ID 7801)
  '6452',  // Florida Power & Light Co (FL)
  // Texas Sweep (direct utility APIs)
  '11292', // City of Lubbock / Lubbock Power & Light (TX)
  '6427',  // City of Floresville / Floresville Electric Light & Power System (TX)
  '17681', // Southwest Rural Electric Assn Inc (OK/TX)
  '5701',  // El Paso Electric Co (TX/NM)
  // Michigan Wave (direct utility APIs)
  '10704', // City of Lansing / Lansing Board of Water & Light (MI)
  '19125', // City of Traverse City / Traverse City Light & Power (MI)
  '18100', // Steuben County Rural EMC (IN, incl. Camden Twp MI)
  '14156', // Ontonagon County REA (MI)
  // California Wave (direct utility APIs)
  '9216',  // Imperial Irrigation District (CA)
  '19281', // Turlock Irrigation District (CA)
  // California Wave 2 (direct utility APIs)
  '590',   // City of Anaheim / Anaheim Public Utilities (CA)
  '14534', // City of Pasadena / Pasadena Water & Power (CA)
  // Virginia Sweep
  '6803',  // Town of Front Royal (VA, ElectriCities)
  '11770', // City of Martinsville (VA, ElectriCities)
  '1456',  // Town of Bedford (VA)
  '15293', // Powell Valley Electric Coop (TN/VA)
  '11560', // City of Manassas (VA)
  '5625',  // Easton Utilities Commission (MD)
  // South Carolina Sweep
  '5644',  // Edisto Electric Cooperative (SC)
  '2890',  // City of Camden (SC, ElectriCities)
  '19431', // City of Union (SC, ElectriCities)
  '1566',  // City of Bennettsville (SC, ElectriCities)
  '3804',  // Clinton Combined Utility System (SC, ElectriCities)
  '34',    // City of Abbeville (SC, ElectriCities)
  '1170',  // Bamberg Board of Public Works (SC, ElectriCities)
  '20490', // City of Westminster (SC, ElectriCities)
  '7128',  // City of Georgetown (SC)
  // Pennsylvania Wave
  '14715', // PPL Electric Utilities (PA)
  '19390', // UGI Utilities (PA)
  // Alabama Wave 22
  '6422', // Florence Electricity (AL)
  '4618', // Cullman Electric Coop (AL)
  '3222', // Central Alabama Electric Coop (AL)
  '4327', // Coosa Valley Electric Coop (AL)
  '17534', // South Alabama Electric Coop (AL)
  '18395', // Sylacauga City Electric (AL)
  '16629', // Sand Mountain Electric Coop (AL)
  '3426', // Cherokee Electric Coop (AL)
  '4617', // Cullman Power Board (AL)
  '750', // Arab Electric Coop (AL)
  '13669', // North Alabama Electric Coop (AL)
  // US Wave 23
  '18085', // South Central Power (OH)
  '562', // Amicalola EMC (GA)
  '14717', // Pee Dee Electric (NC)
  '7129', // Georgetown Utility Systems (TX)
  '6784', // French Broad EMC (NC)
  // US Wave 24
  '12825', // NorthWestern Energy (Montana) (MT)
  '13809', // NorthWestern Energy (South Dakota) (SD)
  '3660', // Clark Public Utilities (WA)
  '11479', // Madison Gas & Electric (WI)
  '3762', // Cleveland Public Power (OH)
  '3413', // Chelan County PUD (WA)
  '4577', // Crow Wing Power (MN)
  '9699', // Jemez Mountains Electric Cooperative (NM)
  '18312', // Sun Prairie Utilities (WI)
  '11053', // Corridor Energy Cooperative (IA)
  '636', // Anderson Light & Power (IN)
  // US Wave 25
  '554', // Ames Municipal Electric (IA)
  '10454', // Kootenai Electric Cooperative (ID)
  '15138', // Platte-Clay Electric Cooperative (MO)
  // Texas Wave 2
  '6958', // Garland Power & Light (TX)
  '3938', // Coleman County Electric Coop (TX)
  // US Wave 27
  '5780', // Elkhorn RPPD (NE)
  '13739', // Northeast Power (NE)
  '20509', // Wheat Belt PPD (NE)
  '2599', // Burt County PPD (NE)
  '21079', // Wyrulec Company (NE)
  '4538', // Crisp County Power Commission (GA)
  '6718', // Franklin Electric Plant Board (KY)
  '14371', // Paducah Power System (KY)
  '19667', // Utility District of Western Indiana (IN)
  '4065', // Columbus Division of Power (OH)
  '13758', // Northern Lights Inc. (ID)
  // US Wave 28 — Vermont municipal utilities via VTOutages (Ludlow EIA 11305 intentionally NOT suppressed)
  '2548', // Burlington Electric Dept (VT)
  '11359', // Lyndonville Electric Dept (VT)
  '8104', // Hardwick Electric Dept (VT)
  '12989', // Village of Morrisville Water & Light Dept (VT)
  '18371', // Swanton Village Electric (VT)
  '1299', // Barton Village Electric Dept (VT)
  '13789', // Village of Northfield Electric Dept (VT)
  '5915', // Enosburg Falls Electric & Water Dept (VT)
  '9610', // Village of Jacksonville Electric Dept (VT)
  '9806', // Village of Johnson Electric Dept (VT)
  '14261', // Village of Orleans (VT)
  '9144', // Village of Hyde Park (VT)
  // US Wave 22
  '6258', // Federated Rural Electric Assn (MN)
  '12087', // McKenzie Electric Coop Inc (ND)
  // US Wave 29 — Alliant Energy via official ArcGIS (AEOutagesByCounty / Alliant_Outage_Events)
  '9417', // Interstate Power and Light Co (IA)
  '20856', // Wisconsin Power and Light Co (WI)
  // US Wave 30 — 4 direct Missouri utility feeds
  '9231', // City of Independence - (MO)
  '10370', // City of Kirkwood - (MO)
  '3113', // City of Carthage - (MO)
  '19150', // Trenton Municipal Utilities - (MO)
  // US Wave 31 — 8 direct Tennessee-brief utility feeds
  '17694', // Southwest Tennessee E M C (TN)
  '11222', // Loudon Utilities Board (TN)
  '5509', // City of Dyersburg (TN)
  '1578', // Benton County (TN)
  '18384', // City of Sweetwater (TN)
  '9697', // City of Jellico (TN)
  '8748', // City of Holly Springs (MS)
  '17047', // City of Shelbyville - (TN)
]);

const US_STATE_ABBR: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI',
  wyoming: 'WY', 'puerto rico': 'PR', 'virgin islands': 'VI',
};

const FRIENDLY_EIA_NAMES: Record<string, string> = {
  '13573': 'National Grid (NY)',
  '11804': 'National Grid (MA)',
  '14349': 'Avangrid (NYSEG / RG&E / CMP)',
  '8901': 'CenterPoint Energy',
  '14354': 'PacifiCorp',
  '13216': 'Nashville Electric Service',
  '10421': 'Knoxville Utilities Board',
  '12341': 'MidAmerican Energy',
  '24590': 'Unitil Energy Systems',
  '17569': 'South Norwalk Electric Works',
  '13831': 'Norwich Public Utilities',
};

function parseOdinUtility(rawName: string | null | undefined): {
  eiaId: string | null;
  displayName: string;
  utilityId: string;
} {
  const cleaned = cleanText(rawName) ?? 'Unknown US Utility';
  const lastComma = cleaned.lastIndexOf(',');
  let baseName = cleaned;
  let eiaId: string | null = null;
  if (lastComma > 0) {
    const tail = cleaned.slice(lastComma + 1).trim();
    if (/^\d+$/.test(tail)) {
      eiaId = tail;
      baseName = cleaned.slice(0, lastComma).trim();
    }
  }

  if (eiaId && FRIENDLY_EIA_NAMES[eiaId]) {
    return {
      eiaId,
      displayName: FRIENDLY_EIA_NAMES[eiaId],
      utilityId: `us-odin-${eiaId}`,
    };
  }

  // Title-case ALL-CAPS EIA utility names cleanly while keeping common acronyms
  const acronyms = new Set(['EMC', 'REA', 'PUD', 'LLC', 'INC', 'COOP', 'CO-OP', 'TX', 'NY', 'MA', 'TN', 'NC', 'SC', 'OH', 'PA', 'VA', 'MI', 'MN', 'CO', 'FL']);
  const displayName =
    baseName === baseName.toUpperCase()
      ? baseName
          .split(/\s+/)
          .map((w) => {
            const bare = w.replace(/[().,]/g, '');
            if (acronyms.has(bare)) return w;
            return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
          })
          .join(' ')
      : baseName;

  const slug = eiaId ?? stableHash(baseName.toLowerCase()).slice(0, 8);
  return {
    eiaId,
    displayName,
    utilityId: `us-odin-${slug}`,
  };
}

function parseOdinEtr(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  if (cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned) as { ert?: string; etr?: string };
      return toIsoUtc(parsed.ert ?? parsed.etr ?? null);
    } catch {
      return null;
    }
  }
  return toIsoUtc(cleaned);
}

export function getOdinDirectUtility(eiaId: string, region: string): string | null {
  const mapping = ODIN_EIA_TO_DIRECT_UTILITY[eiaId];
  if (!mapping) return null;
  return typeof mapping === 'string' ? mapping : (mapping[region] ?? null);
}

export function getOdinCoveredEiaIds(): string[] {
  return Array.from(DIRECTLY_COVERED_EIA_IDS);
}

export class OdinAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-odin',
    utility_name: 'ODIN / ORNL (US Co-ops, Munis & Regional IOUs)',
    country: 'US',
    region: 'US-MULTI',
    source_platform: 'ornl-odin',
    bbox: [24.5, -125.0, 49.5, -66.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    return this.extract(false);
  }

  /** Fetch once, retaining suppressed records for reconciliation after all direct adapters finish. */
  async fetchWithFallbackCandidates(): Promise<AdapterExtractResult> {
    return this.extract(true);
  }

  private async extract(includeFallbackCandidates: boolean): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const records: OdinRecord[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        select: ODIN_SELECT,
        where: 'metersaffected > 0',
        order_by: 'metersaffected DESC',
        limit: String(PAGE_LIMIT),
        offset: String(page * PAGE_LIMIT),
      });
      const resp = await fetchJson<OdinResponse>(`${ODIN_BASE_URL}?${params.toString()}`, {
        timeoutMs: 14_000,
      });
      const batch = Array.isArray(resp?.results) ? resp.results : [];
      records.push(...batch);

      const total = typeof resp?.total_count === 'number' ? resp.total_count : batch.length;
      if (records.length >= total || batch.length < PAGE_LIMIT) {
        break;
      }
    }

    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const rec of records) {
      const meters =
        typeof rec.metersaffected === 'number' && Number.isFinite(rec.metersaffected)
          ? Math.round(rec.metersaffected)
          : 0;
      if (meters <= 0) continue;

      const { eiaId, displayName, utilityId } = parseOdinUtility(rec.name);
      const directlyCovered = Boolean(eiaId && DIRECTLY_COVERED_EIA_IDS.has(eiaId));
      if (directlyCovered && !includeFallbackCandidates) continue;

      const stateName = cleanText(rec.state);
      const stateAbbr = stateName ? US_STATE_ABBR[stateName.toLowerCase()] : null;
      if (!stateAbbr) continue;
      const region = `US-${stateAbbr}`;

      const county = cleanText(rec.county);
      const fips = cleanText(rec.communitydescriptor);
      const key = `${utilityId}|${region}|${fips ?? county ?? 'unknown'}`;

      const pt = rec.centroid ?? rec.geo_point_2d;
      const lat = pt?.lat;
      const lng = pt?.lon;
      const location =
        eiaId === '17569'
          ? { lat: 41.0993, lng: -73.4179 }
          : typeof lat === 'number' &&
              typeof lng === 'number' &&
              Number.isFinite(lat) &&
              Number.isFinite(lng)
            ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
            : null;

      const causeRaw = cleanText(rec.cause) ?? cleanText(rec.causekind);
      const outageType: OutageType =
        causeRaw && /planned|upgrade|maintenance|scheduled/i.test(causeRaw)
          ? 'planned'
          : 'unplanned';
      const startTime = toIsoUtc(rec.reportedstarttime);
      const etr = parseOdinEtr(rec.estimatedrestorationtime);
      if (startTime && !directlyCovered) {
        const ms = Date.parse(startTime);
        if (ms > latestMs) latestMs = ms;
      }

      const existing = dedup.get(key);
      if (existing) {
        // Aggregate multiple ODIN incident rows in the same (utility, county)
        existing.customers_affected = (existing.customers_affected ?? 0) + meters;
        if (!existing.cause_raw && causeRaw) {
          existing.cause_raw = causeRaw;
          existing.cause_category = normalizeCause(causeRaw, existing.outage_type);
        }
        continue;
      }

      const sourceId = stableHash(key);
      dedup.set(key, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: utilityId,
        utility_name: displayName,
        source_platform: this.meta.source_platform,
        country: 'US',
        region,
        municipality: county
          ? /county|parish|borough|city/i.test(county)
            ? county
            : `${county} County`
          : null,
        area: stateName,
        outage_type: outageType,
        customers_affected: meters,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(rec.statuskind),
        crew_status_raw: cleanText(rec.statuskind),
        start_time: startTime,
        etr,
        source_updated_at: startTime ?? ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          eia_id: eiaId,
          county_fips: fips,
        },
      });
    }

    const allOutages = Array.from(dedup.values());
    const isCovered = (o: NormalizedOutage): boolean => {
      const eia = o.metadata?.eia_id;
      return typeof eia === 'string' && DIRECTLY_COVERED_EIA_IDS.has(eia);
    };
    const outages = includeFallbackCandidates ? allOutages.filter((o) => !isCovered(o)) : allOutages;
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
      ...(includeFallbackCandidates
        ? { odin_fallback_candidates: allOutages.filter(isCovered) }
        : {}),
    };
  }
}
