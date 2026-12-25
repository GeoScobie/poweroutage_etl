/**
 * Chugach Electric Association (Alaska) — Direct JSON Outage Adapter
 *
 * Official public JSON endpoint powering https://www.chugachelectric.com/outage/outage_map.html:
 *   GET https://www.chugachelectric.com/outage/Incidents.js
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

const CHUGACH_URL = 'https://www.chugachelectric.com/outage/Incidents.js';
const CHUGACH_TZ = 'America/Anchorage';
const CHUGACH_BBOX: [number, number, number, number] = [59.5, -152.5, 62.5, -147.0];

interface ChugachItem {
  LONGITUDE?: string | number | null;
  LATITUDE?: string | number | null;
  OUTAGE_START?: string | null;
  EST_RESTORATION?: string | null;
  STAGE?: string | null;
  OUTAGE_STATUS?: string | null;
  CUSTOMERS_AFFECTED?: string | number | null;
  CITY?: string | null;
  FEEDER?: string | null;
  CREW?: string | null;
  CAUSE?: string | null;
}

interface ChugachPayload {
  Datetime?: string | null;
  Items?: ChugachItem[] | null;
}

function parseChugachTime(raw: string | null | undefined): string | null {
  const s = cleanText(raw);
  if (!s || s === '-' || /^(?:unknown|tbd|n\/a|pending|assessing)$/i.test(s)) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const isoLocal =
      m[3] +
      '-' +
      m[1].padStart(2, '0') +
      '-' +
      m[2].padStart(2, '0') +
      ' ' +
      m[4].padStart(2, '0') +
      ':' +
      m[5] +
      ':' +
      (m[6] ?? '00');
    return localDateTimeToIsoUtc(isoLocal, CHUGACH_TZ);
  }
  return localDateTimeToIsoUtc(s, CHUGACH_TZ);
}

export class ChugachElectricAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-ak-chugach',
    utility_name: 'Chugach Electric Association',
    source_platform: 'chugach-json',
    country: 'US',
    region: 'US-AK',
    bbox: CHUGACH_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const payload = await fetchJson<ChugachPayload>(CHUGACH_URL, { timeoutMs: 15_000 });
    const sourceUpdatedAt = parseChugachTime(payload?.Datetime) ?? ingestedAt;
    const items = Array.isArray(payload?.Items) ? payload.Items : [];

    const dedup = new Map<string, NormalizedOutage>();
    for (const item of items) {
      const lat = Number(item.LATITUDE);
      const lng = Number(item.LONGITUDE);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (
        lat < CHUGACH_BBOX[0] ||
        lat > CHUGACH_BBOX[2] ||
        lng < CHUGACH_BBOX[1] ||
        lng > CHUGACH_BBOX[3]
      ) {
        continue;
      }

      const cust = Number(String(item.CUSTOMERS_AFFECTED ?? '0').replace(/,/g, ''));
      const customersAffected = Number.isFinite(cust) && cust > 0 ? Math.round(cust) : 0;
      if (customersAffected <= 0) continue;

      const startIso = parseChugachTime(item.OUTAGE_START);
      const etrIso = parseChugachTime(item.EST_RESTORATION);
      const feeder = cleanText(item.FEEDER);
      const city = cleanText(item.CITY);
      const stageRaw = cleanText(item.STAGE);
      const statusRaw = cleanText(item.OUTAGE_STATUS);
      const crewRaw = [statusRaw, stageRaw].filter(Boolean).join(' / ') || null;
      const causeRaw = cleanText(item.CAUSE);

      const rawId = stableHash(
        [feeder ?? '', lat.toFixed(5), lng.toFixed(5), startIso ?? ''].join('|')
      );
      if (dedup.has(rawId)) continue;

      dedup.set(rawId, {
        id: this.meta.utility_id + ':' + rawId,
        source_outage_id: rawId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: city,
        area: feeder,
        outage_type: 'unplanned',
        customers_affected: customersAffected,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, 'unplanned'),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: startIso,
        etr: etrIso,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCustomers = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: totalCustomers,
      outages_reported: outages.length,
      outages,
    };
  }
}
