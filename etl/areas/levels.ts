/**
 * Which OSM admin_level plays "county" and "sub-county" in each country the ETL reports.
 * `sel` is the Overpass area selector the relations are fetched from.
 */
export interface LevelSpec {
  country: string;
  sel: string;
  counties: number[];
  subcounties: number[];
  note: string;
}

export const LEVELS: LevelSpec[] = [
  { country: 'US', sel: 'ISO3166-1=US', counties: [6], subcounties: [7, 8], note: 'counties; county subdivisions (towns/townships, L7) and cities/boroughs/villages (L8)' },
  // Puerto Rico municipios, US Virgin Islands districts and Guam villages are admin_level 6 and are included in the ISO3166-1=US area.
  { country: 'CA', sel: 'ISO3166-1=CA', counties: [5, 6], subcounties: [8], note: 'census divisions (counties, regional districts, MRCs; NS counties L5); census subdivisions (L8) plus NB parishes (L8)' },
  { country: 'AU', sel: 'ISO3166-1=AU', counties: [6], subcounties: [9], note: 'local government areas; suburbs/localities (L9)' },
  { country: 'NZ', sel: 'ISO3166-1=NZ', counties: [6], subcounties: [8], note: 'territorial authorities; Auckland local boards' },
  { country: 'BR', sel: 'ISO3166-1=BR', counties: [8], subcounties: [], note: 'municipios' },
  { country: 'GB', sel: 'ISO3166-1=GB', counties: [6], subcounties: [8], note: 'counties, unitary authorities, Scottish councils; districts and London boroughs' },
  { country: 'IE', sel: 'ISO3166-1=IE', counties: [6], subcounties: [7], note: 'counties; local authorities / municipal districts' },
  { country: 'ES', sel: 'ISO3166-1=ES', counties: [6], subcounties: [8], note: 'provinces; municipios' },
  { country: 'IT', sel: 'ISO3166-1=IT', counties: [6], subcounties: [8], note: 'province; comuni' },
  { country: 'FR', sel: 'ISO3166-1=FR', counties: [6], subcounties: [8], note: 'departements; communes' },
  { country: 'DE', sel: 'ISO3166-1=DE', counties: [6], subcounties: [8], note: 'Kreise; Gemeinden' },
  { country: 'PL', sel: 'ISO3166-1=PL', counties: [6], subcounties: [7], note: 'powiaty; gminy' },
  { country: 'NL', sel: 'ISO3166-1=NL', counties: [8], subcounties: [], note: 'gemeenten' },
  { country: 'FI', sel: 'ISO3166-1=FI', counties: [8], subcounties: [], note: 'kunnat' },
  { country: 'RO', sel: 'ISO3166-1=RO', counties: [4], subcounties: [8], note: 'judete; communes/cities' },
  { country: 'JP', sel: 'ISO3166-1=JP', counties: [7], subcounties: [], note: 'cities, towns, villages' },
  { country: 'AR', sel: 'ISO3166-1=AR', counties: [5], subcounties: [8], note: 'partidos/departamentos; localities' },
];

/** Parent regions used to tag each polygon with the ETL region code (US-CA, CA-QC, GB-ENG, ...). */
export const REGION_LEVELS: Record<string, number[]> = {
  US: [4], CA: [4], AU: [4], NZ: [4], BR: [4], GB: [4], DE: [4], PL: [4], NL: [4], FI: [4], JP: [4], AR: [4],
  ES: [4], IT: [4], FR: [4], IE: [], RO: [],
};
