/**
 * Puget Sound Energy Adapter (Western Washington, USA)
 * Endpoint: https://www.pse.com/api/sitecore/OutageMap/AnonymoussMapListView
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
import { latLngPairsToPolygon } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const PSE_URL = 'https://www.pse.com/api/sitecore/OutageMap/AnonymoussMapListView';

interface PseAttribute {
  Name?: string;
  RefName?: string;
  Value?: string;
}

interface PseMapItem {
  DataProvider?: {
    Attributes?: PseAttribute[];
    PointOfInterest?: {
      Id?: string;
      Title?: string;
      Latitude?: string | number;
      Longitude?: string | number;
      PlannedOutage?: boolean;
    };
  };
  Polygon?: Array<{ Latitude?: string | number; Longitude?: string | number }>;
}

interface PseResponse {
  UnplannedOutageSummary?: {
    CustomerAfftectedCount?: number;
    OutageCount?: number;
  };
  PlannedOutageSummary?: {
    CustomerAfftectedCount?: number;
    OutageCount?: number;
  };
  PseMap?: PseMapItem[];
}

function attrVal(attrs: PseAttribute[], key: string): string | null {
  const found = attrs.find(
    (a) =>
      a.RefName?.toLowerCase() === key.toLowerCase() ||
      a.Name?.toLowerCase() === key.toLowerCase()
  );
  return cleanText(found?.Value);
}

export class PugetSoundEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-wa-pse',
    utility_name: 'Puget Sound Energy',
    country: 'US',
    region: 'US-WA',
    source_platform: 'pse-json',
    bbox: [46.6, -123.3, 49.0, -120.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const res = await fetchJson<PseResponse>(PSE_URL);
    const items = Array.isArray(res?.PseMap) ? res.PseMap : [];

    const outages: NormalizedOutage[] = [];

    for (const item of items) {
      const poi = item.DataProvider?.PointOfInterest;
      const attrs = item.DataProvider?.Attributes ?? [];

      const lat = Number(poi?.Latitude);
      const lng = Number(poi?.Longitude);
      const location: GeoPoint | null =
        Number.isFinite(lat) && Number.isFinite(lng)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      let polygon: GeoPolygon | null = null;
      if (Array.isArray(item.Polygon) && item.Polygon.length >= 3) {
        const pairs: Array<[number, number]> = [];
        for (const pt of item.Polygon) {
          const pLat = Number(pt.Latitude);
          const pLng = Number(pt.Longitude);
          if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
            pairs.push([pLat, pLng]);
          }
        }
        polygon = latLngPairsToPolygon(pairs);
      }

      const custStr = attrVal(attrs, 'Customers impacted');
      const customersAffected =
        custStr && /^\d+$/.test(custStr.replace(/,/g, ''))
          ? Number(custStr.replace(/,/g, ''))
          : null;

      const causeRaw = attrVal(attrs, 'Cause');
      const crewRaw = attrVal(attrs, 'Status');
      const isPlanned = poi?.PlannedOutage === true;
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const sourceOutageId =
        cleanText(poi?.Id) ?? stableHash(`${lat}|${lng}|${custStr}|${causeRaw}`);

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cleanText(poi?.Title),
        area: null,
        outage_type: outageType,
        customers_affected: customersAffected,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
        metadata: {
          start_time_raw: attrVal(attrs, 'StartDate'),
          etr_raw: attrVal(attrs, 'Est. restoration time'),
          last_updated_raw: attrVal(attrs, 'LastUpdated'),
        },
      });
    }

    const reportedCust =
      (res?.UnplannedOutageSummary?.CustomerAfftectedCount ?? 0) +
      (res?.PlannedOutageSummary?.CustomerAfftectedCount ?? 0);
    const reportedOutages =
      (res?.UnplannedOutageSummary?.OutageCount ?? 0) +
      (res?.PlannedOutageSummary?.OutageCount ?? 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: reportedCust || outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: reportedOutages || outages.length,
      outages,
    };
  }
}
