/**
 * Borlänge Energi via Kurbit's shared Dalarna status map.
 * https://kurbitdriftstatusstorage.blob.core.windows.net/maps/events.json
 *
 * Response: { timestamp, events[] }. The map at https://driftstatus.kurbit.se/
 * reads each event's snb[], status (pending/ongoing/ended), type
 * (planned/unplanned/unknown), start, end, cause, points[] and outlines[].
 * Borlänge Energi links to that map with snb=BE; the same feed contains other
 * Dalarna operators, so only events tagged BE are used.
 */
import type { AdapterExtractResult, AdapterMetadata, NormalizedOutage, OutageAdapter } from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { stableHash } from '../utils/normalize.ts';
import { count, makeSwedishOutage, obj, past, SWEDISH_FETCH, swedishGeometry, swedishResult, swedishTime, text } from '../utils/se-outages.ts';

export const BORLANGE_KURBIT_URL = 'https://kurbitdriftstatusstorage.blob.core.windows.net/maps/events.json';

const META: AdapterMetadata = {
  utility_id: 'se-borlange-kurbit',
  utility_name: 'Borlänge Energi',
  country: 'SE',
  region: 'SE-W',
  source_platform: 'kurbit-driftstatus-json',
  bbox: [60.29, 15.09, 60.64, 15.71],
};

const NON_ELECTRIC = /bredband|fiber|stadsnät|internet|fjärrvärme|fjärrkyla|vatten|avlopp|\bva\b/i;
const ELECTRIC = /^(el|elnät|elavbrott|electricity|eldistribution|ström)$/i;

function networks(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim().toUpperCase());
  if (typeof v === 'string') return v.split(',').map((x) => x.trim().toUpperCase());
  return [];
}

export function normalizeBorlangeKurbit(raw: unknown, now: string): AdapterExtractResult {
  const data = obj(raw);
  if (!data || !Array.isArray(data.events)) {
    throw new Error('Borlänge Energi / Kurbit returned no events list');
  }
  const updated = swedishTime(data.timestamp) ?? now;
  const out = new Map<string, NormalizedOutage>();
  let malformed = 0;

  for (let i = 0; i < data.events.length; i++) {
    const e = obj(data.events[i]);
    if (!e) { malformed++; continue; }
    const status = (text(e.status) ?? '').toLowerCase();
    if (!['pending', 'ongoing', 'ended'].includes(status) || e.snb == null) {
      malformed++;
      console.warn('[se-borlange-kurbit] skipping event ' + i + ' with unrecognized status or network');
      continue;
    }
    if (!networks(e.snb).includes('BE')) continue;
    if (status === 'ended' || e.restored === true || e.ended === true) continue;

    const category = text(e.category ?? e.categoryName ?? e.networkType ?? e.utility ?? e.domain ?? e.service);
    if (category && !ELECTRIC.test(category) && NON_ELECTRIC.test(category)) continue;
    const cause = text(e.cause) ?? text(e.description) ?? text(e.message);
    if (!category && cause && /bredband|fiberavbrott|stadsnät|fjärrvärme|vattenläcka|avlopp/i.test(cause) &&
        !/elavbrott|strömavbrott|elnät/i.test(cause)) continue;

    const start = swedishTime(e.start ?? e.startDate ?? e.startTime);
    const end = swedishTime(e.end ?? e.endDate ?? e.endTime);
    const rawType = (text(e.type) ?? '').toLowerCase();
    const pending = status === 'pending';
    const type = rawType === 'planned' || pending ? 'planned' : rawType === 'unplanned' ? 'unplanned' : 'unknown';
    if (type === 'planned' && past(end, now)) continue;

    let geometry = swedishGeometry(e.outlines ?? null);
    const points = swedishGeometry(e.points ?? null);
    if (points.location) {
      geometry = { location: points.location, polygon: geometry.polygon ?? points.polygon };
    }
    if (!geometry.location) geometry = swedishGeometry(e.geometry ?? e.geoCoordinates ?? e.location ?? null);

    const id = text(e.id ?? e.eventId ?? e.event_id) ??
      stableHash(JSON.stringify([e.start ?? null, e.cause ?? null, e.type ?? null, points.location, geometry.polygon?.coordinates[0]?.[0] ?? null]));
    if (out.has(id)) continue;
    out.set(id, makeSwedishOutage(META, now, {
      id,
      type,
      municipality: 'Borlänge',
      area: text(e.name ?? e.area ?? e.location_name) ?? cause?.slice(0, 240) ?? null,
      customers: count(e.affectedCount ?? e.affected_customers ?? e.affectedCustomers ?? e.customers ?? e.customerCount),
      cause,
      status: pending ? 'Planerad' : 'Pågående',
      start,
      end,
      updated,
      geometry,
      fallback: { lat: 60.4858, lng: 15.4371 },
      metadata: { source_status: status, source_type: rawType || null, snb: 'BE' },
    }));
  }
  if (data.events.length > 0 && malformed === data.events.length) {
    throw new Error('Borlänge Energi / Kurbit events do not match the expected schema');
  }
  return swedishResult([...out.values()], updated);
}

export class SeBorlangeKurbitAdapter implements OutageAdapter {
  readonly meta = META;
  async fetch(): Promise<AdapterExtractResult> {
    const now = new Date().toISOString();
    return normalizeBorlangeKurbit(await fetchJson(BORLANGE_KURBIT_URL, SWEDISH_FETCH), now);
  }
}
