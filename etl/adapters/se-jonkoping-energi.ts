/**
 * Jönköping Energi (Sweden), official operational information.
 * https://api.jonkopingenergi.se/operationalinfoservice/v1/operationalinfo/operationalinfos
 * Returns { planned, ongoing, historical }. Only electricity from ongoing and
 * planned is used. The site uses categoryName "Elnät" for electricity.
 * The feed publishes text notices without coordinates or customer counts;
 * notices are placed at the Jönköping city centre as an approximation.
 */
import type { AdapterExtractResult, AdapterMetadata, NormalizedOutage, OutageAdapter } from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import { stableHash } from '../utils/normalize.ts';
import { count, makeSwedishOutage, obj, past, SWEDISH_FETCH, swedishGeometry, swedishResult, swedishTime, text } from '../utils/se-outages.ts';

export const JONKOPING_URL = 'https://api.jonkopingenergi.se/operationalinfoservice/v1/operationalinfo/operationalinfos';

const META: AdapterMetadata = {
  utility_id: 'se-jonkoping-energi',
  utility_name: 'Jönköping Energi',
  country: 'SE',
  region: 'SE-F',
  source_platform: 'jonkoping-energi-json',
  bbox: [57.35, 13.7, 58.0, 14.75],
};

function isElectricity(category: unknown): boolean {
  const c = (text(category) ?? '').toLowerCase();
  return ['elnät', 'el', 'elavbrott', 'elektricitet', 'electricity', 'el distribution', 'eldistribution', 'ström', 'el och elnät'].includes(c);
}

export function normalizeJonkoping(raw: unknown, now: string): NormalizedOutage[] {
  const data = obj(raw);
  if (!data || (data.planned == null && data.ongoing == null)) {
    throw new Error('Jönköping Energi returned no planned or ongoing list');
  }
  const out = new Map<string, NormalizedOutage>();
  for (const key of ['ongoing', 'planned'] as const) {
    const rows = data[key];
    if (rows == null) continue;
    if (!Array.isArray(rows)) throw new Error('Jönköping Energi ' + key + ' is not a list');
    for (const item of rows) {
      const r = obj(item);
      if (!r || !isElectricity(r.categoryName)) continue;
      if (r.showOnExternalPortal === false) continue;
      const heading = text(r.heading);
      const body = text(r.body);
      const status = text(r.status);
      if (/^(klart|åtgärdat|avslutat|inställt|återställt)\b/i.test(heading ?? '') ||
          /^(klart|åtgärdat|avslutat|inställt|historical|resolved|ended|cancelled|canceled|completed)$/i.test(status ?? '')) continue;
      const start = swedishTime(r.startDateTime);
      const end = swedishTime(r.endDateTime);
      // Ongoing notices remain active until the utility moves them out of that list,
      // but a planned notice is dropped once its end has passed.
      const planned = key === 'planned';
      if (planned && past(end, now)) continue;
      if (!planned && past(end, now) && /klart\s*-\s*\d{4}-\d{2}-\d{2}/i.test(body ?? '')) continue;
      const id = text(r.id) ?? stableHash([heading, body, start].join('|'));
      if (out.has(id)) continue;
      out.set(id, makeSwedishOutage(META, now, {
        id,
        type: planned ? 'planned' : 'unplanned',
        municipality: 'Jönköping',
        area: heading ?? body?.slice(0, 240) ?? null,
        customers: count(r.affectedCount ?? r.affectedCustomers),
        cause: body ?? heading,
        status: planned ? 'Planerad' : 'Pågående',
        start,
        end,
        updated: swedishTime(r.publishDateTime) ?? now,
        geometry: swedishGeometry(r.geoCoordinates ?? r.geometry ?? r.location ?? null),
        fallback: { lat: 57.7826, lng: 14.1618 },
        metadata: { heading, category: text(r.categoryName), source_list: key },
      }));
    }
  }
  return [...out.values()];
}

export class SeJonkopingEnergiAdapter implements OutageAdapter {
  readonly meta = META;
  async fetch(): Promise<AdapterExtractResult> {
    const now = new Date().toISOString();
    return swedishResult(normalizeJonkoping(await fetchJson(JONKOPING_URL, SWEDISH_FETCH), now), now);
  }
}
