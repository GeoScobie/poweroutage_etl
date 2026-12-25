/**
 * SP Energy Networks (SPEN) Public Power Cuts Map Adapter
 *
 * Covers Central & Southern Scotland (SPD) and Merseyside, Cheshire, North Wales,
 * and North Shropshire (SPM) (~3.55M customers).
 * Endpoints (Salesforce LWR public map, incomplete intermediate TLS chain):
 *   - GET  https://powercuts.spenergynetworks.co.uk/lwr/apex/v68.0/SPEN_OutageController/getOutages
 *   - POST https://powercuts.spenergynetworks.co.uk/lwr/apex/v68.0/SPEN_PostcodeSearchController/getImpactData
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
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

interface SpenMapOutage {
  geojson?: string | null;
  incidentReference?: string | null;
  name?: string | null;
  plannedFlag?: boolean | null;
  status?: string | null;
}

interface SpenImpactItem {
  createdDate?: string | null;
  estimatedFix?: string | null;
  incidentReference?: string | null;
  isPlanned?: boolean | null;
  ivrMessage?: string | null;
  ivrMessageAssignedTime?: string | null;
  mainMessage?: string | null;
  outCodes?: string[] | null;
  postcodeList?: string | null;
  spenPostCodesPerIncident?: number | null;
  status?: string | null;
  ipTown?: string | null;
}

const SPEN_OUTAGES_URL =
  'https://powercuts.spenergynetworks.co.uk/lwr/apex/v68.0/SPEN_OutageController/getOutages';
const SPEN_IMPACT_URL =
  'https://powercuts.spenergynetworks.co.uk/lwr/apex/v68.0/SPEN_PostcodeSearchController/getImpactData';

const SPEN_HEADERS = {
  Accept: 'application/json',
  Referer: 'https://powercuts.spenergynetworks.co.uk/map',
};

const ACTIVE_STATUSES = [
  'Unplanned Power Cut',
  'Live Power Cut',
  'In Progress',
  'Planned-Active',
];

const SCOTLAND_OUTCODE_RE = /^(DD|DG|EH|FK|G|KA|KY|ML|PA|PH|TD)\d/i;
const WALES_OUTCODE_RE = /^(LL\d|CH[5-8]\b|SY1[5-9]\b|SY2\d\b)/i;

function isInactiveStatus(status: string | null): boolean {
  if (!status) return false;
  return /\b(restored|closed|cancelled|canceled|resolved)\b/i.test(status);
}

function parseSpenDateUk(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();

  // ISO with Z or offset (possibly space-separated like "2026-12-25 18:09:31Z")
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    return toIsoUtc(s.replace(' ', 'T'));
  }

  // "YYYY-MM-DD HH:mm:ss" in UK local time
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(s)) {
    return localDateTimeToIsoUtc(s, 'Europe/London');
  }

  // "DD/MM/YYYY, HH:mm" or "DD/MM/YYYY HH:mm" in UK local time
  const ukMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (ukMatch) {
    const [, dd, mm, yyyy, hh, mi, ss = '00'] = ukMatch;
    const isoLocal = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi}:${ss}`;
    return localDateTimeToIsoUtc(isoLocal, 'Europe/London');
  }

  return toIsoUtc(s);
}

function extractPointFromGeoJson(raw: string | null | undefined): { lat: number; lng: number } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      type?: string;
      features?: Array<{
        geometry?: { type?: string; coordinates?: unknown } | null;
      }>;
    };
    const features = Array.isArray(parsed?.features) ? parsed.features : [];
    for (const feat of features) {
      const geom = feat?.geometry;
      if (!geom) continue;
      if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        const [lng, lat] = geom.coordinates as [number, number];
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
          return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }
      }
      if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
        const ring = (geom.coordinates as number[][][])[0];
        if (Array.isArray(ring) && ring.length > 0) {
          let sumLng = 0;
          let sumLat = 0;
          let count = 0;
          for (const pt of ring) {
            if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
              sumLng += pt[0];
              sumLat += pt[1];
              count++;
            }
          }
          if (count > 0) {
            return {
              lat: Number((sumLat / count).toFixed(6)),
              lng: Number((sumLng / count).toFixed(6)),
            };
          }
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function resolveSpenRegion(
  ref: string,
  outCodes: string[] | null | undefined,
  location: { lat: number; lng: number } | null
): 'GB-SCT' | 'GB-WLS' | 'GB-ENG' {
  const firstCode = outCodes?.[0]?.trim() ?? '';
  if (firstCode) {
    if (SCOTLAND_OUTCODE_RE.test(firstCode)) return 'GB-SCT';
    if (WALES_OUTCODE_RE.test(firstCode)) return 'GB-WLS';
    return 'GB-ENG';
  }
  if (/-s$/i.test(ref)) return 'GB-SCT';
  if (location) {
    if (location.lat >= 54.9) return 'GB-SCT';
    if (location.lng < -3.05 && location.lat < 53.45) return 'GB-WLS';
  }
  return 'GB-ENG';
}

export class UkSpenAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-spen',
    utility_name: 'SP Energy Networks',
    country: 'GB',
    region: 'GB-SCT',
    source_platform: 'spen-powercuts',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const mapItems =
      (await fetchJson<SpenMapOutage[]>(SPEN_OUTAGES_URL, {
        headers: SPEN_HEADERS,
        timeoutMs: 18_000,
        insecureTls: true,
      })) ?? [];

    const activeMapItems = (Array.isArray(mapItems) ? mapItems : []).filter(
      (item) => !isInactiveStatus(cleanText(item.status))
    );

    // Fetch rich list details (postcodes, ETR, messages) and join on incidentReference
    const impactByRef = new Map<string, SpenImpactItem>();
    try {
      const impactBody = JSON.stringify({
        paramsJson: JSON.stringify({
          postcode: '',
          pageNumber: 1,
          pageSize: 100,
          statuses: ACTIVE_STATUSES,
        }),
      });
      const impactItems = await fetchJson<SpenImpactItem[]>(SPEN_IMPACT_URL, {
        method: 'POST',
        headers: {
          ...SPEN_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: impactBody,
        timeoutMs: 18_000,
        insecureTls: true,
      });
      if (Array.isArray(impactItems)) {
        for (const item of impactItems) {
          const ref = cleanText(item.incidentReference);
          if (ref && !isInactiveStatus(cleanText(item.status))) {
            impactByRef.set(ref, item);
          }
        }
      }
    } catch {
      // Degrade gracefully to map geometries if detail endpoint is unavailable
    }

    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const item of activeMapItems) {
      const ref =
        cleanText(item.incidentReference) ??
        cleanText(item.name) ??
        stableHash(JSON.stringify(item));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const detail = impactByRef.get(ref);
      const location = extractPointFromGeoJson(item.geojson);
      const statusRaw = cleanText(detail?.status) ?? cleanText(item.status);
      const isPlanned = Boolean(detail?.isPlanned ?? item.plannedFlag) || /planned/i.test(statusRaw ?? '');
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      const region = resolveSpenRegion(ref, detail?.outCodes, location);
      const startTime = parseSpenDateUk(detail?.createdDate);
      const etr = parseSpenDateUk(detail?.estimatedFix);
      const updatedAt = parseSpenDateUk(detail?.ivrMessageAssignedTime) ?? startTime ?? ingestedAt;

      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
      }

      const area =
        cleanText(detail?.postcodeList) ??
        (Array.isArray(detail?.outCodes) && detail.outCodes.length > 0
          ? detail.outCodes.join(', ')
          : null);
      const causeRaw = cleanText(detail?.mainMessage) ?? cleanText(detail?.ivrMessage);
      const crewRaw = statusRaw ?? (outageType === 'planned' ? 'Scheduled' : 'Investigating');

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region,
        municipality: cleanText(detail?.ipTown),
        area,
        outage_type: outageType,
        customers_affected: null,
        customers_affected_masked: true,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startTime,
        etr,
        source_updated_at: updatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());

    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: 3_550_000,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
