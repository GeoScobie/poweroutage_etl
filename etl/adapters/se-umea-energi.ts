/**
 * Umeå Energi (Västerbotten, Sweden).
 * Official feed used by https://driftinfo.umeaenergi.se/.
 *
 * Enums verified in that site's frontend:
 *   domain: 0 electricity, 1 network/broadband, 2 heating, 3 cooling
 *   type:   0 planned, 1 disturbance
 *   state:  0 resolved, 1 active, 2 planned, 10 new (hidden by the site)
 * Timestamps without an offset are Europe/Stockholm local time.
 */
import type { AdapterExtractResult, AdapterMetadata, NormalizedOutage, OutageAdapter } from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { count, makeSwedishOutage, obj, past, SWEDISH_FETCH, swedishGeometry, swedishResult, swedishTime, text } from '../utils/se-outages.ts';

export const UMEA_URL = 'https://uewebstorage.blob.core.windows.net/disturbance-data-prod/disturbances.json';

const META: AdapterMetadata = {
  utility_id: 'se-umea-energi',
  utility_name: 'Umeå Energi',
  country: 'SE',
  region: 'SE-AC',
  source_platform: 'umea-energi-json',
  bbox: [63.4, 19.3, 64.5, 21.0],
};

export function normalizeUmea(raw: unknown, now: string): NormalizedOutage[] {
  const wrapper = Array.isArray(raw) ? null : obj(raw);
  const rows = Array.isArray(raw) ? raw : wrapper?.disturbances;
  if (!Array.isArray(rows)) throw new Error('Umeå Energi returned no disturbance list');
  const out = new Map<string, NormalizedOutage>();
  for (const item of rows) {
    const r = obj(item);
    if (!r || r.domain !== 0) continue;
    if (r.state !== 1 && r.state !== 2) continue;
    if (r.type !== 0 && r.type !== 1) continue;
    const start = swedishTime(r.startDate);
    const end = swedishTime(r.endDate);
    if (past(end, now)) continue;

    const message = text(r.message);
    const title = text(r.title);
    // Some manually entered broadband notices are tagged with the electricity domain.
    if (message && /påverkar\s+(?:samtliga\s+)?(?:dina\s+|era\s+)?bredbandstjänster/i.test(message) &&
        !/elavbrott|strömavbrott|elnät/i.test(message)) continue;

    const id = text(r.id) ?? text(r.disturbanceNumber);
    if (!id || out.has(id)) continue;
    const planned = r.type === 0;
    out.set(id, makeSwedishOutage(META, now, {
      id,
      type: planned || r.state === 2 ? 'planned' : 'unplanned',
      municipality: 'Umeå',
      area: title ?? message?.slice(0, 240) ?? null,
      customers: count(r.affectedCount),
      cause: message ?? title,
      status: r.state === 1 ? 'Pågående' : 'Planerad',
      start,
      end,
      geometry: swedishGeometry(r.geoCoordinates),
      metadata: { disturbance_number: text(r.disturbanceNumber), source_state: r.state },
    }));
  }
  return [...out.values()];
}

export class SeUmeaEnergiAdapter implements OutageAdapter {
  readonly meta = META;
  async fetch(): Promise<AdapterExtractResult> {
    const now = new Date().toISOString();
    return swedishResult(normalizeUmea(await fetchJson(UMEA_URL, SWEDISH_FETCH), now), now);
  }
}
