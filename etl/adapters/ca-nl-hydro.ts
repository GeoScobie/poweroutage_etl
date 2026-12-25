/**
 * Newfoundland & Labrador Hydro — Direct SEW Outage Portal JSON Adapter
 *
 * Official public JSON feeds powering https://my.nlhydro.com/outage/:
 *   GET https://my.nlhydro.com/outage/json/GetOutageSummery_C.json (Current / unplanned)
 *   GET https://my.nlhydro.com/outage/json/GetOutageSummery_P.json (Planned)
 *
 * Always polls NL Hydro directly. No aggregators.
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
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const NL_CURRENT_URL = 'https://my.nlhydro.com/outage/json/GetOutageSummery_C.json';
const NL_PLANNED_URL = 'https://my.nlhydro.com/outage/json/GetOutageSummery_P.json';
/** Newfoundland & Labrador WGS84 bounds [minLat, minLng, maxLat, maxLng] */
const NL_BBOX: [number, number, number, number] = [46.5, -67.9, 60.5, -52.5];

type SewOutageRow = Record<string, unknown>;

function pickStr(row: SewOutageRow, keys: string[]): string | null {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

function pickNum(row: SewOutageRow, keys: string[]): number | null {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const n = Number.parseFloat(v.replace(/[^0-9.-]/g, ''));
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export class NlHydroAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-nl-nlhydro',
    utility_name: 'Newfoundland & Labrador Hydro',
    country: 'CA',
    region: 'CA-NL',
    source_platform: 'sew-outage-json',
    bbox: NL_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const [currRaw, planRaw] = await Promise.all([
      fetchJson<SewOutageRow[]>(NL_CURRENT_URL, { timeoutMs: 12_000 }),
      fetchJson<SewOutageRow[]>(NL_PLANNED_URL, { timeoutMs: 12_000 }).catch(() => [] as SewOutageRow[]),
    ]);

    if (!Array.isArray(currRaw)) {
      throw new Error('NL Hydro current outage JSON returned non-array response');
    }

    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();

    const ingest = (rows: SewOutageRow[], outageType: OutageType) => {
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const lat = pickNum(row, ['Latitude', 'latitude', 'Lat', 'lat', 'OutageLat']);
        const lng = pickNum(row, ['Longitude', 'longitude', 'Lng', 'lng', 'Lon', 'lon', 'OutageLong']);
        if (
          lat === null ||
          lng === null ||
          lat < NL_BBOX[0] ||
          lat > NL_BBOX[2] ||
          lng < NL_BBOX[1] ||
          lng > NL_BBOX[3]
        ) {
          continue;
        }

        const idRaw =
          pickStr(row, ['OutageId', 'OutageID', 'IncidentId', 'Id', 'id']) ??
          `${outageType}-${lat.toFixed(4)},${lng.toFixed(4)}`;
        const key = `${outageType}:${idRaw}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const customers = pickNum(row, [
          'CustomersAffected',
          'CustomerAffected',
          'AffectedCustomers',
          'NoOfCustomers',
          'TotalCustomers',
        ]);
        const causeRaw = cleanText(pickStr(row, ['Cause', 'OutageCause', 'Reason']));
        const crewRaw = cleanText(pickStr(row, ['CrewStatus', 'Status', 'OutageStatus']));
        const areaRaw = cleanText(pickStr(row, ['Area', 'Location', 'Address', 'OutageArea', 'Community']));
        const muniRaw = cleanText(pickStr(row, ['City', 'Municipality', 'Community', 'Town']));

        outages.push({
          id: `ca-nl-nlhydro:${stableHash(key)}`,
          source_outage_id: idRaw,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'CA',
          region: 'CA-NL',
          municipality: muniRaw,
          area: areaRaw,
          outage_type: outageType,
          customers_affected: customers !== null ? Math.max(0, Math.round(customers)) : null,
          customers_affected_masked: false,
          cause_category: outageType === 'planned' ? 'planned_maintenance' : normalizeCause(causeRaw),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(crewRaw),
          crew_status_raw: crewRaw,
          start_time: toIsoUtc(pickStr(row, ['OutagedateDB', 'StartTime', 'OutageStartTime'])),
          etr: toIsoUtc(pickStr(row, ['EstimatedRestorationTime', 'ETR', 'RestorationTime'])),
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location: { lat, lng },
          polygon: null,
        });
      }
    };

    ingest(currRaw, 'unplanned');
    if (Array.isArray(planRaw)) ingest(planRaw, 'planned');

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
    };
  }
}
