/**
 * Snohomish County PUD (Washington) Outage Adapter
 *
 * The official Snohomish PUD outage map (https://outagemap.snopud.com/) renders
 * incidents from a public PMTiles archive of Mapbox Vector Tiles:
 *   GET https://outagestprodpub.blob.core.windows.net/pmtiles/incidents.pmtiles
 *
 * Archive metadata "OverallData" carries authoritative totals:
 *   { IncidentCount, IncidentIDs, TotalCustomersImpacted, LastUpdated, IsStormMode }
 *
 * Layers: "incidents" and "incidents-convexhull" carry one polygon feature per
 * incident (duplicated across tiles and both layers); "incidents-clustered"
 * holds zoom-level clusters and is ignored. Incidents are deduplicated by
 * IncidentId.
 *
 * Feature properties: IncidentId, IncidentName, CustomersImpacted, Cause, Status,
 * Start, Updated, ETR (ISO or free text), IsPlanned,
 * IncidentBounds = "[minLng,minLat,maxLng,maxLat]" (WGS84).
 *
 * Location: centre of IncidentBounds, falling back to the centroid of the
 * incident polygon decoded from tile coordinates.
 */

import { gunzipSync } from 'node:zlib';
import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { PMTiles, type Source, type RangeResponse } from 'pmtiles';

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
  toIsoUtc,
} from '../utils/normalize.ts';

const SNOPUD_PMTILES_URL =
  'https://outagestprodpub.blob.core.windows.net/pmtiles/incidents.pmtiles';

const INCIDENT_LAYERS = ['incidents', 'incidents-convexhull'];

class BufferSource implements Source {
  constructor(
    private readonly buf: Buffer,
    private readonly key: string
  ) {}
  getKey(): string {
    return this.key;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const slice = this.buf.subarray(offset, offset + length);
    return {
      data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer,
    };
  }
}

interface SnoPudOverallData {
  IncidentCount?: number | null;
  TotalCustomersImpacted?: number | null;
  LastUpdated?: string | null;
  IsStormMode?: boolean | null;
}

interface IncidentProps {
  IncidentId?: string;
  IncidentName?: string;
  CustomersImpacted?: number;
  Cause?: string;
  Status?: string;
  Start?: string;
  Updated?: string;
  ETR?: string;
  IsPlanned?: boolean;
  IncidentBounds?: string;
}

interface IncidentRecord {
  props: IncidentProps;
  polygon: GeoPolygon | null;
  zoom: number;
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToTileY(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

function tilePointToLngLat(
  z: number,
  x: number,
  y: number,
  px: number,
  py: number,
  extent: number
): [number, number] {
  const n = 2 ** z;
  const lng = ((x + px / extent) / n) * 360 - 180;
  const t = Math.PI * (1 - (2 * (y + py / extent)) / n);
  const lat = (Math.atan(Math.sinh(t)) * 180) / Math.PI;
  return [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
}

function isWgs84(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  );
}

function boundsCenter(raw: unknown): GeoPoint | null {
  if (typeof raw !== 'string') return null;
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr) || arr.length < 4) return null;
    const [minLng, minLat, maxLng, maxLat] = arr.map(Number);
    if (![minLng, minLat, maxLng, maxLat].every((v) => Number.isFinite(v))) return null;
    const lat = (minLat + maxLat) / 2;
    const lng = (minLng + maxLng) / 2;
    return isWgs84(lat, lng) ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) } : null;
  } catch {
    return null;
  }
}

function maybeGunzip(data: ArrayBuffer): Buffer {
  const buf = Buffer.from(data);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return gunzipSync(buf);
  return buf;
}

async function downloadArchive(url: string, timeoutMs = 20_000): Promise<Buffer> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; GlobalPowerOutageETL/1.0)',
          Accept: '*/*',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText + ' for ' + url);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 7).toString('latin1') !== 'PMTiles') {
        throw new Error('Response from ' + url + ' is not a PMTiles archive');
      }
      return buf;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  }
  throw lastErr ?? new Error('Failed to download ' + url);
}

export class SnohomishPudAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-wa-snopud',
    utility_name: 'Snohomish County PUD',
    country: 'US',
    region: 'US-WA',
    source_platform: 'snopud-pmtiles',
    bbox: [47.6, -122.6, 48.6, -120.8],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const buf = await downloadArchive(SNOPUD_PMTILES_URL);
    const pm = new PMTiles(new BufferSource(buf, SNOPUD_PMTILES_URL));
    const header = await pm.getHeader();
    const metadata = (await pm.getMetadata()) as { OverallData?: SnoPudOverallData } | null;
    const overall = metadata?.OverallData ?? {};

    const incidents = new Map<string, IncidentRecord>();

    for (let z = header.minZoom; z <= header.maxZoom; z++) {
      const n = 2 ** z;
      const x0 = Math.max(0, lonToTileX(header.minLon, z) - 1);
      const x1 = Math.min(n - 1, lonToTileX(header.maxLon, z) + 1);
      const y0 = Math.max(0, latToTileY(header.maxLat, z) - 1);
      const y1 = Math.min(n - 1, latToTileY(header.minLat, z) + 1);

      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const tile = await pm.getZxy(z, x, y);
          if (!tile) continue;
          const vt = new VectorTile(new PbfReader(maybeGunzip(tile.data)));

          for (const layerName of INCIDENT_LAYERS) {
            const layer = vt.layers[layerName];
            if (!layer) continue;
            for (let i = 0; i < layer.length; i++) {
              const f = layer.feature(i);
              const props = f.properties as IncidentProps;
              const key = cleanText(props.IncidentId) ?? cleanText(props.IncidentName);
              if (!key) continue;

              const existing = incidents.get(key);
              // Prefer the highest-zoom copy (least tile clipping) and the "incidents" layer.
              if (existing && (existing.zoom > z || (existing.zoom === z && layerName !== 'incidents'))) {
                continue;
              }

              let polygon: GeoPolygon | null = null;
              if (f.type === 3) {
                const rings = f.loadGeometry().map((ring) =>
                  ring.map((pt) => tilePointToLngLat(z, x, y, pt.x, pt.y, layer.extent))
                );
                if (rings.length > 0) polygon = { type: 'Polygon', coordinates: rings };
              }

              incidents.set(key, { props, polygon: polygon ?? existing?.polygon ?? null, zoom: z });
            }
          }
        }
      }
    }

    const outages: NormalizedOutage[] = [];
    for (const [key, rec] of incidents) {
      const p = rec.props;
      const customers =
        typeof p.CustomersImpacted === 'number' && Number.isFinite(p.CustomersImpacted)
          ? Math.round(p.CustomersImpacted)
          : null;
      const outageType: OutageType = p.IsPlanned === true ? 'planned' : 'unplanned';
      const causeRaw = cleanText(p.Cause);
      const statusRaw = cleanText(p.Status);

      let location = boundsCenter(p.IncidentBounds);
      if (!location && rec.polygon) {
        const c = polygonCentroid(rec.polygon);
        if (c && isWgs84(c.lat, c.lng)) location = c;
      }

      outages.push({
        id: this.meta.utility_id + ':' + key,
        source_outage_id: key,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: 'Snohomish County',
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: toIsoUtc(p.Start),
        etr: toIsoUtc(p.ETR),
        source_updated_at: toIsoUtc(p.Updated),
        ingested_at: ingestedAt,
        location,
        polygon: rec.polygon,
        metadata: {
          incident_name: cleanText(p.IncidentName),
          etr_raw: cleanText(p.ETR),
        },
      });
    }

    const extractedCust = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    const reportedCust =
      typeof overall.TotalCustomersImpacted === 'number' ? overall.TotalCustomersImpacted : extractedCust;
    const reportedOutages =
      typeof overall.IncidentCount === 'number' ? overall.IncidentCount : outages.length;

    return {
      source_updated_at: toIsoUtc(overall.LastUpdated) ?? ingestedAt,
      customers_served: null,
      customers_affected_reported: reportedCust,
      outages_reported: reportedOutages,
      outages,
    };
  }
}
