/**
 * Aurora Energy (Dunedin, Central Otago and Queenstown, New Zealand).
 *
 * Official Umbraco GeoJSON API (no authentication):
 *   https://www.auroraenergy.co.nz/Umbraco/Api/Outage/currentCenterPoints
 *   https://www.auroraenergy.co.nz/Umbraco/Api/Outage/currentPolygons
 *   https://www.auroraenergy.co.nz/Umbraco/Api/Outage/plannedCenterPoints
 *   https://www.auroraenergy.co.nz/Umbraco/Api/Outage/plannedPolygons
 *
 * Features are joined by eventNumber. Current records win over planned ones.
 * Direct requests only; no proxy fallback.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { cleanText, normalizeCause, normalizeCrewStatus, stableHash } from '../utils/normalize.ts';
import { extractNzGeometry, parseNzCustomerCount, parseNzDateTime } from '../utils/nz.ts';

const BASE = 'https://www.auroraenergy.co.nz/Umbraco/Api/Outage/';
export const AURORA_ENDPOINTS = {
  currentPoints: BASE + 'currentCenterPoints',
  currentPolygons: BASE + 'currentPolygons',
  plannedPoints: BASE + 'plannedCenterPoints',
  plannedPolygons: BASE + 'plannedPolygons',
} as const;

type Props = Record<string, unknown>;
interface Feature {
  id?: string | number | null;
  geometry?: unknown;
  properties?: Props | null;
}

export interface AuroraFeeds {
  currentPoints: unknown;
  currentPolygons: unknown;
  plannedPoints: unknown;
  plannedPolygons: unknown;
}

function isTrue(v: unknown): boolean {
  return v === true || v === 1 || (typeof v === 'string' && /^(true|1|yes)$/i.test(v.trim()));
}

function textOf(v: unknown): string | null {
  if (Array.isArray(v)) {
    const parts = v.map(textOf).filter((x): x is string => !!x);
    return parts.length ? [...new Set(parts)].join(', ') : null;
  }
  if (typeof v === 'number') return String(v);
  return cleanText(v);
}

function timeOf(v: unknown): string | null {
  if (typeof v === 'string') {
    const m = v.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/);
    if (m) return new Date(Number(m[1])).toISOString();
    // .NET can emit seven fractional digits.
    return parseNzDateTime(v.replace(/(\.\d{3})\d+/, '$1'));
  }
  return parseNzDateTime(v);
}

function features(raw: unknown, label: string): Feature[] {
  if (Array.isArray(raw)) return raw as Feature[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { features?: unknown }).features)) {
    return (raw as { features: Feature[] }).features;
  }
  throw new Error('Aurora Energy ' + label + ' returned no GeoJSON FeatureCollection');
}

interface Entry {
  id: string;
  props: Props;
  plannedFeed: boolean;
  location: GeoPoint | null;
  polygon: GeoPolygon | null;
}

function vertices(p: GeoPolygon | null): number {
  return p ? p.coordinates.reduce((s, r) => s + r.length, 0) : 0;
}

export function normalizeAurora(feeds: AuroraFeeds, ingestedAt: string): NormalizedOutage[] {
  const now = Date.parse(ingestedAt);
  const layers: Array<{ raw: unknown; label: string; planned: boolean; optional?: boolean }> = [
    { raw: feeds.currentPoints, label: 'currentCenterPoints', planned: false },
    { raw: feeds.currentPolygons, label: 'currentPolygons', planned: false, optional: true },
    { raw: feeds.plannedPoints, label: 'plannedCenterPoints', planned: true },
    { raw: feeds.plannedPolygons, label: 'plannedPolygons', planned: true, optional: true },
  ];
  const entries = new Map<string, Entry>();
  const restored = new Set<string>();

  for (const layer of layers) {
    if (layer.optional && layer.raw === null) continue;
    for (const f of features(layer.raw, layer.label)) {
      if (!f || typeof f !== 'object') continue;
      const p = f.properties ?? {};
      const id = textOf(p.eventNumber) ?? textOf(f.id) ?? stableHash(JSON.stringify([p.town, p.streetsAffected, p.startDateTime, p.eventCause]));
      const status = textOf(p.eventStatus);
      if (isTrue(p.isRestored) || (status && /^(cancelled|canceled|restored|completed)$/i.test(status))) {
        restored.add(id);
        continue;
      }
      const g = extractNzGeometry(f.geometry);
      const existing = entries.get(id);
      if (!existing) {
        entries.set(id, { id, props: { ...p }, plannedFeed: layer.planned, location: g.polygon ? null : g.location, polygon: g.polygon });
        continue;
      }
      // Never replace a current record with a planned copy.
      if (layer.planned && !existing.plannedFeed) continue;
      for (const [k, v] of Object.entries(p)) {
        if (existing.props[k] === undefined || existing.props[k] === null || existing.props[k] === '') {
          existing.props[k] = v;
        }
      }
      if (!existing.location && !g.polygon && g.location) existing.location = g.location;
      if (g.polygon && vertices(g.polygon) > vertices(existing.polygon)) existing.polygon = g.polygon;
    }
  }

  const out: NormalizedOutage[] = [];
  for (const e of entries.values()) {
    if (restored.has(e.id)) continue;
    const p = e.props;
    const start = timeOf(p.startDateTime);
    const end = timeOf(p.endDateTime);
    const declaredPlanned = isTrue(p.isPlanned);
    let planned: boolean;
    if (e.plannedFeed) {
      planned = true;
      if (end && Date.parse(end) <= now) continue;
    } else {
      // Current layer is live. Keep an ongoing planned disconnection classified as planned.
      planned = declaredPlanned;
    }

    const groups = Array.isArray(p.groupOutages) ? (p.groupOutages as unknown[]) : [];
    let groupTotal: number | null = null;
    let groupMasked = false;
    for (const gr of groups) {
      if (!gr || typeof gr !== 'object') continue;
      const g = gr as Props;
      if (isTrue(g.isRestored) || isTrue(g.IsRestored)) continue;
      const c = parseNzCustomerCount(g.AffectedCustomers ?? g.affectedCustomers ?? g.currentAffectedCustomers ?? null);
      if (c.count !== null) {
        groupTotal = (groupTotal ?? 0) + c.count;
        groupMasked = groupMasked || c.masked;
      }
    }
    const candidates = planned
      ? [p.plannedAffectedCustomers, p.currentAffectedCustomers, p.totalFaultAffectedCustomers]
      : [p.currentAffectedCustomers, p.totalFaultAffectedCustomers, p.plannedAffectedCustomers];
    let count = { count: null as number | null, masked: false };
    for (const c of candidates) {
      const parsed = parseNzCustomerCount(c);
      if (parsed.count !== null) {
        count = parsed;
        if (parsed.count > 0) break;
      }
    }
    if ((count.count === null || count.count === 0) && groupTotal !== null && groupTotal > 0) {
      count = { count: groupTotal, masked: groupMasked };
    }

    const town = textOf(p.town);
    const suburbs = textOf(p.suburbsAffected);
    const streets = textOf(p.streetsAffected);
    const cause = textOf(p.eventCause);
    const status = textOf(p.eventStatus);
    const location = e.location ?? (e.polygon ? extractNzGeometry(e.polygon).location : null);
    const area = [suburbs, streets].filter(Boolean).join(' — ') || town;

    // A current outage is live even if its listed planned start is slightly later.
    const effectivePlanned = planned && (e.plannedFeed || start === null || Date.parse(start) <= now);

    out.push({
      id: 'nz-aurora-energy:' + e.id,
      source_outage_id: e.id,
      utility_id: 'nz-aurora-energy',
      utility_name: 'Aurora Energy',
      source_platform: 'aurora-umbraco-geojson',
      country: 'NZ',
      region: 'NZ-ALL',
      municipality: town ?? suburbs,
      area: area ? area.slice(0, 240) : null,
      outage_type: effectivePlanned ? 'planned' : 'unplanned',
      customers_affected: count.count,
      customers_affected_masked: count.masked,
      cause_category: effectivePlanned ? 'planned_maintenance' : normalizeCause(cause, 'unplanned'),
      cause_raw: cause,
      crew_status: normalizeCrewStatus(status),
      crew_status_raw: status,
      start_time: start,
      etr: end,
      source_updated_at: ingestedAt,
      ingested_at: ingestedAt,
      location,
      polygon: e.polygon,
      metadata: {
        suburbs,
        streets,
        source_layer: e.plannedFeed ? 'planned' : 'current',
        group_outages: groups.length,
        planned_start: effectivePlanned ? start : null,
        planned_end: e.plannedFeed ? end : null,
        location_precision: e.polygon ? 'source_polygon' : location ? 'source_point' : null,
      },
    });
  }
  return out;
}

async function load(url: string): Promise<unknown> {
  const text = await fetchText(url, {
    timeoutMs: 12_000,
    retries: 0,
    headers: { Accept: 'application/geo+json, application/json, */*' },
  });
  if (text === null) throw new Error('Aurora Energy returned no data for ' + url);
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Aurora Energy returned invalid JSON for ' + url);
  }
}

export class NzAuroraAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-aurora-energy',
    utility_name: 'Aurora Energy',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'aurora-umbraco-geojson',
    bbox: [-46.2, 168.3, -44.3, 171.3],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    // Fail fast on the first request so a blocked host is not hit four times.
    const currentPoints = await load(AURORA_ENDPOINTS.currentPoints);
    const optional = (url: string, label: string) =>
      load(url).catch((err: unknown) => {
        console.warn('[nz-aurora-energy] ' + label + ' unavailable; using points:', err instanceof Error ? err.message : String(err));
        return null;
      });
    const [currentPolygons, plannedPoints, plannedPolygons] = await Promise.all([
      optional(AURORA_ENDPOINTS.currentPolygons, 'current polygons'),
      load(AURORA_ENDPOINTS.plannedPoints),
      optional(AURORA_ENDPOINTS.plannedPolygons, 'planned polygons'),
    ]);
    const outages = normalizeAurora({ currentPoints, currentPolygons, plannedPoints, plannedPolygons }, ingestedAt);
    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
