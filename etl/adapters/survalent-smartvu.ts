/**
 * Shared SurvalentONE SmartVU Web Outage Portal Adapter
 *
 * Powers municipal and regional electric utilities across Canada & North America
 * running the SurvalentONE SmartVU Outage Map (jOutageMap_Google_Map.js).
 *
 * Official public XML endpoint:
 *   POST <updatePushpinUrl>   (typically <base>/Outages/Home/UpdatePushpin or <base>/Home/UpdatePushpin)
 *
 * Returns <NewDataSet /> when 0 outages, or <NewDataSet> containing case rows with:
 *   <SERIAL>, <AVGLAT>, <AVGLONG>, <PLANNED>, <OUTTIME>, <INITCUST>, <CURCUST>,
 *   <RESTORETIME>, <RESTRANGE>, <DESCCAUSE>, <MESSAGE>, <CASESTAT>, <CREWSTAT>, <WORKSTAT>, <COORDLIST>
 *
 * Normalization rules:
 * - Unplanned (and Unverified with customers_out > 0) -> outage_type: 'unplanned'
 * - Planned / Scheduled (PLANNED = 1 / true)          -> outage_type: 'planned'
 * - Restored / historical cases                       -> excluded
 *
 * Always polls the utility's own SmartVU portal directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { latLngPairsToPolygon, polygonCentroid } from '../utils/geo.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface SurvalentSmartVuConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Full POST URL to Home/UpdatePushpin */
  updatePushpinUrl: string;
  /** IANA timezone for local timestamps when no offset is present */
  timezone: string;
  /** Expected WGS84 service bounds [minLat, minLng, maxLat, maxLng] */
  bbox: [number, number, number, number];
  /** Default municipality name when the portal does not emit a city field */
  defaultMunicipality?: string;
}

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\s[^>]*)?>([\s\S]*?)<\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return null;
  const val = m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  if (!val || val.toLowerCase() === 'null') return null;
  return val;
}

function parseSmartVuTimestamp(raw: string | null, tz: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || /^(?:unknown|tbd|n\/a|pending|assessing)$/i.test(s)) return null;
  // ISO-8601 with offset / Z
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return toIsoUtc(s);
  // YYYY-MM-DD HH:mm(:ss)?
  if (/^\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}/.test(s)) {
    return localDateTimeToIsoUtc(s, tz);
  }
  // MM/DD/YYYY HH:mm(:ss)? (AM|PM)?
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i,
  );
  if (m) {
    let h = Number(m[4]);
    const ap = (m[7] ?? '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    const isoLocal = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`;
    return localDateTimeToIsoUtc(isoLocal, tz);
  }
  return toIsoUtc(s);
}

function parseCoordList(raw: string | null, bbox: [number, number, number, number]): GeoPolygon | null {
  if (!raw) return null;
  const nums = raw
    .split(/[,\s]+/)
    .map((s) => Number.parseFloat(s))
    .filter((n) => Number.isFinite(n));
  if (nums.length < 6) return null;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const a = nums[i];
    const b = nums[i + 1];
    // SmartVU COORDLIST is typically lat,lng pairs; detect lng,lat if swapped
    if (a >= bbox[0] - 1 && a <= bbox[2] + 1 && b >= bbox[1] - 1 && b <= bbox[3] + 1) {
      pairs.push([a, b]);
    } else if (b >= bbox[0] - 1 && b <= bbox[2] + 1 && a >= bbox[1] - 1 && a <= bbox[3] + 1) {
      pairs.push([b, a]);
    }
  }
  return pairs.length >= 3 ? latLngPairsToPolygon(pairs) : null;
}

function crewStatusFromCode(crewStat: string | null, workStat: string | null): string | null {
  const c = cleanText(crewStat);
  if (c && !/^\d+$/.test(c)) return c;
  switch (c) {
    case '1':
      return 'Crew Assigned';
    case '2':
      return 'Crew En Route';
    case '3':
      return 'Crew On Site';
    case '4':
      return 'Restoring Power';
    default:
      break;
  }
  const w = cleanText(workStat);
  if (w && !/^\d+$/.test(w)) return w;
  return null;
}

export class SurvalentSmartVuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: SurvalentSmartVuConfig;

  constructor(cfg: SurvalentSmartVuConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'survalent-smartvu',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await fetchText(this.cfg.updatePushpinUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
      timeoutMs: 12_000,
    });

    if (!xml || !/<(?:NewDataSet|DocumentElement|Outages|Pushpin)/i.test(xml)) {
      throw new Error(`Survalent SmartVU (${this.cfg.utility_id}) returned non-XML response`);
    }

    // Empty dataset fast-path: <NewDataSet /> or <NewDataSet></NewDataSet>
    if (/<NewDataSet\s*\/>/i.test(xml)) {
      return {
        outages: [],
        source_updated_at: ingestedAt,
        customers_served: null,
        customers_affected_reported: 0,
      outages_reported: 0,
      };
    }

    const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();

    // SmartVU rows are typically <Table>, <Table1>, <Case>, or <Pushpin>
    const rowRe = /<(Table\d*|Case|Pushpin|Outage)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(xml)) !== null) {
      const block = m[2];
      const statusRaw = xmlTag(block, 'STATUS') ?? xmlTag(block, 'CASESTAT');
      // Exclude restored / historical records
      if (statusRaw && /restored|closed|completed/i.test(statusRaw)) continue;

      const plannedRaw = xmlTag(block, 'PLANNED') ?? xmlTag(block, 'ISPLANNED');
      const isPlanned =
        plannedRaw === '1' ||
        plannedRaw?.toLowerCase() === 'true' ||
        plannedRaw?.toLowerCase() === 'yes' ||
        plannedRaw?.toLowerCase() === 'planned';
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const curCustRaw = xmlTag(block, 'CURCUST') ?? xmlTag(block, 'CUSTOMERS') ?? xmlTag(block, 'INITCUST');
      const parsedCust = curCustRaw != null ? Number.parseInt(curCustRaw.replace(/[^\d]/g, ''), 10) : NaN;
      const customers = Number.isFinite(parsedCust) ? parsedCust : null;
      // Exclude zero-customer restored/ghost rows on unplanned events
      if (!isPlanned && customers !== null && customers <= 0) continue;

      const polygon = parseCoordList(
        xmlTag(block, 'COORDLIST') ?? xmlTag(block, 'COORDS'),
        this.cfg.bbox,
      );

      let lat = Number.parseFloat(xmlTag(block, 'AVGLAT') ?? xmlTag(block, 'LAT') ?? '');
      let lng = Number.parseFloat(xmlTag(block, 'AVGLONG') ?? xmlTag(block, 'LNG') ?? xmlTag(block, 'LON') ?? '');
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        const c = polygonCentroid(polygon);
        if (c) {
          lat = c.lat;
          lng = c.lng;
        }
      }
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < minLat ||
        lat > maxLat ||
        lng < minLng ||
        lng > maxLng
      ) {
        continue;
      }

      const serial =
        xmlTag(block, 'SERIAL') ??
        xmlTag(block, 'CASEID') ??
        xmlTag(block, 'ID') ??
        `${lat.toFixed(4)},${lng.toFixed(4)}`;
      if (seen.has(serial)) continue;
      seen.add(serial);

      const causeRaw = cleanText(xmlTag(block, 'DESCCAUSE') ?? xmlTag(block, 'CAUSE'));
      const crewRaw = crewStatusFromCode(xmlTag(block, 'CREWSTAT'), xmlTag(block, 'WORKSTAT'));
      const areaRaw = cleanText(xmlTag(block, 'MESSAGE') ?? xmlTag(block, 'AREA') ?? xmlTag(block, 'LOCATION'));
      const startTime = parseSmartVuTimestamp(xmlTag(block, 'OUTTIME'), this.cfg.timezone);
      const etr = parseSmartVuTimestamp(
        xmlTag(block, 'RESTORETIME') ?? xmlTag(block, 'RESTRANGE'),
        this.cfg.timezone,
      );

      outages.push({
        id: `${this.cfg.utility_id}:${stableHash(serial)}`,
        source_outage_id: serial,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: this.cfg.defaultMunicipality ?? null,
        area: areaRaw,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon,
      });
    }

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
    };
  }
}
