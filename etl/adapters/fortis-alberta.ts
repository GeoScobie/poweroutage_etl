/**
 * FortisAlberta Adapter (Southern & Central Rural Alberta, Canada)
 * Endpoints:
 *   - https://fortisalberta.azure-api.net/outages/markers?north=60&south=48.9&east=-109.9&west=-120.1
 *   - https://fortisalberta.azure-api.net/outages/planned/markers?north=60&south=48.9&east=-109.9&west=-120.1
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
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const FORTIS_AB_BASE = 'https://fortisalberta.azure-api.net';
const AB_BBOX_QS = 'north=60&south=48.9&east=-109.9&west=-120.1';
const AB_TZ = 'America/Edmonton';

interface FortisAbFeature {
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  } | null;
  properties?: {
    Number?: string | number;
    CustomersAffected?: number | null;
    IsPlanned?: number | boolean;
    Status?: string | null;
    Reason?: string | null;
    OutageStart?: string | null;
    EstimatedRestore?: string | null;
    Schedule?: Array<{ Start?: string; End?: string }>;
    MarkerCoordinate?: { Latitude?: number; Longitude?: number };
  };
}

interface FortisAbCollection {
  features?: FortisAbFeature[];
}

function parseAbTime(val: string | null | undefined): string | null {
  if (!val || !val.trim()) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(val.trim())) {
    return toIsoUtc(val);
  }
  return localDateTimeToIsoUtc(val.replace('T', ' ').slice(0, 19), AB_TZ);
}

export class FortisAlbertaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-ab-fortisalberta',
    utility_name: 'FortisAlberta',
    country: 'CA',
    region: 'CA-AB',
    source_platform: 'fortisalberta-geojson',
    bbox: [49.0, -120.0, 56.0, -110.0],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [activeCol, plannedCol] = await Promise.all([
      fetchJson<FortisAbCollection>(`${FORTIS_AB_BASE}/outages/markers?${AB_BBOX_QS}`),
      fetchJson<FortisAbCollection>(
        `${FORTIS_AB_BASE}/outages/planned/markers?${AB_BBOX_QS}`,
        { allow404: true }
      ),
    ]);

    const dedup = new Map<string, NormalizedOutage>();

    const processFeatures = (
      features: FortisAbFeature[],
      fromPlannedEndpoint: boolean
    ) => {
      for (const feat of features) {
        const p = feat.properties ?? {};
        const coords = feat.geometry?.coordinates;
        let location: GeoPoint | null = null;
        if (Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
          location = {
            lng: Number(coords[0].toFixed(6)),
            lat: Number(coords[1].toFixed(6)),
          };
        } else if (
          typeof p.MarkerCoordinate?.Latitude === 'number' &&
          typeof p.MarkerCoordinate?.Longitude === 'number'
        ) {
          location = {
            lat: Number(p.MarkerCoordinate.Latitude.toFixed(6)),
            lng: Number(p.MarkerCoordinate.Longitude.toFixed(6)),
          };
        }

        const isPlanned =
          fromPlannedEndpoint || p.IsPlanned === 1 || p.IsPlanned === true;
        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
        const causeRaw = cleanText(p.Reason);
        const crewRaw = cleanText(p.Status);
        const firstSched = p.Schedule?.[0];

        const startTime =
          parseAbTime(p.OutageStart) ?? parseAbTime(firstSched?.Start);
        const etr =
          parseAbTime(p.EstimatedRestore) ?? parseAbTime(firstSched?.End);

        const sourceOutageId =
          p.Number !== undefined && p.Number !== null && String(p.Number).trim()
            ? String(p.Number).trim()
            : stableHash(`${location?.lat}|${location?.lng}|${startTime}|${causeRaw}`);

        const id = `${this.meta.utility_id}:${sourceOutageId}`;
        if (dedup.has(id)) continue;

        dedup.set(id, {
          id,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: null,
          area: null,
          outage_type: outageType,
          customers_affected:
            typeof p.CustomersAffected === 'number' ? p.CustomersAffected : null,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: startTime,
          etr,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon: null,
        });
      }
    };

    processFeatures(activeCol?.features ?? [], false);
    processFeatures(plannedCol?.features ?? [], true);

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
