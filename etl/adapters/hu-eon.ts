/**
 * E.ON Hungary (E.ON Dél-dunántúli / Észak-dunántúli Áramhálózati) planned outages.
 *
 * Public JSON loaded by the operator's own outage page
 * https://www.eon.hu/hu/lakossagi/aram/aramszunet-informaciok.html :
 *   GET https://www.eon.hu/content/dam/eon/eon-hungary/external-app-data/outages/poweroutage.json
 *   { generatedAt: { date, time }, outages: [ ... ] }
 *
 * Each outage: id, coordinates { lat, lng }, consumers, status (PENDING | FINISHED),
 * addressRanges [{ city, zipCode, street, ... }],
 * intervals [{ from: { date, time }, to: { date, time }, isCancelled }].
 * Dates and times are Europe/Budapest wall time (the page uses that zone).
 *
 * One record is emitted per non-cancelled interval, because one notice can list
 * several separate days and a single span would look active in the gaps.
 * FINISHED notices and cancelled intervals are dropped.
 *
 * The companion unexpectedoutage.json is not used: its records start weeks
 * earlier, report 0-1 consumers, and carry a transformer-area centre in northern
 * Italy, so they cannot be published as current faults honestly.
 *
 * customers_affected is consumers. A reported 0 is kept as 0.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, localDateTimeToIsoUtc } from '../utils/normalize.ts';

const FEED_URL =
  'https://www.eon.hu/content/dam/eon/eon-hungary/external-app-data/outages/poweroutage.json';
const TIMEZONE = 'Europe/Budapest';
const BOUNDS = { minLat: 45.6, maxLat: 48.7, minLng: 16.0, maxLng: 23.0 };

interface EonDateTime {
  date?: string | null;
  time?: string | null;
}

export interface EonOutage {
  id?: string | number | null;
  coordinates?: { lat?: number | null; lng?: number | null } | null;
  consumers?: number | null;
  status?: string | null;
  addressRanges?: Array<{ city?: string | null; street?: string | null }> | null;
  intervals?: Array<{ from?: EonDateTime | null; to?: EonDateTime | null; isCancelled?: boolean | null }> | null;
}

export interface EonResponse {
  generatedAt?: EonDateTime | null;
  outages?: EonOutage[] | null;
}

function localIso(dt: EonDateTime | null | undefined): string | null {
  const date = cleanText(dt?.date);
  const time = cleanText(dt?.time) ?? '00:00:00';
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = /^\d{2}:\d{2}(:\d{2})?$/.test(time) ? (time.length === 5 ? time + ':00' : time) : '00:00:00';
  return localDateTimeToIsoUtc(`${date}T${t}`, TIMEZONE);
}

export function normalizeEonHungary(
  response: EonResponse | null,
  ingestedAt: string
): NormalizedOutage[] {
  const rows = Array.isArray(response?.outages) ? response!.outages! : [];
  const generated = localIso(response?.generatedAt);
  const outages: NormalizedOutage[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || row.id === null || row.id === undefined) continue;
    if ((cleanText(row.status) ?? '').toUpperCase() === 'FINISHED') continue;
    const lat = row.coordinates?.lat;
    const lng = row.coordinates?.lng;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    if (lat < BOUNDS.minLat || lat > BOUNDS.maxLat || lng < BOUNDS.minLng || lng > BOUNDS.maxLng) continue;

    const cities = Array.from(
      new Set((row.addressRanges ?? []).map((a) => cleanText(a?.city)).filter((c): c is string => Boolean(c)))
    );
    const streets = Array.from(
      new Set((row.addressRanges ?? []).map((a) => cleanText(a?.street)).filter((s): s is string => Boolean(s)))
    );

    for (const interval of row.intervals ?? []) {
      if (!interval || interval.isCancelled) continue;
      const startIso = localIso(interval.from);
      const endIso = localIso(interval.to);
      if (!startIso) continue;
      const sourceId = `${row.id}-${startIso}`;
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);

      outages.push({
        id: `hu-eon:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: 'hu-eon',
        utility_name: 'E.ON Hungary',
        source_platform: 'eon-hu-outage-json',
        country: 'HU',
        region: 'HU-ALL',
        municipality: cities[0] ?? null,
        area: streets.length ? streets.slice(0, 5).join(', ') : null,
        outage_type: 'planned',
        customers_affected:
          typeof row.consumers === 'number' && row.consumers >= 0 ? row.consumers : null,
        customers_affected_masked: false,
        cause_category: 'planned_maintenance',
        cause_raw: 'Tervezett áramszünet (planned outage)',
        crew_status: 'unknown',
        crew_status_raw: cleanText(row.status),
        start_time: startIso,
        etr: endIso,
        source_updated_at: generated,
        ingested_at: ingestedAt,
        location: { lat, lng },
        polygon: null,
        metadata: {
          planned_start: startIso,
          planned_end: endIso,
          eon_id: String(row.id),
          municipalities: cities,
          location_precision: 'source_point',
        },
      });
    }
  }
  return outages;
}

export class HuEonAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'hu-eon',
    utility_name: 'E.ON Hungary (planned outages)',
    country: 'HU',
    region: 'HU-ALL',
    source_platform: 'eon-hu-outage-json',
    bbox: [BOUNDS.minLat, BOUNDS.minLng, BOUNDS.maxLat, BOUNDS.maxLng],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<EonResponse>(FEED_URL, {
      timeoutMs: 60_000,
      retries: 2,
      headers: { Accept: 'application/json' },
    });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.outages)) {
      throw new Error('E.ON Hungary feed did not return an outages array');
    }
    const outages = normalizeEonHungary(raw, ingestedAt);
    return {
      outages,
      source_updated_at: localIso(raw.generatedAt),
      customers_served: null,
      customers_affected_reported: outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
      outages_reported: outages.length,
    };
  }
}
