/**
 * PUC Distribution (Sault Ste. Marie, ON) — Direct Outage Snapshot Adapter
 *
 * Official public portal https://outagemap.ssmpuc.com/ embeds a live JSON
 * snapshot in <script id="snapshot-data"> with current, planned, and recent arrays.
 *
 * Always polls PUC Distribution directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const SSMPUC_URL = 'https://outagemap.ssmpuc.com/';
/** Sault Ste. Marie / Algoma District WGS84 bounds */
const SSMPUC_BBOX: [number, number, number, number] = [46.3, -84.8, 46.8, -83.8];

interface SsmSnapshot {
  current?: Array<Record<string, unknown>>;
  planned?: Array<Record<string, unknown>>;
  generatedAt?: string;
  updatedAt?: string;
}

function getNum(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const n = Number.parseFloat(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function getStr(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

export class SsmPucAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-on-ssmpuc',
    utility_name: 'PUC Distribution (Sault Ste. Marie)',
    country: 'CA',
    region: 'CA-ON',
    source_platform: 'ssmpuc-snapshot',
    bbox: SSMPUC_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const html = (await fetchText(SSMPUC_URL, { timeoutMs: 12_000 })) ?? '';
    const match = html.match(/<script[^>]+id=["']snapshot-data["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!match) {
      throw new Error('PUC Sault Ste. Marie snapshot-data script block not found');
    }

    const snap = JSON.parse(match[1]) as SsmSnapshot;
    const sourceUpdatedAt = toIsoUtc(snap.updatedAt ?? snap.generatedAt) ?? ingestedAt;
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();

    const ingest = (rows: Array<Record<string, unknown>> | undefined, outageType: OutageType) => {
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const point = (row.location ?? row.point ?? row.center ?? row.centroid) as Record<string, unknown> | undefined;
        const lat = getNum(row, ['lat', 'latitude']) ?? (point ? getNum(point, ['lat', 'latitude', 'y']) : null);
        const lng = getNum(row, ['lng', 'lon', 'longitude']) ?? (point ? getNum(point, ['lng', 'lon', 'longitude', 'x']) : null);
        if (
          lat === null ||
          lng === null ||
          lat < SSMPUC_BBOX[0] ||
          lat > SSMPUC_BBOX[2] ||
          lng < SSMPUC_BBOX[1] ||
          lng > SSMPUC_BBOX[3]
        ) {
          continue;
        }

        const idRaw =
          getStr(row, ['id', 'outageId', 'incidentId', 'eventId']) ??
          `${outageType}-${lat.toFixed(4)},${lng.toFixed(4)}`;
        if (seen.has(idRaw)) continue;
        seen.add(idRaw);

        const customers = getNum(row, ['customersAffected', 'customersOut', 'customers', 'affected']);
        const causeRaw = cleanText(getStr(row, ['cause', 'reason']));
        const crewRaw = cleanText(getStr(row, ['crewStatus', 'status']));

        outages.push({
          id: `ca-on-ssmpuc:${stableHash(idRaw)}`,
          source_outage_id: idRaw,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'CA',
          region: 'CA-ON',
          municipality: 'Sault Ste. Marie',
          area: cleanText(getStr(row, ['area', 'locationName', 'streets', 'description'])),
          outage_type: outageType,
          customers_affected: customers !== null ? Math.max(0, Math.round(customers)) : null,
          customers_affected_masked: false,
          cause_category: outageType === 'planned' ? 'planned_maintenance' : normalizeCause(causeRaw),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(getStr(row, ['startTime', 'startedAt', 'outageStart'])),
          etr: toIsoUtc(getStr(row, ['etr', 'estimatedRestoration', 'estimatedRestoreTime'])),
          source_updated_at: sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: { lat, lng },
          polygon: null,
        });
      }
    };

    ingest(snap.current, 'unplanned');
    ingest(snap.planned, 'planned');

    return {
      outages,
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
    };
  }
}
