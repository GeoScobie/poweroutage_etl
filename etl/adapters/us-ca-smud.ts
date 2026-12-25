/**
 * Sacramento Municipal Utility District (SMUD, California) — Direct Outage API Adapter
 *
 * Official public SMUD outage endpoints powering https://myaccount.smud.org/manage/outage:
 *   1. KML spatial feed:
 *      GET https://usage.smud.org/omkml/api/OutageListV2?api-version=2.0
 *      Returns active outage <Placemark> elements with WGS84 coordinates and metadata.
 *   2. Community summary JSON:
 *      GET https://usage.smud.org/omkml/api/communitylist?api-version=2.0
 *      Returns live OutageCount, CustomersImpacted, and UpdateOn totals.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson, fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const SMUD_KML_URL = 'https://usage.smud.org/omkml/api/OutageListV2?api-version=2.0';
const SMUD_SUMMARY_URL = 'https://usage.smud.org/omkml/api/communitylist?api-version=2.0';
const SMUD_TZ = 'America/Los_Angeles';
/** SMUD Sacramento-area WGS84 bounds [minLat, minLng, maxLat, maxLng] */
const SMUD_BBOX: [number, number, number, number] = [38.0, -122.0, 39.1, -120.7];

interface SmudCommunityRow {
  Title?: string;
  OutageCount?: string | number;
  CustomersImpacted?: string | number;
  UpdateOn?: string;
}

interface SmudCommunityResponse {
  totalCount?: string | number;
  returndata?: SmudCommunityRow[];
}

function parseIntLoose(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  if (typeof v === 'string') {
    const digits = v.replace(/[^0-9]/g, '');
    return digits ? Number.parseInt(digits, 10) : 0;
  }
  return 0;
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseSmudCoords(block: string): GeoPoint | null {
  const m = block.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
  if (!m) return null;
  const tokens = m[1].trim().split(/\s+/);
  let sumLat = 0;
  let sumLng = 0;
  let n = 0;
  for (const tok of tokens) {
    const parts = tok.split(',');
    if (parts.length < 2) continue;
    const lng = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (
      lat >= SMUD_BBOX[0] &&
      lat <= SMUD_BBOX[2] &&
      lng >= SMUD_BBOX[1] &&
      lng <= SMUD_BBOX[3]
    ) {
      sumLat += lat;
      sumLng += lng;
      n++;
    }
  }
  if (n === 0) return null;
  return { lat: sumLat / n, lng: sumLng / n };
}

function extractExtendedData(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /<(?:SimpleData|Data)\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:SimpleData|Data)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const key = m[1].trim().toLowerCase();
    const valRaw = m[2].replace(/<value>([\s\S]*?)<\/value>/i, '$1');
    const val = decodeXml(valRaw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (val) out[key] = val;
  }
  return out;
}

function parseSmudLocalTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i,
  );
  if (!m) return null;
  let h = Number(m[4]);
  const ap = (m[7] ?? '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return localDateTimeToIsoUtc(
    `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}`,
    SMUD_TZ,
  );
}

export class SmudAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-ca-smud',
    utility_name: 'Sacramento Municipal Utility District (SMUD)',
    country: 'US',
    region: 'US-CA',
    source_platform: 'smud-kml',
    bbox: SMUD_BBOX,
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();

    const [kml, summary] = await Promise.all([
      fetchText(SMUD_KML_URL, { timeoutMs: 12_000 }),
      fetchJson<SmudCommunityResponse>(SMUD_SUMMARY_URL, { timeoutMs: 12_000 }).catch(() => null),
    ]);

    if (kml == null) {
      throw new Error('SMUD KML feed returned empty response');
    }

    const outages: NormalizedOutage[] = [];
    const pmRegex = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
    let pmMatch: RegExpExecArray | null;
    while ((pmMatch = pmRegex.exec(kml)) !== null) {
      const block = pmMatch[1];
      const loc = parseSmudCoords(block);
      if (!loc) continue;

      const nameMatch = block.match(/<name>([\s\S]*?)<\/name>/i);
      const descMatch = block.match(/<description>([\s\S]*?)<\/description>/i);
      const nameText = nameMatch ? cleanText(decodeXml(nameMatch[1])) : null;
      const descText = descMatch
        ? decodeXml(descMatch[1]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        : '';
      const ext = extractExtendedData(block);

      const customers =
        parseIntLoose(
          ext.customers_impacted ??
            ext.customersaffected ??
            ext.customers_affected ??
            ext.customers ??
            ext.cust_out ??
            descText.match(/customers?\s*(?:impacted|affected|out)\s*[:\-]?\s*([0-9,]+)/i)?.[1],
        ) || 1;

      const causeRaw =
        cleanText(
          ext.cause ??
            descText.match(/cause\s*[:\-]\s*([^|;\n]+)/i)?.[1],
        ) ?? null;

      const statusRaw =
        cleanText(
          ext.status ??
            ext.crew_status ??
            descText.match(/status\s*[:\-]\s*([^|;\n]+)/i)?.[1],
        ) ?? null;

      const startRaw =
        ext.start_time ??
        ext.starttime ??
        descText.match(/(?:start(?:ed)?|reported)\s*[:\-]\s*([^|;\n]+)/i)?.[1];
      const etrRaw =
        ext.etr ??
        ext.estimated_restoration ??
        descText.match(/(?:est\.?\s*restoration|etr)\s*[:\-]\s*([^|;\n]+)/i)?.[1];

      const incidentId =
        ext.outage_id ??
        ext.id ??
        ext.incident_id ??
        nameText ??
        `${loc.lat.toFixed(4)},${loc.lng.toFixed(4)}`;

      outages.push({
        id: `us-ca-smud:${stableHash(incidentId)}`,
        source_outage_id: incidentId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'US',
        region: 'US-CA',
        municipality: cleanText(ext.community ?? ext.city) ?? 'Sacramento',
        area: 'Sacramento County',
        outage_type: /planned/i.test(`${causeRaw ?? ''} ${statusRaw ?? ''}`) ? 'planned' : 'unplanned',
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw,
        start_time: parseSmudLocalTime(startRaw),
        etr: parseSmudLocalTime(etrRaw),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location: loc,
        polygon: null,
      });
    }

    const smudRow = summary?.returndata?.find((r) => (r.Title ?? '').toUpperCase() === 'SMUD');
    const customersAffectedReported = smudRow ? parseIntLoose(smudRow.CustomersImpacted) : null;
    const outagesReported = smudRow ? parseIntLoose(smudRow.OutageCount) : outages.length;

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: customersAffectedReported,
      outages_reported: outagesReported,
      outages,
    };
  }
}
