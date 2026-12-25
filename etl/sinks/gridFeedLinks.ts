/**
 * Grid Feed page links for RSS items, copied from the hub's slug mapping
 * (poweroutagemaplive_hub src/data/gridfeed.ts: getGridRegion / regionFeedPath / countryFeedPath,
 * prerendered pages under /grid-feed/outages/). Region codes not listed here, and codes whose hub
 * slug has no prerendered page, fall back to the country page; unknown countries fall back to /grid-feed.
 */

export const GRIDFEED_SITE_URL = 'https://poweroutagemap.live';
export const GRIDFEED_HOME_PATH = '/grid-feed';

/** ISO country code -> Grid Feed country page path. */
export const GRIDFEED_COUNTRY_PATHS: Record<string, string> = {
  'AR': '/grid-feed/outages/argentina',
  'AU': '/grid-feed/outages/australia',
  'BR': '/grid-feed/outages/brazil',
  'CA': '/grid-feed/outages/canada',
  'CH': '/grid-feed/outages/switzerland',
  'DE': '/grid-feed/outages/germany',
  'ES': '/grid-feed/outages/spain',
  'FI': '/grid-feed/outages/finland',
  'FR': '/grid-feed/outages/france',
  'GB': '/grid-feed/outages/united-kingdom',
  'IE': '/grid-feed/outages/ireland',
  'IT': '/grid-feed/outages/italy',
  'JP': '/grid-feed/outages/japan',
  'NL': '/grid-feed/outages/netherlands',
  'NO': '/grid-feed/outages/norway',
  'NZ': '/grid-feed/outages/new-zealand',
  'PL': '/grid-feed/outages/poland',
  'RO': '/grid-feed/outages/romania',
  'US': '/grid-feed/outages/united-states',
};

/** Region code -> Grid Feed page path (country-wide XX-ALL codes map to the country page). */
export const GRIDFEED_REGION_PATHS: Record<string, string> = {
  'AR-BA': '/grid-feed/outages/argentina/buenos-aires',
  'AU-NSW': '/grid-feed/outages/australia/new-south-wales',
  'AU-QLD': '/grid-feed/outages/australia/queensland',
  'AU-VIC': '/grid-feed/outages/australia/victoria',
  'AU-WA': '/grid-feed/outages/australia/western-australia',
  'BR-CE': '/grid-feed/outages/brazil/ceara',
  'BR-MG': '/grid-feed/outages/brazil/minas-gerais',
  'BR-PR': '/grid-feed/outages/brazil/parana',
  'BR-RJ': '/grid-feed/outages/brazil/rio-de-janeiro',
  'BR-SP': '/grid-feed/outages/brazil/sao-paulo',
  'CA-AB': '/grid-feed/outages/canada/alberta',
  'CA-BC': '/grid-feed/outages/canada/british-columbia',
  'CA-MB': '/grid-feed/outages/canada/manitoba',
  'CA-NB': '/grid-feed/outages/canada/new-brunswick',
  'CA-NL': '/grid-feed/outages/canada/newfoundland-labrador',
  'CA-NS': '/grid-feed/outages/canada/nova-scotia',
  'CA-ON': '/grid-feed/outages/canada/ontario',
  'CA-PE': '/grid-feed/outages/canada/prince-edward-island',
  'CA-QC': '/grid-feed/outages/canada/quebec',
  'CA-SK': '/grid-feed/outages/canada/saskatchewan',
  'CA-NT': '/grid-feed/outages/canada/northwest-territories',
  'CA-NU': '/grid-feed/outages/canada/nunavut',
  'CA-YT': '/grid-feed/outages/canada/yukon',
  'CH-ALL': '/grid-feed/outages/switzerland',
  'DE-ALL': '/grid-feed/outages/germany',
  'DE-BW': '/grid-feed/outages/germany/baden-wuerttemberg',
  'DE-BY': '/grid-feed/outages/germany/bavaria',
  'ES-ALL': '/grid-feed/outages/spain',
  'ES-AS': '/grid-feed/outages/spain/es-as',
  'FI-ALL': '/grid-feed/outages/finland',
  'FR-ALL': '/grid-feed/outages/france',
  'GB-ENG': '/grid-feed/outages/united-kingdom/england',
  'GB-WLS': '/grid-feed/outages/united-kingdom/wales',
  'GB-SCT': '/grid-feed/outages/united-kingdom/scotland',
  'GB-NIR': '/grid-feed/outages/united-kingdom/northern-ireland',
  'IE-ALL': '/grid-feed/outages/ireland',
  'IT-ALL': '/grid-feed/outages/italy',
  'IT-BZ': '/grid-feed/outages/italy/it-bz',
  'JP-CB': '/grid-feed/outages/japan/chubu',
  'JP-CG': '/grid-feed/outages/japan/chugoku',
  'JP-HK': '/grid-feed/outages/japan/hokkaido',
  'JP-HR': '/grid-feed/outages/japan/hokuriku',
  'JP-KS': '/grid-feed/outages/japan/kansai',
  'JP-KT': '/grid-feed/outages/japan/kanto',
  'JP-KY': '/grid-feed/outages/japan/kyushu',
  'JP-OK': '/grid-feed/outages/japan/okinawa',
  'JP-SK': '/grid-feed/outages/japan/shikoku',
  'JP-TH': '/grid-feed/outages/japan/tohoku-niigata',
  'NL-ALL': '/grid-feed/outages/netherlands',
  'NO-EAST': '/grid-feed/outages/norway/eastern-norway',
  'NZ-ALL': '/grid-feed/outages/new-zealand',
  'PL-ALL': '/grid-feed/outages/poland',
  'RO-ALL': '/grid-feed/outages/romania',
  'US-AK': '/grid-feed/outages/united-states/alaska',
  'US-AL': '/grid-feed/outages/united-states/alabama',
  'US-AR': '/grid-feed/outages/united-states/arkansas',
  'US-AZ': '/grid-feed/outages/united-states/arizona',
  'US-CA': '/grid-feed/outages/united-states/california',
  'US-CO': '/grid-feed/outages/united-states/colorado',
  'US-CT': '/grid-feed/outages/united-states/connecticut',
  'US-DC': '/grid-feed/outages/united-states/district-of-columbia',
  'US-DE': '/grid-feed/outages/united-states/delaware',
  'US-FL': '/grid-feed/outages/united-states/florida',
  'US-GA': '/grid-feed/outages/united-states/georgia',
  'US-HI': '/grid-feed/outages/united-states/hawaii',
  'US-IA': '/grid-feed/outages/united-states/iowa',
  'US-ID': '/grid-feed/outages/united-states/idaho',
  'US-IL': '/grid-feed/outages/united-states/illinois',
  'US-IN': '/grid-feed/outages/united-states/indiana',
  'US-KS': '/grid-feed/outages/united-states/kansas',
  'US-KY': '/grid-feed/outages/united-states/kentucky',
  'US-LA': '/grid-feed/outages/united-states/louisiana',
  'US-MA': '/grid-feed/outages/united-states/massachusetts',
  'US-MD': '/grid-feed/outages/united-states/maryland',
  'US-ME': '/grid-feed/outages/united-states/maine',
  'US-MI': '/grid-feed/outages/united-states/michigan',
  'US-MN': '/grid-feed/outages/united-states/minnesota',
  'US-MO': '/grid-feed/outages/united-states/missouri',
  'US-MS': '/grid-feed/outages/united-states/mississippi',
  'US-MT': '/grid-feed/outages/united-states/montana',
  'US-MULTI': '/grid-feed/outages/united-states/us-multi',
  'US-NC': '/grid-feed/outages/united-states/north-carolina',
  'US-ND': '/grid-feed/outages/united-states/north-dakota',
  'US-NE': '/grid-feed/outages/united-states/nebraska',
  'US-NH': '/grid-feed/outages/united-states/new-hampshire',
  'US-NJ': '/grid-feed/outages/united-states/new-jersey',
  'US-NM': '/grid-feed/outages/united-states/new-mexico',
  'US-NV': '/grid-feed/outages/united-states/nevada',
  'US-NY': '/grid-feed/outages/united-states/new-york',
  'US-OH': '/grid-feed/outages/united-states/ohio',
  'US-OK': '/grid-feed/outages/united-states/oklahoma',
  'US-OR': '/grid-feed/outages/united-states/oregon',
  'US-PA': '/grid-feed/outages/united-states/pennsylvania',
  'US-PR': '/grid-feed/outages/united-states/puerto-rico',
  'US-RI': '/grid-feed/outages/united-states/rhode-island',
  'US-SC': '/grid-feed/outages/united-states/south-carolina',
  'US-SD': '/grid-feed/outages/united-states/south-dakota',
  'US-TN': '/grid-feed/outages/united-states/tennessee',
  'US-TX': '/grid-feed/outages/united-states/texas',
  'US-UT': '/grid-feed/outages/united-states/utah',
  'US-VA': '/grid-feed/outages/united-states/virginia',
  'US-VI': '/grid-feed/outages/united-states/u-s-virgin-islands',
  'US-VT': '/grid-feed/outages/united-states/vermont',
  'US-WA': '/grid-feed/outages/united-states/washington',
  'US-WI': '/grid-feed/outages/united-states/wisconsin',
  'US-WV': '/grid-feed/outages/united-states/west-virginia',
  'US-WY': '/grid-feed/outages/united-states/wyoming',
};

export function gridFeedCountryPath(country: string | undefined): string {
  const cc = (country || '').toUpperCase();
  return GRIDFEED_COUNTRY_PATHS[cc] || GRIDFEED_HOME_PATH;
}

/** Link for one change event: its region's Grid Feed page, else its country's page, else /grid-feed. */
export function gridFeedEventPath(e: { level?: string; id?: string; region?: string; country?: string }): string {
  const code = (e.level === 'region' ? e.id : e.region) || (e.level === 'county' ? (e.id || '').split(':')[1] : e.id) || '';
  const country = e.country || code.split('-')[0];
  if (code.endsWith('-ALL')) return gridFeedCountryPath(country);
  return GRIDFEED_REGION_PATHS[code] || gridFeedCountryPath(country);
}

export function gridFeedEventUrl(e: { level?: string; id?: string; region?: string; country?: string }): string {
  return GRIDFEED_SITE_URL + gridFeedEventPath(e);
}
