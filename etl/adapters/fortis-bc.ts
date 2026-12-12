/**
 * FortisBC Electric Adapter (Southern Interior BC, Canada)
 * Endpoint: POST https://outages.fortisbc.com/Outages/Home/UpdatePushpin
 * Returns XML <NewDataSet><OMSCASES>...</OMSCASES></NewDataSet> (or <NewDataSet /> when 0 outages).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText, normalizeCause, stableHash } from '../utils/normalize.ts';

const FORTISBC_URL = 'https://outages.fortisbc.com/Outages/Home/UpdatePushpin';

function extractXmlTag(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? cleanText(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')) : null;
}

export class FortisBcAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-bc-fortisbc',
    utility_name: 'FortisBC Electric',
    country: 'CA',
    region: 'CA-BC',
    source_platform: 'fortisbc-xml',
    bbox: [49.0, -120.8, 50.6, -116.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = (await fetchText(FORTISBC_URL, { method: 'POST' })) ?? '';

    const caseMatches = xml.match(/<OMSCASES>[\s\S]*?<\/OMSCASES>/gi) ?? [];
    const outages: NormalizedOutage[] = [];

    for (const block of caseMatches) {
      const serial = extractXmlTag(block, 'SERIAL');
      const latStr = extractXmlTag(block, 'AVGLAT');
      const lngStr = extractXmlTag(block, 'AVGLONG');
      const plannedFlag = extractXmlTag(block, 'PLANNED');
      const custStr = extractXmlTag(block, 'CUSTOMERS') ?? extractXmlTag(block, 'CUST_AFFECTED');
      const causeRaw = extractXmlTag(block, 'CAUSE');
      const area = extractXmlTag(block, 'AREA') ?? extractXmlTag(block, 'LOCATION');

      const lat = latStr ? Number(latStr) : NaN;
      const lng = lngStr ? Number(lngStr) : NaN;
      const location =
        Number.isFinite(lat) && Number.isFinite(lng)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const isPlanned = plannedFlag === '1' || /^true|yes|y$/i.test(plannedFlag ?? '');
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const customersAffected =
        custStr && /^\d+$/.test(custStr) ? Number(custStr) : null;

      const sourceOutageId = serial ?? stableHash(`${latStr}|${lngStr}|${block}`);

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area,
        outage_type: outageType,
        customers_affected: customersAffected,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
