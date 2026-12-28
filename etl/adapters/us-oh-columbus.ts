/**
 * City of Columbus, Ohio — Division of Power (electric only).
 * Official map: https://gis.columbus.gov/PowerOutage/
 * Uses the Incidents point layer only; Incident Extent duplicates it and
 * Hazards are not outages. Timestamps are US-formatted America/New_York.
 */
import type { AdapterExtractResult, AdapterMetadata, NormalizedOutage, OutageAdapter } from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, normalizeCrewStatus } from '../utils/normalize.ts';
import { wave24Time } from './us-wave24.ts';

export const COLUMBUS_WEBMAP =
  'https://columbus.maps.arcgis.com/sharing/rest/content/items/ee4d1ef05f8a41efa08243ac3aa43b1e/data?f=json';
export const COLUMBUS_LAYER =
  'https://services1.arcgis.com/9yy6msODkIBzkUXU/arcgis/rest/services/PublicOutages1081_Production_Public_View/FeatureServer/1';

type Row = Record<string, any>;
const HTTP = { timeoutMs: 10_000, retries: 1 };

export class ColumbusDivisionOfPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-oh-columbus',
    utility_name: 'Columbus Division of Power',
    country: 'US',
    region: 'US-OH',
    source_platform: 'arcgis-featureserver',
    // HIFLD Electric Retail Service Territories, EIA 4065 (returnExtentOnly, WGS84)
    bbox: [39.771278, -83.245784, 40.332378, -82.623558],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const now = new Date().toISOString();
    const webmap = await fetchJson<Row>(COLUMBUS_WEBMAP, HTTP);
    const layer = Array.isArray(webmap?.operationalLayers)
      ? webmap!.operationalLayers.find((l: Row) => l?.url === COLUMBUS_LAYER)
      : null;
    if (!layer || layer.visibility === false) {
      throw new Error('Columbus Division of Power public incidents layer is unavailable');
    }
    const filter = cleanText(layer.layerDefinition?.definitionExpression) ?? '1=1';
    const features: Row[] = [];
    for (let page = 0; ; page++) {
      if (page >= 20) throw new Error('Too many Columbus Division of Power outage pages');
      const params = new URLSearchParams({
        where: '(' + filter + ') AND (CUSTOMER_AFFECTED > 0 OR CUSTOMER_AFFECTED IS NULL)',
        outFields: '*',
        outSR: '4326',
        f: 'geojson',
        orderByFields: 'OBJECTID',
        resultOffset: String(features.length),
        resultRecordCount: '1000',
      });
      const data = await fetchJson<Row>(COLUMBUS_LAYER + '/query?' + params.toString(), HTTP);
      if (!data || data.error || !Array.isArray(data.features)) {
        throw new Error('Columbus Division of Power ArcGIS error: ' + (data?.error?.message ?? 'invalid response'));
      }
      features.push(...data.features);
      const more = data.exceededTransferLimit === true || data.properties?.exceededTransferLimit === true;
      if (!more) break;
      if (data.features.length === 0) throw new Error('Columbus Division of Power pagination stalled');
    }

    const dedup = new Map<string, NormalizedOutage>();
    const [south, west, north, east] = this.meta.bbox!;
    for (const f of features) {
      const p: Row = f?.properties ?? {};
      const cause = cleanText(p.CAUSE);
      const status = cleanText(p.STATUS);
      if (cause && /non.?outage|water main|sewer|natural gas/i.test(cause)) continue;
      if (status && /^(restored|closed|completed|complete|cancel+ed|resolved)$/i.test(status)) continue;
      const customers = typeof p.CUSTOMER_AFFECTED === 'number' && Number.isFinite(p.CUSTOMER_AFFECTED)
        ? Math.round(p.CUSTOMER_AFFECTED) : null;
      if (customers !== null && customers <= 0) continue;
      const planned = /planned|scheduled/i.test([cause, status].filter(Boolean).join(' '));
      const start = wave24Time(p.INCIDENT_START_TIME, 'America/New_York');
      if (planned && start && Date.parse(start) > Date.parse(now)) continue;

      const coords = f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates)
        ? f.geometry.coordinates : [];
      const [lng, lat] = coords;
      if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) ||
          lat < south || lat > north || lng < west || lng > east) continue;

      const rawId = p.INCIDENT_ID ?? p.OBJECTID ?? f.id;
      if (rawId === null || rawId === undefined || String(rawId).trim() === '') continue;
      const sourceId = String(rawId).trim();
      const id = this.meta.utility_id + ':' + sourceId;
      if (dedup.has(id)) continue;
      const causeRaw = cause && !/^(?:&lt;|<)unknown(?:>|&gt;)$/i.test(cause) ? cause : null;
      const type = planned ? 'planned' : 'unplanned';
      dedup.set(id, {
        id,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-OH',
        municipality: 'Columbus',
        area: null,
        outage_type: type,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, type),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(status),
        crew_status_raw: status,
        start_time: start,
        etr: wave24Time(p.ETR, 'America/New_York'),
        source_updated_at: null,
        ingested_at: now,
        location: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
        polygon: null,
      });
    }
    const outages = Array.from(dedup.values());
    return {
      source_updated_at: null,
      customers_served: null,
      customers_affected_reported: outages.some((o) => o.customers_affected === null)
        ? null : outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
      outages,
    };
  }
}
