/**
 * Shared DataVoice OutageEntry Portal Adapter (outageentry.com)
 *
 * Powers municipal utilities running DataVoice OMS public outage maps
 * (e.g. Glendale Water & Power, Roseville Electric, Silicon Valley Power / Santa Clara).
 *
 * Strictly filters to Electric/Power service buckets so combined Water & Power
 * utilities never ingest water main breaks or non-electric service issues as power outages.
 * Always poll the official utility source. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const OUTAGEENTRY_AJAX_URL = 'https://www.outageentry.com/Outage/ajax/ajaxShellOut.php';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface DataVoiceOutageEntryConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** DataVoice client slug (e.g. "glendale", "roseville", "santa_clara") */
  client: string;
  /** Optional default municipality name */
  defaultMunicipality?: string;
}

interface DataVoiceMarker {
  id?: string | number | null;
  outageId?: string | number | null;
  incident_id?: string | number | null;
  deviceId?: string | number | null;
  lat?: number | string | null;
  lng?: number | string | null;
  lon?: number | string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  customersAffected?: number | string | null;
  custAffected?: number | string | null;
  customers?: number | string | null;
  affected?: number | string | null;
  numAffected?: number | string | null;
  consumers_affected?: number | string | null;
  cause?: string | null;
  opt_code?: string | null;
  outage_comment?: string | null;
  status?: string | null;
  crewStatus?: string | null;
  startTime?: string | number | null;
  timeOff?: string | number | null;
  start_date?: string | number | null;
  etr?: string | number | null;
  estRestore?: string | number | null;
  estimated_restore_time?: string | number | null;
  planned?: boolean | string | number | null;
  isPlanned?: boolean | string | number | null;
  outageType?: string | null;
  area?: string | null;
  city?: string | null;
}

interface DataVoiceServiceBucket {
  markers?: DataVoiceMarker[] | Record<string, DataVoiceMarker> | null;
  index?: number | string;
  service_index_name?: string;
  stats?: { NumConsumers?: number };
  outages?: number;
  customersAffected?: number;
}

function parseNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.replace(/,/g, '').trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function isElectricBucket(bucket: DataVoiceServiceBucket): boolean {
  const name = String(bucket.service_index_name ?? '').trim();
  if (name) {
    if (/water|gas|sewer|wastewater|fiber|internet|service issue|non[- ]?outage|streets*light|securitys*light|troubles*ticket|notification|finance|comm/i.test(name)) return false;
    return /electric|power/i.test(name);
  }
  return Number(bucket.index) === 1;
}

export class DataVoiceOutageEntryAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: DataVoiceOutageEntryConfig;

  constructor(config: DataVoiceOutageEntryConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: config.country,
      region: config.region,
      source_platform: 'datavoice-outageentry',
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const form = new URLSearchParams({
      action: 'get',
      client: this.cfg.client,
      target: 'cfa_device_markers',
      serviceIndex: '0',
      port: '',
      includePrecictions: 'true',
      includeIndividual: 'true',
      includeComments: 'false',
      devicesToPolygonize: '',
      dataUrl: 'null',
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let raw: Record<string, unknown>;
    try {
      const resp = await fetch(OUTAGEENTRY_AJAX_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cache-Control': 'no-cache',
          Referer: 'https://www.outageentry.com/Outage/outage.php?Client=' + encodeURIComponent(this.cfg.client),
        },
        body: form.toString(),
      });
      if (!resp.ok) {
        throw new Error('HTTP ' + resp.status + ' ' + resp.statusText + ' from ' + OUTAGEENTRY_AJAX_URL);
      }
      raw = (await resp.json()) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }

    if (!raw || typeof raw !== 'object' || String(raw.result).toLowerCase() === 'false') {
      throw new Error('DataVoice returned error for ' + this.meta.utility_id);
    }

    const dedup = new Map<string, NormalizedOutage>();
    let customersServed: number | null = null;

    for (const [key, value] of Object.entries(raw)) {
      if (!/^\d+$/.test(key) || !value || typeof value !== 'object') continue;
      const bucket = value as DataVoiceServiceBucket;
      if (!isElectricBucket(bucket)) continue;
      if (typeof bucket.stats?.NumConsumers === 'number' && Number.isFinite(bucket.stats.NumConsumers)) {
        customersServed = Math.round(bucket.stats.NumConsumers);
      }

      const markerList: DataVoiceMarker[] = Array.isArray(bucket.markers)
        ? bucket.markers
        : bucket.markers && typeof bucket.markers === 'object'
          ? Object.values(bucket.markers)
          : [];

      for (const m of markerList) {
        if (!m || typeof m !== 'object') continue;
        const lat = parseNum(m.lat ?? m.latitude);
        const lng = parseNum(m.lng ?? m.lon ?? m.longitude);
        let location: GeoPoint | null = null;
        if (
          lat !== null &&
          lng !== null &&
          Math.abs(lat) <= 90 &&
          Math.abs(lng) <= 180 &&
          lat !== 0 && lng !== 0
        ) {
          location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }

        const custRaw = parseNum(
          m.consumers_affected ?? m.customersAffected ?? m.custAffected ?? m.customers ?? m.affected ?? m.numAffected
        );
        const customers = custRaw !== null ? Math.max(0, Math.round(custRaw)) : null;

        const rawId = m.incident_id ?? m.outageId ?? m.id ?? m.deviceId;
        const sourceOutageId =
          rawId !== null && rawId !== undefined && String(rawId).trim()
            ? String(rawId).trim()
            : stableHash([lat, lng, m.startTime ?? m.timeOff, customers].join('|'));
        if (dedup.has(sourceOutageId)) continue;

        const isPlannedFlag =
          m.planned === true ||
          m.isPlanned === true ||
          /planned|scheduled/i.test(String(m.outageType ?? m.planned ?? m.isPlanned ?? ''));
        const outageType: OutageType = isPlannedFlag ? 'planned' : 'unplanned';
        const causeRaw = cleanText(m.cause ?? m.opt_code ?? m.outage_comment);
        const crewRaw = cleanText(m.crewStatus ?? m.status);

        dedup.set(sourceOutageId, {
          id: this.meta.utility_id + ':' + sourceOutageId,
          source_outage_id: sourceOutageId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          country: this.meta.country,
          region: this.meta.region,
          municipality: cleanText(m.city) ?? this.cfg.defaultMunicipality ?? null,
          area: cleanText(m.area),
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: false,
          location,
          polygon: null,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: crewRaw ? normalizeCrewStatus(crewRaw) : 'unknown',
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(m.startTime ?? m.timeOff ?? m.start_date),
          etr: toIsoUtc(m.etr ?? m.estRestore ?? m.estimated_restore_time),
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          source_platform: this.meta.source_platform,
        });
      }
    }

    const outages = Array.from(dedup.values());
    return {
      outages,
      customers_served: customersServed,
      customers_affected_reported: null,
      outages_reported: outages.length,
      source_updated_at: ingestedAt,
    };
  }
}
