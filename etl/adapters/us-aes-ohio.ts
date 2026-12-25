/**
 * AES Ohio (formerly Dayton Power & Light Co.) — Direct OMS XML Outage Adapter
 *
 * Official public XML feed powering https://myprofile.aes-ohio.com/Outages/Outages.html:
 *   GET https://myprofile.aes-ohio.com/DATA/DPLOMSDATA.xml
 *
 * Returns:
 *   <Incidents>
 *     <Markers>
 *       <LAT>39.70447011</LAT>
 *       <LNG>-84.15579188</LNG>
 *       <TOTALCUSTS>1</TOTALCUSTS>
 *       <INCIDENTID>1827627</INCIDENTID>
 *       <IND>D</IND>
 *       <COUNTY>MONTGOMERY</COUNTY>
 *       <OutageTime>12/25/2026 03:07 PM</OutageTime>
 *       <EstimateTime>12/25/2026 05:00 PM</EstimateTime>
 *     </Markers>
 *     ...
 *     <Message>
 *       <TotalOut>49</TotalOut>
 *       <Outageat>12/25/2026 3:20:32 PM</Outageat>
 *     </Message>
 *   </Incidents>
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const AES_OHIO_XML_URL = 'https://myprofile.aes-ohio.com/DATA/DPLOMSDATA.xml';
const AES_OHIO_TZ = 'America/New_York';
/** West-central / southwest Ohio WGS84 service bounds [minLat, minLng, maxLat, maxLng] */
const AES_OHIO_BBOX: [number, number, number, number] = [38.4, -85.1, 41.2, -82.0];

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return null;
  const val = m[1].trim();
  if (!val || val.toLowerCase() === 'null') return null;
  return val;
}

function titleCaseCounty(raw: string | null): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  return s
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase()) + (s.toLowerCase().endsWith('county') ? '' : ' County');
}

function parseAesLocalTime(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i,
  );
  if (!m) return null;
  let h = Number(m[4]);
  const ap = (m[7] ?? '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return localDateTimeToIsoUtc(
    `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
    AES_OHIO_TZ,
  );
}

export class AesOhioAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-oh-aes',
    utility_name: 'AES Ohio',
    country: 'US',
    region: 'US-OH',
    source_platform: 'aes-ohio-xml',
    bbox: AES_OHIO_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await fetchText(AES_OHIO_XML_URL, { timeoutMs: 12_000 });
    if (!xml || !xml.includes('<Incidents')) {
      throw new Error('AES Ohio XML feed returned invalid response');
    }

    const msgMatch = xml.match(/<Message>([\s\S]*?)<\/Message>/i);
    const sourceUpdatedAt =
      (msgMatch ? parseAesLocalTime(xmlTag(msgMatch[1], 'Outageat')) : null) ?? ingestedAt;
    const totalOutRaw = msgMatch ? xmlTag(msgMatch[1], 'TotalOut') : null;
    const customersAffectedReported =
      totalOutRaw != null && /^\d+$/.test(totalOutRaw) ? Number.parseInt(totalOutRaw, 10) : null;

    const outages: NormalizedOutage[] = [];
    const markerRe = /<Markers>([\s\S]*?)<\/Markers>/gi;
    let m: RegExpExecArray | null;
    while ((m = markerRe.exec(xml)) !== null) {
      const block = m[1];
      const latStr = xmlTag(block, 'LAT');
      const lngStr = xmlTag(block, 'LNG');
      if (!latStr || !lngStr) continue;
      const lat = Number.parseFloat(latStr);
      const lng = Number.parseFloat(lngStr);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < AES_OHIO_BBOX[0] ||
        lat > AES_OHIO_BBOX[2] ||
        lng < AES_OHIO_BBOX[1] ||
        lng > AES_OHIO_BBOX[3]
      ) {
        continue;
      }

      const incidentId =
        xmlTag(block, 'INCIDENTID') ?? `${lat.toFixed(4)},${lng.toFixed(4)}`;
      const custRaw = xmlTag(block, 'TOTALCUSTS');
      const customers = custRaw ? Math.max(1, Number.parseInt(custRaw, 10) || 1) : 1;
      const county = titleCaseCounty(xmlTag(block, 'COUNTY'));
      const ind = xmlTag(block, 'IND');
      const crewStatus = normalizeCrewStatus(ind === 'D' ? 'Crew Dispatched' : ind === 'A' ? 'Crew Assigned' : null);

      outages.push({
        id: `us-oh-aes:${stableHash(incidentId)}`,
        source_outage_id: incidentId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-OH',
        municipality: county,
        area: county,
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: crewStatus,
        crew_status_raw: ind,
        start_time: parseAesLocalTime(xmlTag(block, 'OutageTime')),
        etr: parseAesLocalTime(xmlTag(block, 'EstimateTime')),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outages.length,
      outages,
    };
  }
}
