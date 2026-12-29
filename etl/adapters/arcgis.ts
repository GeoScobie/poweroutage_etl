/**
 * Reusable Esri ArcGIS FeatureServer GeoJSON Adapter
 *
 * Powers Manitoba Hydro, EPCOR (Edmonton), Alectra Utilities (Ontario),
 * Newfoundland Power, Maritime Electric (PEI), and global ArcGIS-hosted utilities.
 * Supports single or multi-layer FeatureServers (e.g. separate Unplanned + Planned layers)
 * and server-side WGS84 reprojection (outSR=4326).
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
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface ArcGisFieldMap {
  id: string;
  customersAffected: string;
  customersAffectedText?: string;
  cause?: string;
  subCause?: string;
  crewStatus?: string;
  startTime?: string;
  etr?: string;
  updatedAt?: string;
  outageType?: string;
  municipality?: string;
  area?: string;
}

export interface ArcGisLayerConfig {
  /** Base FeatureServer layer URL (e.g. https://services2.arcgis.com/.../FeatureServer/0) */
  featureLayerUrl: string;
  /** Optional SQL where clause (default: "1=1") */
  where?: string;
  /** Extra ArcGIS REST query parameters (e.g. maxAllowableOffset, geometryPrecision, orderByFields) */
  extraQueryParams?: Record<string, string>;
  /** Optional HTTP request timeout override in ms */
  timeoutMs?: number;
  /** Default outage type for records from this layer (default: "unplanned") */
  defaultOutageType?: OutageType;
  /** Optional predicate to classify an incident as planned from raw attributes */
  isPlanned?: (props: Record<string, unknown>) => boolean;
  fields: ArcGisFieldMap;
  /** Optional predicate to filter out sentinel/dummy GIS placeholder features */
  filterFeature?: (props: Record<string, unknown>) => boolean;
  /** Optional utility-specific normalization; return null to exclude the incident */
  transformOutage?: (
    outage: NormalizedOutage,
    props: Record<string, unknown>,
    now: number
  ) => NormalizedOutage | null;
}

export interface ArcGisAdapterConfig extends Partial<ArcGisLayerConfig> {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Multi-layer support (if provided, overrides top-level featureLayerUrl/fields) */
  layers?: ArcGisLayerConfig[];
  /** Optional default municipality (e.g. "Edmonton" for EPCOR) */
  defaultMunicipality?: string;
  /** Service territory bounding box [minLat, minLng, maxLat, maxLng] */
  bbox?: [number, number, number, number];
  /** Fail on ArcGIS error responses so the pipeline can use ODIN fallback */
  strictResponse?: boolean;
}

interface GeoJsonFeature {
  id?: string | number;
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: Record<string, unknown> | null;
}

interface GeoJsonCollection {
  type?: string;
  features?: GeoJsonFeature[];
  error?: { code?: number; message?: string };
}

const MIN_VALID_EPOCH_MS = Date.UTC(2000, 0, 1);

function sanitizeIsoDate(val: unknown): string | null {
  const iso = toIsoUtc(val);
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms < MIN_VALID_EPOCH_MS) return null;
  return iso;
}

export class ArcGisAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: ArcGisAdapterConfig;
  private readonly layers: ArcGisLayerConfig[];

  constructor(config: ArcGisAdapterConfig) {
    this.cfg = config;
    if (config.layers && config.layers.length > 0) {
      this.layers = config.layers.map((layer) => ({
        ...layer,
        ...(layer.transformOutage ?? config.transformOutage
          ? { transformOutage: layer.transformOutage ?? config.transformOutage }
          : {}),
      }));
    } else if (config.featureLayerUrl && config.fields) {
      this.layers = [
        {
          featureLayerUrl: config.featureLayerUrl,
          where: config.where,
          extraQueryParams: config.extraQueryParams,
          timeoutMs: config.timeoutMs,
          defaultOutageType: config.defaultOutageType,
          isPlanned: config.isPlanned,
          fields: config.fields,
          filterFeature: config.filterFeature,
          transformOutage: config.transformOutage,
        },
      ];
    } else {
      throw new Error(`ArcGisAdapter for ${config.utility_id} requires featureLayerUrl+fields or layers[]`);
    }

    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'arcgis-featureserver',
      ...(config.bbox ? { bbox: config.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const layerResults = await Promise.all(
      this.layers.map(async (layer) => {
        const base = layer.featureLayerUrl.replace(/\/+$/, '');
        const params = new URLSearchParams({
          where: layer.where ?? '1=1',
          outFields: '*',
          outSR: '4326',
          f: 'geojson',
          ...(layer.extraQueryParams ?? {}),
        });
        const collection = await fetchJson<GeoJsonCollection>(
          `${base}/query?${params.toString()}`,
          layer.timeoutMs ? { timeoutMs: layer.timeoutMs } : undefined
        );
        if (this.cfg.strictResponse && (!collection || collection.error || !Array.isArray(collection.features))) {
          throw new Error(
            `ArcGIS error for ${this.meta.utility_id}: ${collection?.error?.message ?? 'invalid FeatureCollection'}`
          );
        }
        return {
          layer,
          features: Array.isArray(collection?.features) ? collection.features : [],
        };
      })
    );

    const dedup = new Map<string, NormalizedOutage>();
    let latestUpdatedMs = 0;

    for (const { layer, features } of layerResults) {
      const f = layer.fields;

      for (const feature of features) {
        const props = feature.properties ?? {};
        if (layer.filterFeature && !layer.filterFeature(props)) {
          continue;
        }

        const rawId = props[f.id] ?? feature.id;
        const sourceOutageId =
          rawId !== null && rawId !== undefined && String(rawId).trim()
            ? String(rawId).trim()
            : stableHash(JSON.stringify(props));

        const id = `${this.meta.utility_id}:${sourceOutageId}`;
        if (dedup.has(id)) continue;

        const rawCust = props[f.customersAffected];
        const customersAffected =
          typeof rawCust === 'number' && Number.isFinite(rawCust)
            ? Math.round(rawCust)
            : typeof rawCust === 'string' && /^\d+(\.\d+)?$/.test(rawCust.trim())
              ? Math.round(Number(rawCust.trim()))
              : null;

        const custText = f.customersAffectedText
          ? cleanText(props[f.customersAffectedText])
          : null;
        const customersMasked = Boolean(custText && /less than|<|under/i.test(custText));

        const causePrimary = f.cause ? cleanText(props[f.cause]) : null;
        const causeSub = f.subCause ? cleanText(props[f.subCause]) : null;
        const causeRaw =
          causePrimary && causeSub && causePrimary !== causeSub
            ? `${causePrimary} (${causeSub})`
            : causePrimary ?? causeSub;

        const crewRaw = f.crewStatus ? cleanText(props[f.crewStatus]) : null;
        const startTime = f.startTime ? sanitizeIsoDate(props[f.startTime]) : null;
        const etr = f.etr ? sanitizeIsoDate(props[f.etr]) : null;
        const updatedIso = f.updatedAt ? sanitizeIsoDate(props[f.updatedAt]) : null;
        if (updatedIso) {
          const ms = Date.parse(updatedIso);
          if (ms > latestUpdatedMs) latestUpdatedMs = ms;
        }

        const rawType = f.outageType ? cleanText(props[f.outageType]) : null;
        const outageType: OutageType =
          rawType && /\bun[\s-]?planned\b/i.test(rawType)
            ? 'unplanned'
            : (layer.isPlanned && layer.isPlanned(props)) ||
                (rawType && /\b(planned|scheduled)\b/i.test(rawType))
              ? 'planned'
              : layer.defaultOutageType ?? 'unplanned';

        let location: GeoPoint | null = null;
        let polygon: GeoPolygon | null = null;

        if (feature.geometry?.type === 'Point' && Array.isArray(feature.geometry.coordinates)) {
          const [lng, lat] = feature.geometry.coordinates as number[];
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
          }
        } else if (
          feature.geometry?.type === 'Polygon' &&
          Array.isArray(feature.geometry.coordinates)
        ) {
          polygon = {
            type: 'Polygon',
            coordinates: feature.geometry.coordinates as number[][][],
          };
          location = polygonCentroid(polygon);
        } else if (
          feature.geometry?.type === 'MultiPolygon' &&
          Array.isArray(feature.geometry.coordinates) &&
          Array.isArray((feature.geometry.coordinates as unknown[])[0])
        ) {
          polygon = {
            type: 'Polygon',
            coordinates: (feature.geometry.coordinates as number[][][][])[0],
          };
          location = polygonCentroid(polygon);
        }

        const normalized: NormalizedOutage = {
          id,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: this.meta.country,
          region: this.meta.region,
          municipality:
            (f.municipality ? cleanText(props[f.municipality]) : null) ??
            this.cfg.defaultMunicipality ??
            null,
          area: f.area ? cleanText(props[f.area]) : null,
          outage_type: outageType,
          customers_affected: customersAffected,
          customers_affected_masked: customersMasked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: startTime,
          etr,
          source_updated_at: updatedIso,
          ingested_at: ingestedAt,
          location,
          polygon,
        };
        const transformed = layer.transformOutage
          ? layer.transformOutage(normalized, props, Date.parse(ingestedAt))
          : normalized;
        if (!transformed) continue;
        if (layer.transformOutage && transformed.source_updated_at) {
          const ms = Date.parse(transformed.source_updated_at);
          if (Number.isFinite(ms) && ms > latestUpdatedMs) latestUpdatedMs = ms;
        }
        dedup.set(id, transformed);
      }
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at:
        latestUpdatedMs > 0 ? new Date(latestUpdatedMs).toISOString() : null,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
