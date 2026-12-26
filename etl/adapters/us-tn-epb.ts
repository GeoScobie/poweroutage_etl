/**
 * EPB of Chattanooga — Direct Electric Outage JSON Adapter
 *
 * Official public JSON API powering https://epb.com/outage-and-storm-center/energy-outages/:
 *   GET https://api.epb.com/web/api/v2/outages/energy/incidents
 *
 * Strictly electric-only (/outages/energy/incidents — excludes /outages/fiber/incidents).
 *
 * Always poll the official utility source directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCrewStatus, stableHash } from '../utils/normalize.ts';

const EPB_ENERGY_INCIDENTS_URL = 'https://api.epb.com/web/api/v2/outages/energy/incidents';

interface EpbIncident {
  id?: string | number | null;
  incident_id?: string | number | null;
  incident_status?: string | null;
  customer_quantity?: number | null;
  latitude?: number | null;
  longitude?: number | null;
}

interface EpbIncidentsResponse {
  incidents?: EpbIncident[] | null;
  summary?: {
    customers_affected?: number | null;
    outage_incidents?: number | null;
    customer_repairs_in_progress?: number | null;
    repairs_in_progress?: number | null;
  } | null;
}

export interface EpbAdapterConfig {
  bbox?: [number, number, number, number];
}

function mapEpbStatus(raw: string | null): { crew: NormalizedOutage['crew_status']; label: string | null } {
  if (!raw) return { crew: 'unknown', label: null };
  switch (raw.toUpperCase()) {
    case 'OUTAGE_REPORTED':
      return { crew: 'unassigned', label: 'Outage Reported' };
    case 'EN_ROUTE':
      return { crew: 'en_route', label: 'Crew En Route' };
    case 'REPAIR_IN_PROGRESS':
      return { crew: 'on_site', label: 'Repair in Progress' };
    default:
      return { crew: normalizeCrewStatus(raw), label: raw };
  }
}

export class EpbOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;

  constructor(cfg: EpbAdapterConfig = {}) {
    this.meta = {
      utility_id: 'us-tn-epb',
      utility_name: 'EPB of Chattanooga',
      country: 'US',
      region: 'US-TN',
      source_platform: 'epb-json',
      bbox: cfg.bbox ?? [34.8836, -85.5663, 35.4821, -84.9514],
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchJson<EpbIncidentsResponse>(EPB_ENERGY_INCIDENTS_URL, { timeoutMs: 15_000 });
    if (!data || !Array.isArray(data.incidents)) {
      throw new Error('EPB energy/incidents did not return an incidents array');
    }

    const bbox = this.meta.bbox;
    const dedup = new Map<string, NormalizedOutage>();

    for (const inc of data.incidents) {
      if (!inc || typeof inc !== 'object') continue;
      const lat = Number(inc.latitude);
      const lng = Number(inc.longitude);
      let location: GeoPoint | null = null;
      if (
        inc.latitude !== undefined && inc.latitude !== null &&
        inc.longitude !== undefined && inc.longitude !== null &&
        Number.isFinite(lat) && Number.isFinite(lng) &&
        Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
      ) {
        location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      }

      if (bbox && location) {
        const [minLat, minLng, maxLat, maxLng] = bbox;
        if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) {
          continue;
        }
      }

      const custNum = Number(inc.customer_quantity);
      const customers =
        inc.customer_quantity !== undefined && inc.customer_quantity !== null && Number.isFinite(custNum)
          ? Math.max(0, Math.round(custNum))
          : null;

      const rawId = cleanText(
        inc.id !== undefined && inc.id !== null
          ? String(inc.id)
          : inc.incident_id !== undefined && inc.incident_id !== null
            ? String(inc.incident_id)
            : null
      );
      const sourceOutageId =
        rawId ??
        stableHash([
          location ? location.lat.toFixed(5) : '',
          location ? location.lng.toFixed(5) : '',
          inc.incident_status ?? '',
          customers ?? '',
        ].join('|'));
      if (dedup.has(sourceOutageId)) continue;

      const { crew, label } = mapEpbStatus(cleanText(inc.incident_status));

      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Chattanooga',
        area: null,
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: null,
        crew_status: crew,
        crew_status_raw: label,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          incident_status_raw: inc.incident_status ?? null,
        },
      });
    }

    const outages = Array.from(dedup.values());
    const summaryCustOut = data.summary?.customers_affected;
    const summaryIncidents = data.summary?.outage_incidents;

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported:
        typeof summaryCustOut === 'number' && Number.isFinite(summaryCustOut) && summaryCustOut >= 0
          ? Math.round(summaryCustOut)
          : outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported:
        typeof summaryIncidents === 'number' && Number.isFinite(summaryIncidents) && summaryIncidents >= 0
          ? Math.round(summaryIncidents)
          : outages.length,
      outages,
    };
  }
}
