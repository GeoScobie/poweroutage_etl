/**
 * United Energy (Australia — Victoria) Live Outage Adapter
 *
 * Covers south-east Melbourne and the Mornington Peninsula (~710k customers).
 * The official outage map (https://www.unitedenergy.com.au/outage-map/) loads this
 * public CloudFront JSON published by United Energy:
 *   https://ds5ykmduea4ri.cloudfront.net/outages-v2.json
 *
 * Record shape (live-verified):
 *   { outage_id, outage_type: "Fault" | "Planned", cause, etr, customers_off,
 *     suburbs[], postcodes[], street_name, centre: [lng, lat],
 *     geometry: Polygon, last_updated_time }
 * Timestamps (etr, last_updated_time) are Melbourne local time without an offset.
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
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

interface UnitedEnergyOutage {
  outage_id?: number | string | null;
  outage_type?: string | null;
  cause?: string | null;
  etr?: string | null;
  customers_off?: number | string | null;
  suburbs?: string[] | null;
  postcodes?: string[] | null;
  street_name?: string | null;
  centre?: [number, number] | null;
  geometry?: { type?: string; coordinates?: unknown } | null;
  last_updated_time?: string | null;
  status?: string | null;
}

interface UnitedEnergyResponse {
  totalUnplannedCustomersOffSupply?: number;
  outages?: UnitedEnergyOutage[];
  lastUpdated?: string | null;
}

const UNITED_ENERGY_URL = 'https://ds5ykmduea4ri.cloudfront.net/outages-v2.json';

function melbourneIso(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(cleaned)) {
    const d = new Date(cleaned);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return localDateTimeToIsoUtc(cleaned.replace('T', ' '), 'Australia/Melbourne');
}

function titleCase(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  return cleaned
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function inVictoria(lat: number, lng: number): boolean {
  return lat >= -39.3 && lat <= -33.9 && lng >= 140.9 && lng <= 150.1;
}

export class UnitedEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'au-united-energy',
    utility_name: 'United Energy (Victoria)',
    country: 'AU',
    region: 'AU-VIC',
    source_platform: 'united-energy-cloudfront-json',
    bbox: [-38.6, 144.8, -37.7, 145.6],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const resp = await fetchJson<UnitedEnergyResponse>(
      `${UNITED_ENERGY_URL}?version=${Date.now()}`,
      { timeoutMs: 15_000 }
    );
    if (!resp || !Array.isArray(resp.outages)) {
      throw new Error('United Energy outages-v2.json returned no outages array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const rec of resp.outages) {
      const ref =
        rec.outage_id !== null && rec.outage_id !== undefined
          ? String(rec.outage_id)
          : stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const rawType = cleanText(rec.outage_type);
      const outageType: OutageType =
        rawType && /^planned/i.test(rawType) ? 'planned' : 'unplanned';

      const custRaw = rec.customers_off;
      const customers =
        typeof custRaw === 'number' && Number.isFinite(custRaw)
          ? Math.round(custRaw)
          : typeof custRaw === 'string' && /^\d+(\.\d+)?$/.test(custRaw.trim())
            ? Math.round(Number(custRaw.trim()))
            : null;

      let polygon: GeoPolygon | null = null;
      if (
        rec.geometry?.type === 'Polygon' &&
        Array.isArray(rec.geometry.coordinates) &&
        Array.isArray((rec.geometry.coordinates as unknown[])[0])
      ) {
        polygon = { type: 'Polygon', coordinates: rec.geometry.coordinates as number[][][] };
      }

      let location: GeoPoint | null = null;
      if (Array.isArray(rec.centre) && rec.centre.length >= 2) {
        const [lng, lat] = rec.centre;
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }
      }
      if (!location && polygon) location = polygonCentroid(polygon);
      if (location && !inVictoria(location.lat, location.lng)) {
        location = null;
        polygon = null;
      }

      const suburbs = Array.isArray(rec.suburbs)
        ? rec.suburbs.map((s) => titleCase(s)).filter((s): s is string => Boolean(s))
        : [];
      const street = titleCase(rec.street_name);
      const postcodes = Array.isArray(rec.postcodes) ? rec.postcodes.filter(Boolean).join(', ') : '';
      const area = [street, postcodes || null].filter(Boolean).join(' ') || null;
      const causeRaw = cleanText(rec.cause);
      const statusRaw = cleanText(rec.status);

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: suburbs.length ? suburbs.join(', ') : null,
        area,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: null,
        etr: melbourneIso(rec.etr),
        source_updated_at: melbourneIso(rec.last_updated_time),
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
    const updated = resp.lastUpdated ? new Date(resp.lastUpdated) : null;

    return {
      source_updated_at:
        updated && !Number.isNaN(updated.getTime()) ? updated.toISOString() : ingestedAt,
      customers_served: 710_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
