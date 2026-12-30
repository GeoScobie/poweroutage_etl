/**
 * Reusable Trimble DMS (Tekla Spatial / GeoServer-API) Outage Map Adapter
 *
 * Used directly by major Finnish municipal and regional DSOs (Elenia, Vantaan Energia,
 * Turku Energia, Järvi-Suomen Energia, PKS Sähkönsiirto, Kajave, Porvoon Sähköverkko,
 * Rovakaira, Herrfors, Seiverkot, Kokkolan Energiaverkot, Rauman Energia,
 * Nurmijärven Sähköverkko, Nivos Verkot), plus Keminmaan Energia, Kronoby Elverk,
 * Kymenlaakson Sähköverkko, Oulun Seudun Sähkö, Parikkalan Valo and Tornion Energia,
 * and the Norwegian DSO Lede (country: 'NO').
 *
 * Endpoints on each DSO's own host:
 *   - GET <baseUrl>/geoserver-api/GetApplicationData
 *       Returns active faults (t="f"), active planned outages (t="p"), and upcoming
 *       scheduled maintenance (t="u"). Only active outages (t="f" | "p") are emitted
 *       so future scheduled work never inflates current outage counts.
 *   - GET <baseUrl>/geoserver-api/GetObjectsByTiles?zoom=10&tiles=<compressed>
 *       Fetched ONLY when active outages > 0 to resolve exact WGS84 coordinates.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedCauseCategory,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause, stableHash, toIsoUtc } from '../utils/normalize.ts';

export interface TrimbleDmsConfig {
  utility_id: string;
  utility_name: string;
  baseUrl: string;
  homepageUrl?: string;
  /** [minLat, minLng, maxLat, maxLng] service area bounds for zoom-10 tile lookup */
  bounds: [number, number, number, number];
  fallbackCenter: GeoPoint;
  defaultMunicipality?: string;
  /** Scoped curl -k fallback for DSO hosts with incomplete intermediate TLS chains */
  insecureTls?: boolean;
  /** Defaults to Finland. Switches country/region metadata and the coordinate sanity box. */
  country?: 'FI' | 'NO' | 'EE' | 'SE';
  /** Defaults to FI-ALL (or NO-ALL for Norway). */
  region?: string;
}

interface TrimbleOutageRecord {
  id?: number | string;
  t?: string; // 'f' = active fault, 'p' = active planned, 'u' = upcoming planned
  cc?: number | null;
  starttime?: number | null;
  estendtime?: number | null;
  plannedstart?: number | null;
  plannedend?: number | null;
  reason?: string | null;
  estimatedescr?: string | null;
  estimatecode?: number | null;
}

interface TrimbleAreaRecord {
  id?: number;
  cid?: number;
  label?: string;
  fc?: number;
  fcc?: number;
  pc?: number;
  pcc?: number;
  uc?: number;
  ucc?: number;
}

interface TrimbleScopeData {
  areas?: TrimbleAreaRecord[];
  outages?: TrimbleOutageRecord[];
}

interface TrimbleAppData {
  scopes?: {
    p?: TrimbleScopeData;
    c?: TrimbleScopeData;
    [key: string]: TrimbleScopeData | undefined;
  };
}

interface TrimbleTilePoint {
  x?: number;
  y?: number;
  context?: string;
}

interface TrimbleTileResponse {
  points?: TrimbleTilePoint[];
}

interface TrimblePointContext {
  t?: string; // 'pr' = outage root pin, 'po' = affected transformer/point, 'pa' = area pin
  rid?: number;
  oid?: number;
  us?: Array<{ cc?: number; oid?: number }>;
}

const COORD_BOXES: Record<'FI' | 'NO' | 'EE' | 'SE', [number, number, number, number]> = {
  // [minLat, minLng, maxLat, maxLng]
  FI: [59.5, 19.0, 70.2, 31.6],
  NO: [57.8, 4.0, 71.3, 31.2],
  EE: [57.4, 21.5, 59.9, 28.3],
  SE: [55.2, 10.8, 69.2, 24.3],
};

function isValidCoord(country: 'FI' | 'NO' | 'EE' | 'SE', lat: number, lng: number): boolean {
  const [minLat, minLng, maxLat, maxLng] = COORD_BOXES[country];
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= minLat &&
    lat <= maxLat &&
    lng >= minLng &&
    lng <= maxLng
  );
}

function long2tile(lon: number, zoom: number): number {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, zoom));
}

function lat2tile(lat: number, zoom: number): number {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, zoom)
  );
}

function compressTileIds(ids: number[]): string {
  const sorted = Array.from(new Set(ids)).sort((a, b) => a - b);
  if (sorted.length < 3) return sorted.join(',');
  const out: string[] = [];
  let r = 0;
  for (let i = 1; i <= sorted.length; i++) {
    while (i < sorted.length && sorted[i] - sorted[i - 1] === 1) i++;
    if (i - r >= 3) {
      out.push(`${sorted[r]}-${sorted[i - 1]}`);
    } else {
      out.push(String(sorted[r]));
      if (i - r === 2) out.push(String(sorted[i - 1]));
    }
    r = i;
  }
  return out.join(',');
}

function computeCompressedTiles(
  bounds: [number, number, number, number],
  zoom = 10
): string {
  const [minLat, minLng, maxLat, maxLng] = bounds;
  const xMin = long2tile(minLng, zoom);
  const xMax = long2tile(maxLng, zoom);
  const yMin = lat2tile(maxLat, zoom);
  const yMax = lat2tile(minLat, zoom);
  const stride = Math.pow(2, zoom);
  const ids: number[] = [];
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      ids.push(stride * y + x);
    }
  }
  return compressTileIds(ids);
}

function mapFinnishCause(
  reason: string | null,
  outageType: OutageType
): NormalizedCauseCategory {
  if (outageType === 'planned') return 'planned_maintenance';
  if (!reason) return 'unknown';
  const lower = reason.toLowerCase();
  if (/suunniteltu|huoltokatko|työkeskeytys|planerat/.test(lower)) {
    return 'planned_maintenance';
  }
  if (/ei määritelty|tuntematon|selvitetään|okänd/.test(lower)) {
    return 'under_investigation';
  }
  if (/myrsky|tuuli|ukkonen|salama|lumi|jää|sää|storm|vind|snö|uvær|torden|lyn|vær/.test(lower)) {
    return 'weather';
  }
  if (/puu|oksa|träd|\btre\b|trær/.test(lower)) return 'vegetation';
  if (/eläin|lintu|djur|fågel|dyr|fugl/.test(lower)) return 'wildlife';
  if (/kaapeli|laite|muuntaja|vika|kabel|fel|feil/.test(lower)) return 'equipment';
  return normalizeCause(reason);
}

function epochMsToIso(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  return toIsoUtc(ms);
}

export class TrimbleDmsOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly config: TrimbleDmsConfig;

  constructor(config: TrimbleDmsConfig) {
    this.config = {
      ...config,
      baseUrl: config.baseUrl.replace(/\/+$/, ''),
    };
    const country = config.country ?? 'FI';
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country,
      region: config.region ?? (country === 'NO' ? 'NO-ALL' : country === 'EE' ? 'EE-ALL' : country === 'SE' ? 'SE-ALL' : 'FI-ALL'),
      // Kept as 'trimble-dms-fi' for every country so existing consumers keyed on it are unaffected.
      source_platform: 'trimble-dms-fi',
      bbox: config.bounds,
    };
  }

  private async fetchTileLocations(): Promise<Map<string, GeoPoint>> {
    const locations = new Map<string, GeoPoint>();
    const tilesParam = computeCompressedTiles(this.config.bounds, 10);
    if (!tilesParam) return locations;

    const tileUrl = `${this.config.baseUrl}/geoserver-api/GetObjectsByTiles?zoom=10&tiles=${tilesParam}`;
    try {
      const tileData = await fetchJson<TrimbleTileResponse>(tileUrl, {
        timeoutMs: 20_000,
        retries: 1,
        insecureTls: this.config.insecureTls,
        headers: {
          Accept: 'application/json',
          Referer: `${this.config.baseUrl}/`,
        },
      });

      const points = Array.isArray(tileData?.points) ? tileData.points : [];
      const rootPins = new Map<string, GeoPoint>();
      const accum = new Map<string, { sumLat: number; sumLng: number; count: number }>();

      for (const pt of points) {
        const lng = Number(pt.x);
        const lat = Number(pt.y);
        if (!isValidCoord(this.config.country ?? 'FI', lat, lng) || !pt.context) continue;

        let ctx: TrimblePointContext;
        try {
          ctx = JSON.parse(pt.context) as TrimblePointContext;
        } catch {
          continue;
        }

        if (ctx.t === 'pr' && ctx.rid != null) {
          rootPins.set(String(ctx.rid), {
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6)),
          });
          continue;
        }

        const oids = new Set<string>();
        if (ctx.oid) oids.add(String(ctx.oid));
        if (Array.isArray(ctx.us)) {
          for (const u of ctx.us) {
            if (u?.oid) oids.add(String(u.oid));
          }
        }
        for (const oid of oids) {
          const cur = accum.get(oid) ?? { sumLat: 0, sumLng: 0, count: 0 };
          cur.sumLat += lat;
          cur.sumLng += lng;
          cur.count += 1;
          accum.set(oid, cur);
        }
      }

      for (const [oid, acc] of accum.entries()) {
        if (acc.count > 0) {
          locations.set(oid, {
            lat: Number((acc.sumLat / acc.count).toFixed(6)),
            lng: Number((acc.sumLng / acc.count).toFixed(6)),
          });
        }
      }
      // Prefer explicit outage root pins ('pr') when present
      for (const [oid, pin] of rootPins.entries()) {
        locations.set(oid, pin);
      }
    } catch {
      // Non-fatal: fall back to service territory center if tiles fail
    }

    return locations;
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const appUrl = `${this.config.baseUrl}/geoserver-api/GetApplicationData`;
    const raw = await fetchJson<TrimbleAppData | string>(appUrl, {
      timeoutMs: 20_000,
      retries: 2,
      insecureTls: this.config.insecureTls,
      headers: {
        Accept: 'application/json',
        Referer: `${this.config.baseUrl}/`,
      },
    });

    const parsed: TrimbleAppData =
      typeof raw === 'string' ? (JSON.parse(raw) as TrimbleAppData) : (raw ?? {});
    const scope = parsed?.scopes?.p ?? parsed?.scopes?.c ?? Object.values(parsed?.scopes ?? {})[0];
    const rawOutages = Array.isArray(scope?.outages) ? scope.outages : [];
    const rawAreas = Array.isArray(scope?.areas) ? scope.areas : [];

    // Only emit currently active outages: 'f' (fault) and 'p' (active planned).
    // Strictly skip 'u' (upcoming future scheduled maintenance).
    const activeRecords = rawOutages.filter(
      (o) => o && (o.t === 'f' || o.t === 'p')
    );

    // Collect active area labels as a clean municipality hint when a single area is active
    const activeAreaNames = Array.from(
      new Set(
        rawAreas
          .filter((a) => ((a.fc ?? 0) > 0 || (a.pc ?? 0) > 0) && cleanText(a.label))
          .map((a) => cleanText(a.label)!)
      )
    );
    const singleActiveArea =
      activeAreaNames.length === 1
        ? activeAreaNames[0]
        : (this.config.defaultMunicipality ?? null);

    const tileLocations =
      activeRecords.length > 0 ? await this.fetchTileLocations() : new Map<string, GeoPoint>();

    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const item of activeRecords) {
      const outageType: OutageType = item.t === 'p' ? 'planned' : 'unplanned';
      const customers =
        typeof item.cc === 'number' && Number.isFinite(item.cc) && item.cc >= 0
          ? Math.round(item.cc)
          : null;
      if (customers !== null) totalCustomers += customers;

      const sourceId =
        item.id != null
          ? String(item.id)
          : stableHash([this.meta.utility_id, item.t ?? '', String(item.starttime ?? ''), String(customers ?? '')].join('|'));

      const startTime =
        epochMsToIso(item.starttime) ?? epochMsToIso(item.plannedstart);
      const etr =
        epochMsToIso(item.estendtime) ?? epochMsToIso(item.plannedend);
      const reason = cleanText(item.reason);
      const location = tileLocations.get(sourceId) ?? this.config.fallbackCenter;

      outages.push({
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: singleActiveArea,
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: mapFinnishCause(reason, outageType),
        cause_raw: reason,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: startTime,
        etr,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          trimble_type: item.t,
          estimate_descr: cleanText(item.estimatedescr),
        },
      });
    }

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
    };
  }
}
