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
const MAX_PAGES = 15;

/**
 * EIA utility IDs already covered directly by higher-fidelity US adapters.
 * Filtering these out prevents any double-counting in totals, regions, or counties.
 */
const DIRECTLY_COVERED_EIA_IDS = new Set<string>([
  // California (Cal OES)
  '14328', // PG&E
  '17609', // Southern California Edison
  '16609', // San Diego Gas & Electric
  '16534', // SMUD
  '11208', // LADWP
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
  // Northeast
  '4226',  // Con Edison
  '11171', // PSEG Long Island / LIPA
  '3249',  // Central Hudson
  '4176',  // Eversource CT (CL&P)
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
  '10170', // Kentucky Power
  '17698', // SWEPCO
  '14063', // OG&E
  '15466', // PSO Oklahoma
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
    const ingestedAt = new Date().toISOString();
    const records: OdinRecord[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        select: ODIN_SELECT,
        where: 'metersaffected > 0',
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
      if (eiaId && DIRECTLY_COVERED_EIA_IDS.has(eiaId)) continue;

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
        typeof lat === 'number' &&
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
      if (startTime) {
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

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
