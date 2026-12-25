/**
 * Shared LHI Outage Map KML Adapter (London Hydro / NPEI Drupal lhi_outage_map schema)
 *
 * Parses direct KML feeds with <Placemark> + <ExtendedData><SchemaData> SimpleData fields:
 *   ID1, CUSTOMERS_OUT, EVENT_NUMBER, OFF_DATETIME, OUTAGE_AREA,
 *   ESTIMATED_RESTORE, RESTORE_DATETIME, STATUS, CAUSE, CREW_STATUS
 *
 * Always polls the official utility KML feed directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { latLngPairsToPolygon, polygonCentroid } from '../utils/geo.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

export interface LhiKmlConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  kmlUrl: string;
  timezone: string;
  bbox: [number, number, number, number];
  defaultMunicipality?: string;
}

function simpleDataMap(placemark: string): Record<string, string> {
  const map: Record<string, string> = {};
  const re = /<SimpleData\s+name=["']([^"']+)["']>([\s\S]*?)<\/SimpleData>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(placemark)) !== null) {
    const k = m[1].trim().toUpperCase();
    const v = m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
    if (v && v.toLowerCase() !== 'null') map[k] = v;
  }
  return map;
}

function parseKmlPolygon(placemark: string): GeoPolygon | null {
  const coordMatch = placemark.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
  if (!coordMatch) return null;
  const pairs: Array<[number, number]> = [];
  for (const token of coordMatch[1].trim().split(/\s+/)) {
    const parts = token.split(',');
    if (parts.length < 2) continue;
    const lng = Number.parseFloat(parts[0]);
    const lat = Number.parseFloat(parts[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      pairs.push([lat, lng]);
    }
  }
  return pairs.length >= 3 ? latLngPairsToPolygon(pairs) : null;
}

function parseKmlTime(raw: string | undefined, tz: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || /^(?:unknown|tbd|n\/a|pending)$/i.test(s)) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return toIsoUtc(s);
  if (/^\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}/.test(s)) return localDateTimeToIsoUtc(s, tz);
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i,
  );
  if (m) {
    let h = Number(m[4]);
    const ap = (m[7] ?? '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return localDateTimeToIsoUtc(
      `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
      tz,
    );
  }
  return toIsoUtc(s);
}

export class LhiKmlAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: LhiKmlConfig;

  constructor(cfg: LhiKmlConfig) {
    this.cfg = cfg;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: 'lhi-kml',
      bbox: cfg.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const kml = await fetchText(this.cfg.kmlUrl, { timeoutMs: 12_000 });
    if (!kml || !/<kml/i.test(kml)) {
      throw new Error(`LHI KML (${this.cfg.utility_id}) returned non-KML response`);
    }

    const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();

    const pmRe = /<Placemark(?:\s[^>]*)?>([\s\S]*?)<\/Placemark>/gi;
    let m: RegExpExecArray | null;
    while ((m = pmRe.exec(kml)) !== null) {
      const pm = m[1];
      const d = simpleDataMap(pm);
      const status = d.STATUS ?? '';
      if (/restored|closed|complete/i.test(status) || d.RESTORE_DATETIME) continue;

      const polygon = parseKmlPolygon(pm);
      const centroid = polygonCentroid(polygon);
      if (!centroid) continue;
      if (
        centroid.lat < minLat ||
        centroid.lat > maxLat ||
        centroid.lng < minLng ||
        centroid.lng > maxLng
      ) {
        continue;
      }

      const custParsed = d.CUSTOMERS_OUT ? Number.parseInt(d.CUSTOMERS_OUT, 10) : NaN;
      const customers = Number.isFinite(custParsed) ? custParsed : null;
      if (customers !== null && customers <= 0) continue;

      const eventId =
        d.EVENT_NUMBER ??
        d.ID1 ??
        `${centroid.lat.toFixed(4)},${centroid.lng.toFixed(4)}`;
      if (seen.has(eventId)) continue;
      seen.add(eventId);

      const isPlanned = /planned|scheduled/i.test(d.OUTAGE_TYPE ?? status);
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
      const causeRaw = cleanText(d.CAUSE ?? null);
      const crewRaw = cleanText(d.CREW_STATUS ?? status ?? null);

      outages.push({
        id: `${this.cfg.utility_id}:${stableHash(eventId)}`,
        source_outage_id: eventId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: cleanText(d.MUNICIPALITY ?? null) ?? this.cfg.defaultMunicipality ?? null,
        area: cleanText(d.AREA ?? d.OUTAGE_AREA ?? null),
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: isPlanned ? 'planned_maintenance' : normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: parseKmlTime(d.OFF_DATETIME, this.cfg.timezone),
        etr: parseKmlTime(d.ESTIMATED_RESTORE, this.cfg.timezone),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: centroid,
        polygon,
      });
    }

    return {
      outages,
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: null,
    };
  }
}
