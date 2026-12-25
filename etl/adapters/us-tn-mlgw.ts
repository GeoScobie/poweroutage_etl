/**
 * Memphis Light, Gas & Water (MLGW) — Direct GeoJSON Electric Outage Adapter
 *
 * Official public GeoJSON endpoint powering https://outagemap.mlgw.org/OutageSummary.php:
 *   GET https://outagemap.mlgw.org/geojson.php
 *
 * Strict electric-only filtering: any feature referencing water, gas, sewer, hydrant,
 * or main break is dropped.
 *
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const MLGW_GEOJSON_URL = 'https://outagemap.mlgw.org/geojson.php';
const MLGW_TZ = 'America/Chicago';
const MLGW_BBOX: [number, number, number, number] = [34.95, -90.35, 35.45, -89.55];
const NON_ELECTRIC_RE = /\b(water|gas|sewer|hydrant|main\s*break|boil\s*advisory|natural\s*gas|leak)\b/i;

interface MlgwFeature {
  id?: string | number;
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  } | null;
  properties?: {
    OUTAGE_NO?: string | number;
    TIME_STAMP?: string | null;
    EST_REPAIR_TIME?: string | null;
    CUR_CUST_AFF?: number | string | null;
    STATUS?: string | null;
    OUT_CAUSE?: string | null;
    IMPACT?: string | null;
    UTILITY_TYPE?: string | null;
    SERVICE_TYPE?: string | null;
  } | null;
}

interface MlgwGeoJson {
  type?: string;
  features?: MlgwFeature[];
}

function parseMlgwTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
  if (!m) return null;
  let h = Number(m[4]);
  const ap = (m[7] ?? '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return localDateTimeToIsoUtc(
    `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
    MLGW_TZ,
  );
}

export class MlgwAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-tn-mlgw',
    utility_name: 'Memphis Light, Gas & Water (MLGW)',
    country: 'US',
    region: 'US-TN',
    source_platform: 'mlgw-geojson',
    bbox: MLGW_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const fc = await fetchJson<MlgwGeoJson>(MLGW_GEOJSON_URL, { timeoutMs: 12_000 });
    const features = Array.isArray(fc?.features) ? fc.features : [];

    const outages: NormalizedOutage[] = [];
    let totalCustomers = 0;

    for (const f of features) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < MLGW_BBOX[0] ||
        lat > MLGW_BBOX[2] ||
        lng < MLGW_BBOX[1] ||
        lng > MLGW_BBOX[3]
      ) {
        continue;
      }

      const props = f.properties ?? {};
      // Strict electric-only guard for combined municipal utility
      const combinedText = [
        props.UTILITY_TYPE,
        props.SERVICE_TYPE,
        props.OUT_CAUSE,
        props.STATUS,
        props.IMPACT,
      ]
        .filter(Boolean)
        .join(' ');
      if (NON_ELECTRIC_RE.test(combinedText)) continue;

      const customers = Math.max(1, Number(props.CUR_CUST_AFF) || 1);
      totalCustomers += customers;

      const sourceId =
        cleanText(props.OUTAGE_NO != null ? String(props.OUTAGE_NO) : null) ??
        `${lat.toFixed(5)},${lng.toFixed(5)}`;
      const causeRaw = cleanText(props.OUT_CAUSE);
      const statusRaw = cleanText(props.STATUS);

      outages.push({
        id: `us-tn-mlgw:${stableHash(sourceId)}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-TN',
        municipality: 'Memphis',
        area: 'Shelby County',
        outage_type: 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: parseMlgwTime(props.TIME_STAMP),
        etr: parseMlgwTime(props.EST_REPAIR_TIME),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: 420_132,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
