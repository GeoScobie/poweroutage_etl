/**
 * Town of Eatonville (Pierce County, Washington) Municipal Electric Adapter
 *
 * The town's official outage map (https://eatonville-wa.gov/outage-map/) embeds the
 * OutiFi incident tracker:
 *   GET https://6z5q4vmesh.execute-api.us-west-2.amazonaws.com/1/incidents/eatonvillewa
 *
 * The endpoint returns HTTP 403 unless the request carries the tracker Origin/Referer
 * (https://eatonvillewa.tracker.outifi.com) and a browser User-Agent.
 *
 * Response:
 *   { status_code, return_object: { body: [ { map_settings, custom_settings },
 *                                           { incidents: [ ... ] } ] } }
 *
 * Each incident item:
 *   { incident: { sk_id, title, status, cause, start_time, etr, affected_count,
 *                 incident_department, incident_category, notes },
 *     map: { type: "polygon", coords: [{ lat, lng }] }
 *          | { type: "circle", center: { lat, lng }, radius } }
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
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const EATONVILLE_URL =
  'https://6z5q4vmesh.execute-api.us-west-2.amazonaws.com/1/incidents/eatonvillewa';
const EATONVILLE_TRACKER_ORIGIN = 'https://eatonvillewa.tracker.outifi.com';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

interface OutiFiIncident {
  sk_id?: string | null;
  title?: string | null;
  status?: string | null;
  cause?: string | null;
  start_time?: string | number | null;
  etr?: string | number | null;
  affected_count?: number | string | null;
  incident_department?: string | null;
  incident_category?: string | null;
  notes?: string | null;
}

interface OutiFiMap {
  type?: string | null;
  coords?: Array<{ lat?: number | string | null; lng?: number | string | null }> | null;
  center?: { lat?: number | string | null; lng?: number | string | null } | null;
  radius?: number | null;
}

interface OutiFiIncidentItem {
  incident?: OutiFiIncident | null;
  map?: OutiFiMap | null;
  member?: { client_id?: string | null } | null;
}

interface OutiFiResponse {
  status_code?: number;
  return_object?: {
    body?: Array<{ incidents?: OutiFiIncidentItem[] }>;
  };
}

function toLatLng(p: { lat?: number | string | null; lng?: number | string | null } | null | undefined): [number, number] | null {
  if (!p) return null;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lng, lat];
}

function geometryOf(map: OutiFiMap | null | undefined): { location: GeoPoint | null; polygon: GeoPolygon | null } {
  if (!map) return { location: null, polygon: null };
  if (map.type === 'polygon' && Array.isArray(map.coords)) {
    const ring = map.coords.map(toLatLng).filter((p): p is [number, number] => p !== null);
    if (ring.length >= 3) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      const polygon: GeoPolygon = { type: 'Polygon', coordinates: [ring] };
      return { location: polygonCentroid(polygon), polygon };
    }
  }
  const c = toLatLng(map.center);
  if (c) return { location: { lat: c[1], lng: c[0] }, polygon: null };
  return { location: null, polygon: null };
}

async function fetchOutiFi(url: string): Promise<OutiFiResponse> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json, text/plain, */*',
          Origin: EATONVILLE_TRACKER_ORIGIN,
          Referer: EATONVILLE_TRACKER_ORIGIN + '/',
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText + ' for ' + url);
      return (await res.json()) as OutiFiResponse;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  }
  throw lastErr ?? new Error('Failed to fetch ' + url);
}

export class EatonvilleOutiFiAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-wa-eatonville',
    utility_name: 'Town of Eatonville',
    country: 'US',
    region: 'US-WA',
    source_platform: 'outifi-json',
    bbox: [46.8, -122.35, 46.92, -122.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const resp = await fetchOutiFi(EATONVILLE_URL);

    const body = resp?.return_object?.body;
    if (!Array.isArray(body)) {
      throw new Error('Eatonville OutiFi response missing return_object.body');
    }
    const items = body.flatMap((b) => (Array.isArray(b?.incidents) ? b.incidents : []));

    const dedup = new Map<string, NormalizedOutage>();

    for (const item of items) {
      const inc = item.incident;
      if (!inc) continue;

      const dept = cleanText(inc.incident_department);
      const category = cleanText(inc.incident_category);
      // The tracker also carries non-electric town issues; keep electric/power incidents only.
      const kind = [dept, category, cleanText(inc.title)].filter(Boolean).join(' ');
      if (kind && !/electric|power|outage/i.test(kind) && /water|sewer|pothole|road|street/i.test(kind)) {
        continue;
      }

      const statusRaw = cleanText(inc.status);
      if (statusRaw && /^(resolved|restored|closed|complete[d]?)$/i.test(statusRaw)) continue;

      const { location, polygon } = geometryOf(item.map);
      const sourceOutageId =
        cleanText(inc.sk_id) ?? stableHash(JSON.stringify([inc.title, inc.start_time, location]));
      if (dedup.has(sourceOutageId)) continue;

      const rawCount = inc.affected_count;
      const customers =
        typeof rawCount === 'number' && Number.isFinite(rawCount)
          ? Math.round(rawCount)
          : typeof rawCount === 'string' && /^\d+$/.test(rawCount.trim())
            ? Number(rawCount.trim())
            : null;

      const causeRaw = cleanText(inc.cause);
      const outageType: OutageType =
        /planned|scheduled|maintenance/i.test([kind, causeRaw ?? ''].join(' ')) ? 'planned' : 'unplanned';

      dedup.set(sourceOutageId, {
        id: this.meta.utility_id + ':' + sourceOutageId,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Eatonville',
        area: cleanText(inc.title),
        outage_type: outageType,
        customers_affected: customers !== null && customers > 0 ? customers : null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: toIsoUtc(inc.start_time),
        etr: toIsoUtc(inc.etr),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
        metadata: {
          incident_department: dept,
          incident_category: category,
        },
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
