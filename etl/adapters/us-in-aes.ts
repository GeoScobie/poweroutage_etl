/**
 * AES Indiana (formerly Indianapolis Power & Light Co.) — Direct OMS XML Outage Adapter
 *
 * Official public XML feed powering https://myaccount.aesindiana.com/outages/outagemap.html:
 *   GET https://myaccount.aesindiana.com/OMSDATA/OMSDATA_OSI.xml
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
import { localDateTimeToIsoUtc, stableHash } from '../utils/normalize.ts';

const AES_IN_XML_URL = 'https://myaccount.aesindiana.com/OMSDATA/OMSDATA_OSI.xml';
const AES_IN_TZ = 'America/Indiana/Indianapolis';
const AES_IN_BBOX: [number, number, number, number] = [39.3, -86.8, 40.3, -85.5];

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return null;
  const val = m[1].trim();
  if (!val || val.toLowerCase() === 'null') return null;
  return val;
}

function parseAesLocalTime(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
  if (!m) return null;
  let h = Number(m[4]);
  const ap = (m[7] ?? '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return localDateTimeToIsoUtc(
    `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
    AES_IN_TZ,
  );
}

export class AesIndianaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-in-aes',
    utility_name: 'AES Indiana',
    country: 'US',
    region: 'US-IN',
    source_platform: 'aes-indiana-xml',
    bbox: AES_IN_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await fetchText(AES_IN_XML_URL, { timeoutMs: 12_000 });
    if (!xml || !xml.includes('<OutageData')) {
      throw new Error('AES Indiana XML feed returned invalid response');
    }

    const msgMatch = xml.match(/<Message>([\s\S]*?)<\/Message>/i);
    const sourceUpdatedAt =
      (msgMatch ? parseAesLocalTime(xmlTag(msgMatch[1], 'Outageat')) : null) ?? ingestedAt;
    const totalCustRaw = xmlTag(xml, 'TotalCustAffected') ?? (msgMatch ? xmlTag(msgMatch[1], 'TotalOut') : null);
    const customersAffectedReported =
      totalCustRaw != null && /^\d+$/.test(totalCustRaw) ? Number.parseInt(totalCustRaw, 10) : null;

    const outages: NormalizedOutage[] = [];
    const markerRe = /<Marker>([\s\S]*?)<\/Marker>/gi;
    let m: RegExpExecArray | null;
    while ((m = markerRe.exec(xml)) !== null) {
      const block = m[1];
      const latStr = xmlTag(block, 'Lat');
      const lngStr = xmlTag(block, 'Long');
      if (!latStr || !lngStr) continue;
      const lat = Number.parseFloat(latStr);
      const lng = Number.parseFloat(lngStr);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < AES_IN_BBOX[0] ||
        lat > AES_IN_BBOX[2] ||
        lng < AES_IN_BBOX[1] ||
        lng > AES_IN_BBOX[3]
      ) {
        continue;
      }

      const incidentId = xmlTag(block, 'IncidentId') ?? `${lat.toFixed(4)},${lng.toFixed(4)}`;
      const custRaw = xmlTag(block, 'CustAffected');
      const customers = custRaw ? Math.max(1, Number.parseInt(custRaw, 10) || 1) : 1;
      const typeRaw = xmlTag(block, 'outageType') ?? '';

      outages.push({
        id: `us-in-aes:${stableHash(incidentId)}`,
        source_outage_id: incidentId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-IN',
        municipality: 'Indianapolis',
        area: 'Marion County',
        outage_type: /planned/i.test(typeRaw) ? 'planned' : 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: parseAesLocalTime(xmlTag(block, 'OutageStart')),
        etr: parseAesLocalTime(xmlTag(block, 'Etr')),
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: 519_319,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outages.length,
      outages,
    };
  }
}
