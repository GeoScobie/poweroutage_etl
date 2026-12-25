/**
 * Central Maine Power (CMP, Avangrid) — Direct Outage Map API Adapter
 *
 * Primary (official spatial feed behind CMP's own outage map at
 * https://portal.cmpco.com/outages/map, micro-frontend app-mfe-outage-list-map):
 *   GET https://apim.avangrid.com/cmp/v1/public/outagedata?filter=town
 *   Header: Ocp-Apim-Subscription-Key (public key embedded in the portal bundle)
 *   -> features with levels county/town/hamlet/street; town features carry CMP's
 *      own town point coordinates, customers served, customers out, incident
 *      count and estimated restoration.
 *
 * Fallback: CMP's official SAP Outage Reports HTML hierarchy:
 *   Index:  https://ecmp.cmpco.com/OutageReports/CMP.html
 *   County: https://ecmp.cmpco.com/OutageReports/CMP<COUNTY>.html
 *   (Akamai-fronted and prone to stalling: production runs hit the 30s
 *   per-adapter cap, and curl gets an HTTP/2 INTERNAL_ERROR or an HTTP/1.1
 *   stall. Kept only as a fallback, bounded by a wall-clock budget so the
 *   adapter stays under the cap.)
 *
 * Emits town-level spatial NormalizedOutage incidents across all 14 CMP counties
 * plus exact live customers_served (~691k) and customers_affected_reported totals.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson, fetchText, mapWithConcurrency } from '../utils/http.ts';
import { localDateTimeToIsoUtc, stableHash } from '../utils/normalize.ts';

/** Official CMP outage-map data API (Azure APIM) used by portal.cmpco.com/outages/map. */
const CMP_API_URL = 'https://apim.avangrid.com/cmp/v1/public/outagedata?filter=town';
/** Public APIM subscription key shipped in CMP's portal JavaScript bundle. */
const CMP_API_KEY = process.env.CMP_APIM_SUBSCRIPTION_KEY || '0e379c90775d4d0eb1d9013c5542d7d5';
const CMP_TZ = 'America/New_York';
/** Fallback HTML gets at most this long (measured from adapter start). */
const CMP_FALLBACK_BUDGET_MS = 20_000;

const CMP_BASE_URL = 'https://ecmp.cmpco.com/OutageReports/';
const CMP_INDEX_URL = `${CMP_BASE_URL}CMP.html`;

const CMP_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

/** Centroids for all 14 Maine counties served by Central Maine Power. */
const ME_COUNTY_CENTROIDS: Record<string, GeoPoint> = {
  ANDROSCOGGIN: { lat: 44.1656, lng: -70.2059 },
  CUMBERLAND: { lat: 43.7975, lng: -70.3514 },
  FRANKLIN: { lat: 44.9739, lng: -70.4439 },
  HANCOCK: { lat: 44.5636, lng: -68.3568 },
  KENNEBEC: { lat: 44.4084, lng: -69.7667 },
  KNOX: { lat: 44.1228, lng: -69.1181 },
  LINCOLN: { lat: 44.0419, lng: -69.5178 },
  OXFORD: { lat: 44.4998, lng: -70.7565 },
  PENOBSCOT: { lat: 45.3991, lng: -68.6494 },
  PISCATAQUIS: { lat: 45.8378, lng: -69.2869 },
  SAGADAHOC: { lat: 43.9628, lng: -69.8409 },
  SOMERSET: { lat: 45.5136, lng: -69.9589 },
  WALDO: { lat: 44.4828, lng: -69.1214 },
  YORK: { lat: 43.4781, lng: -70.6693 },
};

/** Centroids for major Maine municipalities/townships in CMP territory. */
const ME_TOWN_CENTROIDS: Record<string, GeoPoint> = {
  // Androscoggin
  AUBURN: { lat: 44.0979, lng: -70.2312 },
  DURHAM: { lat: 43.9434, lng: -70.1259 },
  GREENE: { lat: 44.1912, lng: -70.1414 },
  LEEDS: { lat: 44.2945, lng: -70.1195 },
  LEWISTON: { lat: 44.1004, lng: -70.2148 },
  LISBON: { lat: 44.0315, lng: -70.1045 },
  LIVERMORE: { lat: 44.3826, lng: -70.2351 },
  'LIVERMORE FALLS': { lat: 44.4734, lng: -70.1848 },
  'MECHANIC FALLS': { lat: 44.1112, lng: -70.3917 },
  MINOT: { lat: 44.0859, lng: -70.3198 },
  POLAND: { lat: 44.0604, lng: -70.3948 },
  SABATTUS: { lat: 44.1165, lng: -70.1076 },
  TURNER: { lat: 44.2565, lng: -70.2562 },
  WALES: { lat: 44.1709, lng: -70.0681 },
  // Cumberland
  BALDWIN: { lat: 43.8134, lng: -70.7517 },
  BRIDGTON: { lat: 44.0548, lng: -70.7134 },
  BRUNSWICK: { lat: 43.9145, lng: -69.9653 },
  'CAPE ELIZABETH': { lat: 43.5637, lng: -70.2000 },
  CASCO: { lat: 44.0062, lng: -70.5223 },
  CUMBERLAND: { lat: 43.7962, lng: -70.2537 },
  FALMOUTH: { lat: 43.7295, lng: -70.2414 },
  FREEPORT: { lat: 43.8570, lng: -70.1031 },
  GORHAM: { lat: 43.6795, lng: -70.4442 },
  GRAY: { lat: 43.8856, lng: -70.3317 },
  HARPSWELL: { lat: 43.7945, lng: -69.9912 },
  HARRISON: { lat: 44.1104, lng: -70.6795 },
  NAPLES: { lat: 43.9720, lng: -70.6095 },
  'NEW GLOUCESTER': { lat: 43.9629, lng: -70.2828 },
  'NORTH YARMOUTH': { lat: 43.8351, lng: -70.2439 },
  PORTLAND: { lat: 43.6591, lng: -70.2568 },
  POWNAL: { lat: 43.9129, lng: -70.1787 },
  RAYMOND: { lat: 43.9015, lng: -70.4703 },
  SCARBOROUGH: { lat: 43.5781, lng: -70.3217 },
  SEBAGO: { lat: 43.8562, lng: -70.6684 },
  'SOUTH PORTLAND': { lat: 43.6415, lng: -70.2409 },
  STANDISH: { lat: 43.7351, lng: -70.5517 },
  WESTBROOK: { lat: 43.6770, lng: -70.3712 },
  WINDHAM: { lat: 43.8331, lng: -70.4367 },
  YARMOUTH: { lat: 43.8006, lng: -70.1867 },
  // Franklin
  FARMINGTON: { lat: 44.6706, lng: -70.1512 },
  JAY: { lat: 44.5037, lng: -70.2156 },
  KINGFIELD: { lat: 44.9592, lng: -70.1528 },
  'NEW SHARON': { lat: 44.6387, lng: -70.0156 },
  PHILLIPS: { lat: 44.8234, lng: -70.3401 },
  RANGELEY: { lat: 44.9648, lng: -70.6428 },
  STRONG: { lat: 44.8087, lng: -70.2206 },
  WILTON: { lat: 44.5931, lng: -70.2228 },
  // Hancock
  BUCKSPORT: { lat: 44.5726, lng: -68.7942 },
  ORLAND: { lat: 44.5698, lng: -68.7364 },
  PENOBSCOT: { lat: 44.4626, lng: -68.7209 },
  VERONA: { lat: 44.5504, lng: -68.7914 },
  // Kennebec
  ALBION: { lat: 44.5295, lng: -69.4470 },
  AUGUSTA: { lat: 44.3106, lng: -69.7795 },
  BELGRADE: { lat: 44.4478, lng: -69.8323 },
  BENTON: { lat: 44.5859, lng: -69.5514 },
  CHELSEA: { lat: 44.2484, lng: -69.7181 },
  CHINA: { lat: 44.4795, lng: -69.5170 },
  CLINTON: { lat: 44.6345, lng: -69.5056 },
  FARMINGDALE: { lat: 44.2545, lng: -69.7848 },
  FAYETTE: { lat: 44.4134, lng: -70.0367 },
  GARDINER: { lat: 44.2298, lng: -69.7753 },
  HALLOWELL: { lat: 44.2862, lng: -69.7909 },
  LITCHFIELD: { lat: 44.1326, lng: -69.9692 },
  MANCHESTER: { lat: 44.3248, lng: -69.8584 },
  MONMOUTH: { lat: 44.2387, lng: -70.0356 },
  'MOUNT VERNON': { lat: 44.5009, lng: -69.9873 },
  OAKLAND: { lat: 44.5406, lng: -69.7217 },
  PITTSTON: { lat: 44.2192, lng: -69.7495 },
  RANDOLPH: { lat: 44.2337, lng: -69.7662 },
  READFIELD: { lat: 44.3873, lng: -69.9681 },
  ROME: { lat: 44.5795, lng: -69.8739 },
  SIDNEY: { lat: 44.4126, lng: -69.7295 },
  VASSALBORO: { lat: 44.4559, lng: -69.6756 },
  VIENNA: { lat: 44.5370, lng: -69.9889 },
  WATERVILLE: { lat: 44.5520, lng: -69.6317 },
  WAYNE: { lat: 44.3492, lng: -70.0684 },
  'WEST GARDINER': { lat: 44.2281, lng: -69.8403 },
  WINDSOR: { lat: 44.3106, lng: -69.5778 },
  WINSLOW: { lat: 44.5406, lng: -69.6198 },
  WINTHROP: { lat: 44.3073, lng: -69.9728 },
  // Knox
  APPLETON: { lat: 44.2879, lng: -69.2509 },
  CAMDEN: { lat: 44.2098, lng: -69.0648 },
  CUSHING: { lat: 44.0195, lng: -69.2509 },
  FRIENDSHIP: { lat: 43.9815, lng: -69.3339 },
  HOPE: { lat: 44.2651, lng: -69.1581 },
  'OWLS HEAD': { lat: 44.0801, lng: -69.0642 },
  ROCKLAND: { lat: 44.1037, lng: -69.1089 },
  ROCKPORT: { lat: 44.1845, lng: -69.0762 },
  'SAINT GEORGE': { lat: 44.0156, lng: -69.1984 },
  'SOUTH THOMASTON': { lat: 44.0498, lng: -69.1159 },
  THOMASTON: { lat: 44.0787, lng: -69.1817 },
  UNION: { lat: 44.2104, lng: -69.2756 },
  WARREN: { lat: 44.1220, lng: -69.2409 },
  WASHINGTON: { lat: 44.2734, lng: -69.3667 },
  // Lincoln
  ALNA: { lat: 44.0956, lng: -69.6134 },
  BOOTHBAY: { lat: 43.8767, lng: -69.6345 },
  'BOOTHBAY HARBOR': { lat: 43.8520, lng: -69.6278 },
  BREMEN: { lat: 44.0001, lng: -69.4234 },
  BRISTOL: { lat: 43.9570, lng: -69.5092 },
  DAMARISCOTTA: { lat: 44.0329, lng: -69.5198 },
  DRESDEN: { lat: 44.0998, lng: -69.7239 },
  EDGECOMB: { lat: 43.9873, lng: -69.6345 },
  JEFFERSON: { lat: 44.2059, lng: -69.4559 },
  NEWCASTLE: { lat: 44.0359, lng: -69.5389 },
  NOBLEBORO: { lat: 44.0998, lng: -69.4834 },
  SOMERVILLE: { lat: 44.3087, lng: -69.4867 },
  'SOUTH BRISTOL': { lat: 43.8642, lng: -69.5581 },
  SOUTHPORT: { lat: 43.8359, lng: -69.6603 },
  WALDOBORO: { lat: 44.0954, lng: -69.3756 },
  WESTPORT: { lat: 43.8926, lng: -69.7089 },
  'WESTPORT ISLAND': { lat: 43.8926, lng: -69.7089 },
  WHITEFIELD: { lat: 44.1731, lng: -69.6198 },
  WISCASSET: { lat: 44.0029, lng: -69.6656 },
  // Oxford
  BETHEL: { lat: 44.4042, lng: -70.7906 },
  BROWNFIELD: { lat: 43.9401, lng: -70.9098 },
  BUCKFIELD: { lat: 44.2898, lng: -70.3653 },
  DIXFIELD: { lat: 44.5345, lng: -70.4567 },
  FRYEBURG: { lat: 44.0165, lng: -70.9809 },
  HEBRON: { lat: 44.1984, lng: -70.4053 },
  HIRAM: { lat: 43.8792, lng: -70.8031 },
  LOVELL: { lat: 44.1292, lng: -70.8923 },
  MEXICO: { lat: 44.5601, lng: -70.5453 },
  NORWAY: { lat: 44.2139, lng: -70.5448 },
  OTISFIELD: { lat: 44.0726, lng: -70.5256 },
  OXFORD: { lat: 44.1320, lng: -70.4931 },
  PARIS: { lat: 44.2598, lng: -70.5006 },
  PERU: { lat: 44.5059, lng: -70.4056 },
  PORTER: { lat: 43.7973, lng: -70.9353 },
  RUMFORD: { lat: 44.5534, lng: -70.5512 },
  WATERFORD: { lat: 44.1812, lng: -70.7123 },
  WOODSTOCK: { lat: 44.3826, lng: -70.6423 },
  // Penobscot (CMP portion)
  CORINNA: { lat: 44.9228, lng: -69.2612 },
  DEXTER: { lat: 45.0251, lng: -69.2889 },
  DIXMONT: { lat: 44.6820, lng: -69.1592 },
  ETNA: { lat: 44.8195, lng: -69.1103 },
  EXETER: { lat: 44.9709, lng: -69.1245 },
  GARLAND: { lat: 45.0376, lng: -69.1620 },
  NEWPORT: { lat: 44.8359, lng: -69.2709 },
  PLYMOUTH: { lat: 44.7651, lng: -69.2089 },
  // Piscataquis (CMP portion)
  ABBOT: { lat: 45.1973, lng: -69.4523 },
  'DOVER-FOXCROFT': { lat: 45.1831, lng: -69.2289 },
  GREENVILLE: { lat: 45.4637, lng: -69.5973 },
  GUILFORD: { lat: 45.1712, lng: -69.3834 },
  MONSON: { lat: 45.2862, lng: -69.5009 },
  SANGERVILLE: { lat: 45.1645, lng: -69.3545 },
  // Sagadahoc
  ARROWSIC: { lat: 43.8734, lng: -69.7934 },
  BATH: { lat: 43.9106, lng: -69.8206 },
  BOWDOIN: { lat: 44.0487, lng: -69.9612 },
  BOWDOINHAM: { lat: 44.0101, lng: -69.8989 },
  GEORGETOWN: { lat: 43.8065, lng: -69.7495 },
  PHIPPSBURG: { lat: 43.8184, lng: -69.8148 },
  RICHMOND: { lat: 44.0873, lng: -69.7989 },
  TOPSHAM: { lat: 43.9281, lng: -69.9628 },
  'WEST BATH': { lat: 43.8906, lng: -69.8581 },
  WOOLWICH: { lat: 43.9206, lng: -69.7764 },
  // Somerset
  ANSON: { lat: 44.7981, lng: -69.8901 },
  ATHENS: { lat: 44.9248, lng: -69.6714 },
  BINGHAM: { lat: 45.0598, lng: -69.8823 },
  CANAAN: { lat: 44.7634, lng: -69.5612 },
  CORNVILLE: { lat: 44.8473, lng: -69.6753 },
  DETROIT: { lat: 44.7931, lng: -69.2981 },
  FAIRFIELD: { lat: 44.5887, lng: -69.5989 },
  HARMONY: { lat: 44.9562, lng: -69.5467 },
  HARTLAND: { lat: 44.8823, lng: -69.4492 },
  JACKMAN: { lat: 45.6276, lng: -70.2584 },
  MADISON: { lat: 44.7976, lng: -69.8806 },
  NORRIDGEWOCK: { lat: 44.7131, lng: -69.7917 },
  PALMYRA: { lat: 44.8442, lng: -69.3545 },
  PITTSFIELD: { lat: 44.7826, lng: -69.3834 },
  'SAINT ALBANS': { lat: 44.9101, lng: -69.4095 },
  SKOWHEGAN: { lat: 44.7651, lng: -69.7192 },
  SOLON: { lat: 44.9487, lng: -69.8584 },
  // Waldo
  BELFAST: { lat: 44.4259, lng: -69.0064 },
  BELMONT: { lat: 44.3917, lng: -69.1245 },
  BROOKS: { lat: 44.5526, lng: -69.1181 },
  BURNHAM: { lat: 44.6912, lng: -69.4309 },
  FRANKFORT: { lat: 44.6095, lng: -68.8767 },
  FREEDOM: { lat: 44.5284, lng: -69.2973 },
  ISLESBORO: { lat: 44.3076, lng: -68.9023 },
  KNOX: { lat: 44.5184, lng: -69.2220 },
  LIBERTY: { lat: 44.3912, lng: -69.3028 },
  LINCOLNVILLE: { lat: 44.2817, lng: -69.0095 },
  MONROE: { lat: 44.6145, lng: -69.0209 },
  MONTVILLE: { lat: 44.4426, lng: -69.2778 },
  MORRILL: { lat: 44.4426, lng: -69.1467 },
  NORTHPORT: { lat: 44.3465, lng: -68.9834 },
  PALERMO: { lat: 44.4076, lng: -69.4734 },
  PROSPECT: { lat: 44.5554, lng: -68.8648 },
  SEARSMONT: { lat: 44.3617, lng: -69.1939 },
  SEARSPORT: { lat: 44.4581, lng: -68.9248 },
  'STOCKTON SPRINGS': { lat: 44.4912, lng: -68.8548 },
  SWANVILLE: { lat: 44.5206, lng: -68.9942 },
  THORNDIKE: { lat: 44.5762, lng: -69.2778 },
  TROY: { lat: 44.6612, lng: -69.2456 },
  UNITY: { lat: 44.6112, lng: -69.3356 },
  WALDO: { lat: 44.4626, lng: -69.0859 },
  WINTERPORT: { lat: 44.6373, lng: -68.8464 },
  // York
  ACTON: { lat: 43.5337, lng: -70.9134 },
  ALFRED: { lat: 43.4759, lng: -70.7173 },
  ARUNDEL: { lat: 43.3948, lng: -70.4789 },
  BERWICK: { lat: 43.2662, lng: -70.8642 },
  BIDDEFORD: { lat: 43.4926, lng: -70.4534 },
  BUXTON: { lat: 43.6356, lng: -70.5189 },
  CORNISH: { lat: 43.8037, lng: -70.8012 },
  DAYTON: { lat: 43.5476, lng: -70.5756 },
  ELIOT: { lat: 43.1531, lng: -70.8001 },
  HOLLIS: { lat: 43.6112, lng: -70.5945 },
  KENNEBUNK: { lat: 43.3840, lng: -70.5448 },
  KENNEBUNKPORT: { lat: 43.3618, lng: -70.4767 },
  KITTERY: { lat: 43.0884, lng: -70.7362 },
  LEBANON: { lat: 43.3926, lng: -70.8548 },
  LIMERICK: { lat: 43.6881, lng: -70.7931 },
  LIMINGTON: { lat: 43.7320, lng: -70.7106 },
  LYMAN: { lat: 43.5059, lng: -70.6356 },
  NEWFIELD: { lat: 43.6476, lng: -70.8520 },
  'NORTH BERWICK': { lat: 43.3037, lng: -70.7345 },
  OGUNQUIT: { lat: 43.2487, lng: -70.5995 },
  'OLD ORCHARD BEACH': { lat: 43.5179, lng: -70.3773 },
  PARSONSFIELD: { lat: 43.7320, lng: -70.9023 },
  SACO: { lat: 43.5009, lng: -70.4428 },
  SANFORD: { lat: 43.4393, lng: -70.7742 },
  SHAPLEIGH: { lat: 43.5426, lng: -70.8489 },
  'SOUTH BERWICK': { lat: 43.2345, lng: -70.8095 },
  WATERBORO: { lat: 43.5359, lng: -70.7156 },
  WELLS: { lat: 43.3223, lng: -70.5806 },
  YORK: { lat: 43.1618, lng: -70.6484 },
};

interface CmpTableRow {
  name: string;
  href: string | null;
  customersServed: number;
  customersOut: number;
}

function parseIntComma(raw: string): number {
  const n = parseInt(raw.replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .replace(/\b([a-z])/g, (_, ch: string) => ch.toUpperCase())
    .replace(/\bPlt\b/g, 'Plt')
    .replace(/\bTwp\b/g, 'Twp');
}

function parseCmpUpdatedAt(html: string): string | null {
  // e.g. "Update: Dec 25, 2026 12:54 PM" (America/New_York)
  const m = html.match(/Update:\s*([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}\s+\d{1,2}:\d{2}\s*[AP]M)/i);
  if (!m) return null;
  const raw = m[1].trim();
  const parsed = new Date(`${raw} EST`);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      timeZoneName: 'short',
    }).formatToParts(parsed);
    const tz = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (tz === 'EDT') {
      const edtDate = new Date(`${raw} EDT`);
      if (!Number.isNaN(edtDate.getTime())) return edtDate.toISOString();
    }
  } catch {
    // Fallback to EST
  }
  return parsed.toISOString();
}

function parseCmpRows(html: string): {
  rows: CmpTableRow[];
  totalServed: number | null;
  totalOut: number | null;
} {
  const rows: CmpTableRow[] = [];
  let totalServed: number | null = null;
  let totalOut: number | null = null;

  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(html)) !== null) {
    const rowHtml = trMatch[1];

    // Check Total row: <tr><th>Total</th><th>691,036</th><th>53,547</th></tr>
    const thMatches = [...rowHtml.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
      m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    );
    if (thMatches.length >= 3 && /^total$/i.test(thMatches[0])) {
      totalServed = parseIntComma(thMatches[1]);
      totalOut = parseIntComma(thMatches[2]);
      continue;
    }

    const tdMatches = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)];
    if (tdMatches.length < 3) continue;

    const firstCell = tdMatches[0][1];
    const hrefMatch = firstCell.match(/href\s*=\s*['"]([^'"]+)['"]/i);
    const name = firstCell.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!name || /^total$/i.test(name)) continue;

    const customersServed = parseIntComma(tdMatches[1][1].replace(/<[^>]+>/g, ''));
    const customersOut = parseIntComma(tdMatches[2][1].replace(/<[^>]+>/g, ''));

    rows.push({
      name,
      href: hrefMatch ? hrefMatch[1].trim() : null,
      customersServed,
      customersOut,
    });
  }

  return { rows, totalServed, totalOut };
}

function resolveMainePoint(townRaw: string | null, countyUpper: string): GeoPoint {
  if (townRaw) {
    const normalized = townRaw
      .toUpperCase()
      .replace(/\s+(PLT|TWP|PLANTATION|TOWNSHIP|ISLAND|ISL)\.?$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    const direct = ME_TOWN_CENTROIDS[townRaw.toUpperCase().trim()] ?? ME_TOWN_CENTROIDS[normalized];
    if (direct) return direct;
  }
  return ME_COUNTY_CENTROIDS[countyUpper] ?? { lat: 44.3106, lng: -69.7795 };
}

interface CmpApiFeature {
  type?: string;
  id?: string;
  properties: {
    level?: string;
    opco?: string;
    county?: string;
    town?: string;
    customers?: number | string;
    Outages?: number | string;
    incidents?: number | string;
    EstRest?: string;
  };
  geometry?: { type?: string; coordinates?: unknown } | null;
}

interface CmpApiResponse {
  lastUpdated?: string;
  customers?: number | string;
  outages?: number | string | null;
  incidents?: number | string;
  features?: CmpApiFeature[];
}

function toCount(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') return parseIntComma(v);
  return 0;
}

/** CMP API timestamps are Maine local time: "2026-12-25 14:50:41" or "12/25/2026 8:00:00 PM". */
function parseCmpApiTimestamp(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    return localDateTimeToIsoUtc(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] ?? '00'}`, CMP_TZ);
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
  if (m) {
    let h = Number(m[4]);
    const ap = (m[7] ?? '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return localDateTimeToIsoUtc(
      `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
      CMP_TZ,
    );
  }
  return null;
}

/** GeoJSON point [lng, lat] validated against Maine's extent. */
function apiPoint(geom: CmpApiFeature['geometry']): GeoPoint | null {
  if (!geom || geom.type !== 'Point' || !Array.isArray(geom.coordinates)) return null;
  const [lng, lat] = geom.coordinates as unknown[];
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!(lat > 42.9 && lat < 47.6 && lng > -71.2 && lng < -66.8)) return null;
  return { lat, lng };
}

export class CentralMainePowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-me-cmp',
    utility_name: 'Central Maine Power',
    country: 'US',
    region: 'US-ME',
    source_platform: 'cmp-avangrid-api',
    bbox: [43.06, -71.09, 45.65, -67.85],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const startedAt = Date.now();
    const ingestedAt = new Date().toISOString();
    try {
      return await this.fetchFromOutageApi(ingestedAt);
    } catch (apiErr) {
      const apiMsg = apiErr instanceof Error ? apiErr.message : String(apiErr);
      const remaining = CMP_FALLBACK_BUDGET_MS - (Date.now() - startedAt);
      if (remaining < 3_000) {
        throw new Error(`CMP outage API failed (${apiMsg}); no time left for HTML fallback`);
      }
      try {
        return await this.fetchFromHtmlReports(ingestedAt, remaining);
      } catch (htmlErr) {
        const htmlMsg = htmlErr instanceof Error ? htmlErr.message : String(htmlErr);
        throw new Error(`CMP outage API failed (${apiMsg}); HTML fallback failed (${htmlMsg})`);
      }
    }
  }

  /** Primary: CMP's official spatial outage-map API, town level, one request. */
  private async fetchFromOutageApi(ingestedAt: string): Promise<AdapterExtractResult> {
    const data = await fetchJson<CmpApiResponse>(CMP_API_URL, {
      headers: {
        Accept: 'application/json',
        'Ocp-Apim-Subscription-Key': CMP_API_KEY,
        Origin: 'https://portal.cmpco.com',
        Referer: 'https://portal.cmpco.com/',
      },
      timeoutMs: 8_000,
      retries: 1,
    });
    if (!data || !Array.isArray(data.features)) {
      throw new Error('CMP outage API returned no features array');
    }

    const sourceUpdatedAt = parseCmpApiTimestamp(data.lastUpdated);
    const towns = data.features.filter((f) => f?.properties?.level === 'town');
    const counties = data.features.filter((f) => f?.properties?.level === 'county');
    if (towns.length === 0 && counties.length === 0 && !(Number(data.customers) > 0)) {
      throw new Error('CMP outage API returned no town or county features');
    }

    const outages: NormalizedOutage[] = [];
    const townsWithOutage = new Set<string>();

    for (const f of towns) {
      const props = f.properties;
      const out = toCount(props.Outages);
      if (out <= 0) continue;
      const countyUpper = String(props.county ?? '').toUpperCase().trim();
      const townUpper = String(props.town ?? '').toUpperCase().trim();
      if (!townUpper) continue;
      townsWithOutage.add(countyUpper);
      const countyTitle = toTitleCase(countyUpper);
      const sourceId = String(f.id || `CMP${countyUpper}${townUpper}`)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
      outages.push({
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: toTitleCase(townUpper),
        area: `${countyTitle} County`,
        outage_type: 'unplanned',
        customers_affected: out,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: parseCmpApiTimestamp(props.EstRest),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: apiPoint(f.geometry) ?? resolveMainePoint(townUpper, countyUpper),
        polygon: null,
        metadata: {
          county: `${countyTitle} County`,
          customers_served: toCount(props.customers),
          incidents: toCount(props.incidents),
          level: 'town',
        },
      });
    }

    // County totals with customers out but no town rows: keep them as county points.
    const countyAreas: AdapterCountyArea[] = [];
    for (const f of counties) {
      const props = f.properties;
      const countyUpper = String(props.county ?? '').toUpperCase().trim();
      const countyTitle = toTitleCase(countyUpper);
      const out = toCount(props.Outages);
      const point = apiPoint(f.geometry) ?? resolveMainePoint(null, countyUpper);
      countyAreas.push({
        country: this.meta.country,
        region: this.meta.region,
        name: `${countyTitle} County`,
        area_type: 'county',
        outages_count: toCount(props.incidents),
        customers_affected: out,
        customers_served: toCount(props.customers) || null,
        location: point,
        bbox: null,
        polygon: null,
      });
      if (out > 0 && !townsWithOutage.has(countyUpper)) {
        const sourceId = `county-${countyUpper.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: `${countyTitle} County`,
          area: `${countyTitle} County`,
          outage_type: 'unplanned',
          customers_affected: out,
          customers_affected_masked: false,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: parseCmpApiTimestamp(props.EstRest),
          source_updated_at: sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: point,
          polygon: null,
          metadata: { county: `${countyTitle} County`, customers_served: toCount(props.customers), level: 'county' },
        });
      }
    }

    const served = toCount(data.customers);
    const reported = data.outages === null || data.outages === undefined ? null : toCount(data.outages);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: served > 0 ? served : 691_036,
      customers_affected_reported: reported,
      outages_reported: toCount(data.incidents) || outages.length,
      outages,
      county_areas: countyAreas,
    };
  }

  /** Fallback: SAP Outage Reports HTML (county index + town drilldowns), bounded by budgetMs. */
  private async fetchFromHtmlReports(ingestedAt: string, budgetMs: number): Promise<AdapterExtractResult> {
    const deadline = Date.now() + budgetMs;
    const indexHtml = await fetchText(CMP_INDEX_URL, {
      headers: CMP_HEADERS,
      timeoutMs: Math.max(2_000, Math.min(7_000, budgetMs - 1_000)),
      retries: 0,
    });
    if (!indexHtml) {
      throw new Error('CMP index HTML fetch returned empty/null');
    }

    const sourceUpdatedAt = parseCmpUpdatedAt(indexHtml);
    const { rows: counties, totalServed, totalOut } = parseCmpRows(indexHtml);

    if (counties.length === 0 && totalServed === null) {
      throw new Error('CMP index HTML returned no county rows');
    }

    const sumServed = counties.reduce((acc, c) => acc + c.customersServed, 0);
    const sumOut = counties.reduce((acc, c) => acc + c.customersOut, 0);
    const customersServed = totalServed ?? (sumServed > 0 ? sumServed : 691_036);
    const customersOutReported = totalOut ?? sumOut;

    const activeCounties = counties.filter((c) => c.customersOut > 0);
    const outages: NormalizedOutage[] = [];

    const countyResults = await mapWithConcurrency(activeCounties, 6, async (county) => {
      const countyUpper = county.name.toUpperCase().trim();
      const countyTitle = toTitleCase(countyUpper);
      const remaining = deadline - Date.now();

      if (county.href && remaining > 1_500) {
        try {
          const countyUrl = new URL(county.href, CMP_BASE_URL).toString();
          const countyHtml = await fetchText(countyUrl, {
            headers: CMP_HEADERS,
            timeoutMs: Math.max(1_000, Math.min(5_000, remaining - 500)),
            retries: 0,
          });
          if (!countyHtml) throw new Error('Empty county HTML');
          const { rows: towns } = parseCmpRows(countyHtml);
          const activeTowns = towns.filter((t) => t.customersOut > 0);
          if (activeTowns.length > 0) {
            return activeTowns.map((town): NormalizedOutage => {
              const townUpper = town.name.toUpperCase().trim();
              const townTitle = toTitleCase(townUpper);
              const sourceId = `${countyUpper.toLowerCase()}-${stableHash(townUpper).slice(0, 8)}`;
              return {
                id: `${this.meta.utility_id}:${sourceId}`,
                source_outage_id: sourceId,
                utility_id: this.meta.utility_id,
                utility_name: this.meta.utility_name,
                source_platform: this.meta.source_platform,
                country: this.meta.country,
                region: this.meta.region,
                municipality: townTitle,
                area: `${countyTitle} County`,
                outage_type: 'unplanned',
                customers_affected: town.customersOut,
                customers_affected_masked: false,
                cause_category: 'unknown',
                cause_raw: null,
                crew_status: 'unknown',
                crew_status_raw: null,
                start_time: null,
                etr: null,
                source_updated_at: sourceUpdatedAt,
                ingested_at: ingestedAt,
                location: resolveMainePoint(townUpper, countyUpper),
                polygon: null,
                metadata: {
                  county: `${countyTitle} County`,
                  customers_served: town.customersServed,
                },
              };
            });
          }
        } catch {
          // Fall through to county-level summary outage below
        }
      }

      const sourceId = `county-${countyUpper.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      const fallback: NormalizedOutage = {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: `${countyTitle} County`,
        area: `${countyTitle} County`,
        outage_type: 'unplanned',
        customers_affected: county.customersOut,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: resolveMainePoint(null, countyUpper),
        polygon: null,
        metadata: {
          county: `${countyTitle} County`,
          customers_served: county.customersServed,
        },
      };
      return [fallback];
    });

    for (const batch of countyResults) {
      outages.push(...batch);
    }

    return {
      outages,
      customers_served: customersServed,
      customers_affected_reported: customersOutReported,
      outages_reported: outages.length,
      source_updated_at: sourceUpdatedAt,
    };
  }
}
