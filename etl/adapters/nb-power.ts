/**
 * NB Power Adapter (New Brunswick, Canada)
 * Multi-layer Esri ArcGIS ADMS FeatureServer:
 *   - Layer 0: Transformers Without Power Singles (point incidents)
 *   - Layer 6: Transformers With No Power Hulls (polygon incidents)
 *   - Layer 5: ADMS_OutagesLevelPt0 (authoritative provincial rollup)
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, stableHash, toIsoUtc } from '../utils/normalize.ts';

const NB_BASE =
  'https://services1.arcgis.com/nXhKU3TMjpIZsCx0/ArcGIS/rest/services/ADMS_PublicOutageADMS_Prod/FeatureServer';

interface NbGeoJsonFeature {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: Record<string, unknown> | null;
}

interface NbGeoJson {
  features?: NbGeoJsonFeature[];
}

export class NbPowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-nb-nbpower',
    utility_name: 'NB Power',
    country: 'CA',
    region: 'CA-NB',
    source_platform: 'nbpower-arcgis',
    bbox: [44.6, -69.05, 48.07, -63.77],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const qs = 'where=1%3D1&outFields=*&outSR=4326&f=geojson';

    const [singles, hulls, totals] = await Promise.all([
      fetchJson<NbGeoJson>(`${NB_BASE}/0/query?${qs}`),
      fetchJson<NbGeoJson>(`${NB_BASE}/6/query?${qs}`, { allow404: true }),
      fetchJson<NbGeoJson>(`${NB_BASE}/5/query?${qs}`, { allow404: true }),
    ]);

    const grouped = new Map<
      string,
      {
        customers: number;
        location: GeoPoint | null;
        polygon: GeoPolygon | null;
        updatedMs: number;
        transformers: number;
      }
    >();

    // Process polygon hulls first (multi-transformer outages)
    for (const feat of hulls?.features ?? []) {
      const p = feat.properties ?? {};
      const incidentId = cleanText(String(p.Incident_ID ?? ''));
      const cust = typeof p.CustEff === 'number' ? p.CustEff : 0;
      const txCnt = typeof p.TxCnt === 'number' ? p.TxCnt : 1;

      let polygon: GeoPolygon | null = null;
      if (feat.geometry?.type === 'Polygon' && Array.isArray(feat.geometry.coordinates)) {
        polygon = {
          type: 'Polygon',
          coordinates: feat.geometry.coordinates as number[][][],
        };
      }
      const location = polygonCentroid(polygon);
      const key =
        incidentId ||
        stableHash(`${location?.lat}|${location?.lng}|hull|${cust}`);

      grouped.set(key, {
        customers: cust,
        location,
        polygon,
        updatedMs: 0,
        transformers: txCnt,
      });
    }

    // Aggregate single-transformer points by Incident_ID
    for (const feat of singles?.features ?? []) {
      const p = feat.properties ?? {};
      const incidentId = cleanText(String(p.Incident_ID ?? ''));
      const cust = typeof p.CustEff === 'number' ? p.CustEff : 0;
      const ts = typeof p.DateTimeStamp === 'number' ? p.DateTimeStamp : 0;

      let point: GeoPoint | null = null;
      if (feat.geometry?.type === 'Point' && Array.isArray(feat.geometry.coordinates)) {
        const [lng, lat] = feat.geometry.coordinates as number[];
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          point = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }
      }

      const key =
        incidentId ||
        stableHash(`${p.FieldLocationID ?? ''}|${point?.lat}|${point?.lng}`);

      const existing = grouped.get(key);
      if (existing) {
        // Avoid double counting if already captured by hull
        if (!existing.polygon) {
          existing.customers += cust;
          existing.transformers += 1;
        }
        if (ts > existing.updatedMs) existing.updatedMs = ts;
        if (!existing.location && point) existing.location = point;
      } else {
        grouped.set(key, {
          customers: cust,
          location: point,
          polygon: null,
          updatedMs: ts,
          transformers: 1,
        });
      }
    }

    let latestUpdatedMs = 0;
    const outages: NormalizedOutage[] = [];

    for (const [sourceOutageId, rec] of grouped.entries()) {
      if (rec.updatedMs > latestUpdatedMs) latestUpdatedMs = rec.updatedMs;
      const updatedIso = rec.updatedMs > 0 ? toIsoUtc(rec.updatedMs) : null;

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: null,
        outage_type: 'unplanned',
        customers_affected: rec.customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: updatedIso,
        etr: null,
        source_updated_at: updatedIso ?? ingestedAt,
        ingested_at: ingestedAt,
        location: rec.location,
        polygon: rec.polygon,
        metadata: {
          transformers_affected: rec.transformers,
        },
      });
    }

    const summaryProps = totals?.features?.[0]?.properties;
    const reportedCust =
      typeof summaryProps?.CustEff === 'number'
        ? summaryProps.CustEff
        : outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
    const reportedOutages =
      typeof summaryProps?.NoOfOutages === 'number'
        ? summaryProps.NoOfOutages
        : outages.length;

    return {
      source_updated_at:
        latestUpdatedMs > 0 ? new Date(latestUpdatedMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: reportedCust,
      outages_reported: reportedOutages,
      outages,
    };
  }
}
