/**
 * California Statewide Power Outages Adapter (Cal OES Public View)
 * Consolidates PG&E, Southern California Edison (SCE), San Diego Gas & Electric (SDG&E),
 * SMUD, and LADWP via the official California Governor's Office of Emergency Services feed.
 *
 * Endpoint:
 *   https://services.arcgis.com/BLN4oKB0N1YSgvY8/arcgis/rest/services/Power_Outages_(View)/FeatureServer/0
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const CALOES_URL =
  'https://services.arcgis.com/BLN4oKB0N1YSgvY8/arcgis/rest/services/Power_Outages_(View)/FeatureServer/0/query';

const CA_UTILITY_NAMES: Record<string, string> = {
  PGE: 'PG&E',
  SCE: 'Southern California Edison',
  SDGE: 'San Diego Gas & Electric',
  SMUD: 'SMUD',
  LADWP: 'LADWP',
};

interface CalOesFeature {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: {
    OBJECTID?: number;
    IncidentId?: string | number | null;
    UtilityCompany?: string | null;
    StartDate?: number | null;
    EstimatedRestoreDate?: number | null;
    Cause?: string | null;
    ImpactedCustomers?: number | null;
    County?: string | null;
    OutageStatus?: string | null;
    OutageType?: string | null;
    GlobalID?: string | null;
  };
}

interface CalOesGeoJson {
  features?: CalOesFeature[];
}

export class CalOesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-ca-caloes',
    utility_name: 'California Statewide (PG&E / SCE / SDG&E / SMUD)',
    country: 'US',
    region: 'US-CA',
    source_platform: 'caloes-arcgis',
    bbox: [32.53, -124.48, 42.01, -114.13],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const params = new URLSearchParams({
      where: "OutageStatus='Active'",
      outFields: '*',
      outSR: '4326',
      f: 'geojson',
    });

    const data = await fetchJson<CalOesGeoJson>(`${CALOES_URL}?${params.toString()}`);
    const features = Array.isArray(data?.features) ? data.features : [];

    const dedup = new Map<string, NormalizedOutage>();

    for (const feat of features) {
      const p = feat.properties ?? {};
      const utilCode = cleanText(p.UtilityCompany)?.toUpperCase() ?? 'UNKNOWN';
      const utilDisplay = CA_UTILITY_NAMES[utilCode] ?? utilCode;

      const isPlanned =
        Boolean(p.OutageType) &&
        !/not\s+planned|unplanned/i.test(p.OutageType ?? '') &&
        /planned|psps/i.test(p.OutageType ?? '');
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const causeRaw = cleanText(p.Cause);
      const county = cleanText(p.County);
      const startTime = toIsoUtc(p.StartDate);
      const etr = toIsoUtc(p.EstimatedRestoreDate);

      let location: GeoPoint | null = null;
      let polygon: GeoPolygon | null = null;
      if (feat.geometry?.type === 'Point' && Array.isArray(feat.geometry.coordinates)) {
        const [lng, lat] = feat.geometry.coordinates as number[];
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }
      } else if (
        feat.geometry?.type === 'Polygon' &&
        Array.isArray(feat.geometry.coordinates)
      ) {
        polygon = {
          type: 'Polygon',
          coordinates: feat.geometry.coordinates as number[][][],
        };
        location = polygonCentroid(polygon);
      }

      const rawId =
        p.IncidentId !== null && p.IncidentId !== undefined && String(p.IncidentId).trim()
          ? `${utilCode.toLowerCase()}-${String(p.IncidentId).trim()}`
          : p.GlobalID ?? String(p.OBJECTID ?? stableHash(JSON.stringify(p)));

      const id = `${this.meta.utility_id}:${rawId}`;
      if (dedup.has(id)) continue;

      dedup.set(id, {
        id,
        source_outage_id: rawId,
        utility_id: `us-ca-${utilCode.toLowerCase()}`,
        utility_name: utilDisplay,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: county ? `${county} County` : null,
        area: null,
        outage_type: outageType,
        customers_affected:
          typeof p.ImpactedCustomers === 'number' ? p.ImpactedCustomers : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: cleanText(p.OutageStatus),
        start_time: startTime,
        etr,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
        metadata: {
          caloes_utility_code: utilCode,
          caloes_outage_type: cleanText(p.OutageType),
        },
      });
    }

    const outages = Array.from(dedup.values());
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
