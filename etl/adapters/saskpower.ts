/**
 * SaskPower Adapter (Saskatchewan, Canada)
 * Endpoint: https://www.saskpower.com/api/sitecore/Content/GetOutageJsonFile
 *
 * Extracts structured outage alerts, parses affected customer counts and outage
 * reasons from alert text, and maps Saskatchewan regions to centroid coordinates.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause } from '../utils/normalize.ts';

const SASKPOWER_URL =
  'https://www.saskpower.com/api/sitecore/Content/GetOutageJsonFile';

interface SaskPowerAlert {
  CreateDate?: string;
  Message?: string;
}

interface SaskPowerOutage {
  OutageId: number;
  RegionId?: number;
  Region?: string;
  Planned?: string;
  Alerts?: SaskPowerAlert[];
}

interface SaskPowerResponse {
  Outages?: SaskPowerOutage[];
}

/** Approximate coordinates for major SaskPower service regions */
const SK_REGION_CENTROIDS: Record<string, GeoPoint> = {
  regina: { lat: 50.4452, lng: -104.6189 },
  saskatoon: { lat: 52.1332, lng: -106.67 },
  'prince albert': { lat: 53.2033, lng: -105.7531 },
  'moose jaw': { lat: 50.3933, lng: -105.5519 },
  'swift current': { lat: 50.2881, lng: -107.7939 },
  yorkton: { lat: 51.2139, lng: -102.4628 },
  'north battleford': { lat: 52.7575, lng: -108.2861 },
  estevan: { lat: 49.1392, lng: -102.9861 },
  weyburn: { lat: 49.6611, lng: -103.8525 },
  lloydminster: { lat: 53.278, lng: -110.005 },
  melfort: { lat: 52.8564, lng: -104.61 },
  humboldt: { lat: 52.2019, lng: -105.1231 },
  meadow: { lat: 54.1297, lng: -108.4347 },
  'meadow lake': { lat: 54.1297, lng: -108.4347 },
  kindersley: { lat: 51.4678, lng: -109.1567 },
  moosomin: { lat: 50.1419, lng: -101.6689 },
  tisdale: { lat: 52.85, lng: -104.05 },
  nipawin: { lat: 53.3667, lng: -104.0 },
  'la ronge': { lat: 55.1001, lng: -105.2842 },
  assiniboia: { lat: 49.6333, lng: -105.9833 },
  shaunavon: { lat: 49.65, lng: -108.4167 },
  rosetown: { lat: 51.55, lng: -107.99 },
  melville: { lat: 50.9306, lng: -102.8078 },
  kamsack: { lat: 51.5647, lng: -101.8947 },
  wynyard: { lat: 51.7667, lng: -104.1833 },
  'maple creek': { lat: 49.9083, lng: -109.4783 },
};

function parseCustomersFromMessage(msg: string): number | null {
  const m = msg.match(/customers?\s+affected[:\s]+([\d,]+)/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function parseReasonFromMessage(msg: string): string | null {
  const m = msg.match(/outage\s+reason[:\s]+([^.]+)\.?/i);
  return m ? cleanText(m[1]) : null;
}

export class SaskPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-sk-saskpower',
    utility_name: 'SaskPower',
    country: 'CA',
    region: 'CA-SK',
    source_platform: 'saskpower-json',
    bbox: [49.0, -110.0, 60.0, -101.36],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const res = await fetchJson<SaskPowerResponse>(SASKPOWER_URL);
    const items = Array.isArray(res?.Outages) ? res.Outages : [];

    const outages: NormalizedOutage[] = [];

    for (const item of items) {
      const regionName = cleanText(item.Region);
      const latestAlert = item.Alerts?.[0];
      const msg = cleanText(latestAlert?.Message) ?? '';

      const isPlanned = /planned/i.test(item.Planned ?? '') || /planned outage/i.test(msg);
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const customersAffected = parseCustomersFromMessage(msg);
      const causeRaw = parseReasonFromMessage(msg) ?? (isPlanned ? 'Planned outage' : null);
      const location = regionName
        ? SK_REGION_CENTROIDS[regionName.toLowerCase()] ?? null
        : null;

      const sourceOutageId = String(item.OutageId);

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: regionName,
        area: msg || null,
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
        metadata: {
          alert_created: latestAlert?.CreateDate ?? null,
          alert_count: item.Alerts?.length ?? 0,
          approximate_location: location !== null,
        },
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
