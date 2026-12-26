/**
 * Northern Virginia Electric Cooperative (NOVEC) — Direct XML Outage Adapter
 *
 * Official public XML feed powering https://www.novec.com/stormcenter/index.cfm:
 *   GET https://www.novec.com/stormcenter/data/outagedtl.xml
 *
 * Shape: <outages><outage id=".." lat=".." lng=".." numOut=".." cause=".."
 *          crew="0|1" sTime=".." eTime=".." type=".." /></outages>
 *
 * Always poll the official utility source directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const NOVEC_URL = 'https://www.novec.com/stormcenter/data/outagedtl.xml';

export interface NovecAdapterConfig {
  bbox?: [number, number, number, number];
}

function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) {
    out[m[1]] = (m[3] ?? m[4] ?? '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }
  return out;
}

export class NovecOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;

  constructor(cfg: NovecAdapterConfig = {}) {
    this.meta = {
      utility_id: 'us-va-novec',
      utility_name: 'Northern Virginia Electric Cooperative (NOVEC)',
      country: 'US',
      region: 'US-VA',
      source_platform: 'novec-xml',
      ...(cfg.bbox ? { bbox: cfg.bbox } : {}),
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await fetchText(`${NOVEC_URL}?_=${Date.now()}`, { timeoutMs: 15_000 });
    if (typeof xml !== 'string' || !/<outages[\s/>]/i.test(xml)) {
      throw new Error('NOVEC outagedtl.xml did not return an <outages> document');
    }

    const bbox = this.meta.bbox;
    const dedup = new Map<string, NormalizedOutage>();
    const tags = xml.match(/<outage\b[^>]*>/gi) ?? [];

    for (const tag of tags) {
      const a = attrsOf(tag);
      const lat = Number(a.lat);
      const lng = Number(a.lng);
      let location: GeoPoint | null = null;
      if (
        a.lat !== undefined && a.lng !== undefined && a.lat !== '' && a.lng !== '' &&
        Number.isFinite(lat) && Number.isFinite(lng) &&
        Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
      ) {
        location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      }
      if (bbox && location) {
        const [minLat, minLng, maxLat, maxLng] = bbox;
        if (location.lat < minLat || location.lat > maxLat || location.lng < minLng || location.lng > maxLng) continue;
      }

      const custNum = Number(a.numOut);
      const customers = a.numOut !== undefined && a.numOut !== '' && Number.isFinite(custNum)
        ? Math.max(0, Math.round(custNum))
        : null;

      const sourceOutageId = a.id && a.id.trim()
        ? a.id.trim()
        : stableHash([a.lat, a.lng, a.sTime, a.numOut].join('|'));
      if (dedup.has(sourceOutageId)) continue;

      const causeRaw = cleanText(a.cause);
      const crewRaw = a.crew === '1' ? 'Crew assigned' : a.crew === '0' ? 'No crew assigned' : cleanText(a.crew);
      const planned = /plan/i.test(a.type ?? '');
      const outageType = planned ? 'planned' : 'unplanned';

      dedup.set(sourceOutageId, {
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: crewRaw ? normalizeCrewStatus(crewRaw) : 'unknown',
        crew_status_raw: crewRaw,
        start_time: null,
        etr: null,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: { reported_local: a.sTime ?? null, etr_local: a.eTime ?? null },
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
      outages,
    };
  }
}
