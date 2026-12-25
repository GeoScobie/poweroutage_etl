/**
 * Netze BW GmbH (Germany — Baden-Württemberg) Live Outage Adapter
 *
 * Covers Baden-Württemberg's largest electricity DSO (~2.4M customers).
 * Direct first-party REST API used by https://www.netze-bw.de/stoerungsmeldung
 * (configured publicly via https://api.netze-bw.de/appscatalog/v2/apps/STM/?client=netzebw):
 *   GET https://api.netze-bw.de/grid-outage/stmservice/v1/outages
 *
 * Filters strictly to active electricity outages (division === 'POWER' and no end timestamp),
 * excluding gas incidents and resolved outages.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  stableHash,
} from '../utils/normalize.ts';

interface NetzeBwLocation {
  lat?: number | string | null;
  lng?: number | string | null;
  postalCode?: string | null;
  city?: string | null;
  street?: string | null;
}

interface NetzeBwOutage {
  id?: string | number | null;
  division?: string | null;
  type?: string | null;
  start?: string | null;
  end?: string | null;
  estimatedEnd?: string | null;
  cause?: string | null;
  reason?: string | null;
  status?: string | null;
  affectedCustomers?: number | string | null;
  locations?: NetzeBwLocation[] | null;
}

const NETZE_BW_OUTAGES_URL = 'https://api.netze-bw.de/grid-outage/stmservice/v1/outages';
/** Public frontend subscription key published in Netze BW's open STM appscatalog config. */
const NETZE_BW_STM_KEY = '4f55f9e0061d4852b7e1fd2b50279911';

function isValidGermanyCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 47.2 &&
    lat <= 55.1 &&
    lng >= 5.8 &&
    lng <= 15.1
  );
}

function berlinIso(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(cleaned)) {
    const d = new Date(cleaned);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return localDateTimeToIsoUtc(cleaned.replace('T', ' '), 'Europe/Berlin');
}

export class DeNetzeBwAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'de-netze-bw',
    utility_name: 'Netze BW (Baden-Württemberg)',
    country: 'DE',
    region: 'DE-BW',
    source_platform: 'netze-bw-stm-api',
    bbox: [47.53, 7.51, 49.79, 10.49],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<NetzeBwOutage[]>(NETZE_BW_OUTAGES_URL, {
      timeoutMs: 15_000,
      headers: {
        'Ocp-Apim-Subscription-Key': NETZE_BW_STM_KEY,
        Accept: 'application/json',
      },
    });
    if (!Array.isArray(raw)) {
      throw new Error('Netze BW stmservice/v1/outages did not return an array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const rec of raw) {
      // Strictly electricity only (exclude GAS) and active only (exclude resolved outages with end timestamp)
      const division = cleanText(rec.division)?.toUpperCase();
      if (division && division !== 'POWER' && division !== 'STROM' && division !== 'ELECTRICITY') {
        continue;
      }
      if (cleanText(rec.end)) continue;

      const ref =
        rec.id !== null && rec.id !== undefined ? String(rec.id) : stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const locs = Array.isArray(rec.locations) ? rec.locations : [];
      const validPoints: GeoPoint[] = [];
      const cities = new Set<string>();
      const areas = new Set<string>();

      for (const loc of locs) {
        const lat = Number(loc.lat);
        const lng = Number(loc.lng);
        if (isValidGermanyCoord(lat, lng)) {
          validPoints.push({ lat, lng });
        }
        const city = cleanText(loc.city);
        if (city) cities.add(city);
        const areaPart = [cleanText(loc.postalCode), cleanText(loc.street)].filter(Boolean).join(' ');
        if (areaPart) areas.add(areaPart);
      }

      if (validPoints.length === 0) continue;

      const avgLat = validPoints.reduce((s, p) => s + p.lat, 0) / validPoints.length;
      const avgLng = validPoints.reduce((s, p) => s + p.lng, 0) / validPoints.length;
      const location: GeoPoint = {
        lat: Number(avgLat.toFixed(6)),
        lng: Number(avgLng.toFixed(6)),
      };

      const custNum =
        typeof rec.affectedCustomers === 'number' && Number.isFinite(rec.affectedCustomers)
          ? Math.round(rec.affectedCustomers)
          : typeof rec.affectedCustomers === 'string' && /^\d+$/.test(rec.affectedCustomers.trim())
            ? Math.round(Number(rec.affectedCustomers.trim()))
            : null;

      const voltageTag = cleanText(rec.type);
      // Verbatim German strings for /de/ SEO pages. Netze BW's official list labels POWER incidents "Stromstörung".
      const reasonDe = cleanText(rec.reason);
      const statusDe = cleanText(rec.status)?.toUpperCase();
      const statusTextDe =
        statusDe === 'OPEN'
          ? 'Störung bekannt, wir arbeiten bereits an der Behebung.'
          : statusDe === 'CLOSED'
            ? 'Störung wurde bereits behoben.'
            : null;
      const cityList = cities.size ? Array.from(cities).slice(0, 5).join(', ') : null;
      const causeRaw =
        cleanText(rec.reason) ??
        cleanText(rec.cause) ??
        (voltageTag === 'MSP'
          ? 'Medium-voltage grid fault (Mittelspannung)'
          : voltageTag === 'NSP'
            ? 'Low-voltage grid fault (Niederspannung)'
            : null);

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: cities.size ? Array.from(cities).slice(0, 5).join(', ') : null,
        area: areas.size ? Array.from(areas).slice(0, 5).join('; ') : null,
        outage_type: 'unplanned',
        customers_affected: custNum,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, 'unplanned'),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: cleanText(rec.status),
        start_time: berlinIso(rec.start),
        etr: berlinIso(rec.estimatedEnd),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        title_de: 'Stromstörung',
        description_de: reasonDe ?? statusTextDe,
        area_de: cityList,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: 2_400_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
