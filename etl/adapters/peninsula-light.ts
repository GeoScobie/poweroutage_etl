/**
 * Peninsula Light Company (Gig Harbor / Key Peninsula / Fox Island, Washington) Adapter
 *
 * Official public "Web Outage Viewer" static JSON (no auth), refreshed about every minute:
 *   GET https://outages.penlightop.org/data/outages.json         -> active outage records
 *   GET https://outages.penlightop.org/data/plannedOutages.json  -> planned outage records
 *   GET https://outages.penlightop.org/data/outageSummary.json   -> totals
 *
 * outages.json is an array of records:
 *   { outageRecID, outagePoint: { lat, lng }, customersOutNow, customersAffected,
 *     customersRestored, isPlanned, verified, crewAssigned, cause, outageName,
 *     outageStartTime, outageEndTime, outageModifiedTime, estimatedTimeOfRestoral }
 *
 * outageSummary.json:
 *   { customersAffected, customersRestored, customersOutNow, customersServed, updateTime }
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
  normalizeCause,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const PENLIGHT_BASE = 'https://outages.penlightop.org/data';

interface PenLightPoint {
  lat?: number | string | null;
  lng?: number | string | null;
}

interface PenLightOutage {
  outageRecID?: string | number | null;
  outageRecId?: string | number | null;
  assessmentID?: string | number | null;
  outagePoint?: PenLightPoint | null;
  assessmentPoint?: PenLightPoint | null;
  customersOutNow?: number | null;
  customersAffected?: number | null;
  isPlanned?: boolean | null;
  verified?: boolean | null;
  crewAssigned?: boolean | null;
  cause?: string | null;
  outageName?: string | null;
  outageStartTime?: string | null;
  outageModifiedTime?: string | null;
  estimatedTimeOfRestoral?: string | null;
}

interface PenLightSummary {
  customersOutNow?: number | null;
  customersServed?: number | null;
  updateTime?: string | null;
}

function pointOf(o: PenLightOutage): GeoPoint | null {
  const pt = o.outagePoint ?? o.assessmentPoint;
  if (!pt) return null;
  const lat = Number(pt.lat);
  const lng = Number(pt.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

export class PeninsulaLightAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-wa-penlight',
    utility_name: 'Peninsula Light Company',
    country: 'US',
    region: 'US-WA',
    source_platform: 'penlight-json',
    bbox: [47.1, -122.9, 47.5, -122.4],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const bust = '?_=' + Date.now();

    const [outagesRaw, plannedRaw, summary] = await Promise.all([
      fetchJson<PenLightOutage[]>(PENLIGHT_BASE + '/outages.json' + bust, { timeoutMs: 15_000 }),
      fetchJson<PenLightOutage[]>(PENLIGHT_BASE + '/plannedOutages.json' + bust, {
        timeoutMs: 15_000,
        allow404: true,
      }).catch(() => null),
      fetchJson<PenLightSummary>(PENLIGHT_BASE + '/outageSummary.json' + bust, {
        timeoutMs: 15_000,
        allow404: true,
      }).catch(() => null),
    ]);

    if (!Array.isArray(outagesRaw)) {
      throw new Error('Peninsula Light outages.json was not an array');
    }

    const sourceUpdatedAt = toIsoUtc(summary?.updateTime) ?? ingestedAt;
    const dedup = new Map<string, NormalizedOutage>();

    const ingest = (records: PenLightOutage[], plannedDefault: boolean) => {
      for (const o of records) {
        const customers =
          typeof o.customersOutNow === 'number' && Number.isFinite(o.customersOutNow)
            ? Math.round(o.customersOutNow)
            : typeof o.customersAffected === 'number'
              ? Math.round(o.customersAffected)
              : null;
        // Restored records can linger in the viewer feed with nobody out.
        if (customers !== null && customers <= 0) continue;

        const location = pointOf(o);
        const rawId = o.outageRecID ?? o.outageRecId ?? o.assessmentID;
        const sourceOutageId =
          rawId !== null && rawId !== undefined && String(rawId).trim()
            ? (plannedDefault ? 'planned-' : '') + String(rawId).trim()
            : stableHash(JSON.stringify([location, o.outageStartTime, customers]));
        if (dedup.has(sourceOutageId)) continue;

        const isPlanned = typeof o.isPlanned === 'boolean' ? o.isPlanned : plannedDefault;
        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
        const causeRaw = cleanText(o.cause);
        const crewRaw = o.crewAssigned === true ? 'Crew assigned' : null;

        dedup.set(sourceOutageId, {
          id: this.meta.utility_id + ':' + sourceOutageId,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality: null,
          area: cleanText(o.outageName),
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: false,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: crewRaw ? 'assigned' : 'unknown',
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(o.outageStartTime),
          etr: toIsoUtc(o.estimatedTimeOfRestoral),
          source_updated_at: toIsoUtc(o.outageModifiedTime) ?? sourceUpdatedAt,
          ingested_at: ingestedAt,
          location,
          polygon: null,
          metadata: { verified: o.verified ?? null },
        });
      }
    };

    ingest(outagesRaw, false);
    if (Array.isArray(plannedRaw)) ingest(plannedRaw, true);

    const outages = Array.from(dedup.values());
    const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    const reportedCust =
      typeof summary?.customersOutNow === 'number' ? summary.customersOutNow : extractedCust;
    const served =
      typeof summary?.customersServed === 'number' && summary.customersServed > 0
        ? Math.round(summary.customersServed)
        : null;

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: served,
      customers_affected_reported: reportedCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
