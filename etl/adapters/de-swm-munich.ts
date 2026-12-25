/**
 * SWM Infrastruktur GmbH & Co. KG (Stadtwerke München — Bavaria) Live Outage Adapter
 *
 * Direct first-party REST API used by https://stoerungen.apps.swm.de/:
 *   GET https://stoerungen.apps.swm.de/api/versorgungsunterbrechungen?status=IN_BEARBEITUNG&status=GEPLANT
 *
 * Important quirks verified directly against SWM's live payload & SPA bundle:
 *   1. Multi-utility feed (sparte: "STROM" | "GAS" | "WASSER" | "FERNWAERME") — strictly filtered to "STROM".
 *   2. Coordinates are ETRS89 / UTM Zone 32N (EPSG:25832) in meters with SWAPPED property names:
 *      `rec.lat` = UTM32N Easting (~686,000–698,000 m), `rec.lng` = UTM32N Northing (~5,325,000–5,350,000 m).
 *   3. Timestamps (`ereignisBeginn`, `ereignisEnde`) are Europe/Berlin local time without an offset.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

interface SwmOutage {
  id?: number | string | null;
  nameExtern?: string | null;
  ereignisBeginn?: string | null;
  ereignisEnde?: string | null;
  unterbrechungsgrund?: string | null;
  typ?: string | null;
  sparte?: string | null;
  status?: string | null;
  lng?: number | string | null;
  lat?: number | string | null;
  radius?: number | null;
  besonderheit?: string | null;
  stadtbezirk?: string | null;
}

const SWM_API_URL =
  'https://stoerungen.apps.swm.de/api/versorgungsunterbrechungen?status=IN_BEARBEITUNG&status=GEPLANT';

/**
 * Convert ETRS89 / UTM Zone 32N (EPSG:25832, GRS80/WGS84) Easting/Northing in meters
 * to WGS84 latitude/longitude in decimal degrees.
 */
function utm32nToWgs84(easting: number, northing: number): GeoPoint {
  const a = 6378137.0;
  const f = 1 / 298.257222101; // GRS80 (matches WGS84 to <1 mm)
  const k0 = 0.9996;
  const e2 = 2 * f - f * f;
  const ePrime2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

  const x = easting - 500000.0;
  const y = northing;

  const M = y / k0;
  const mu =
    M / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));

  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * Math.pow(e1, 3)) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * Math.pow(e1, 4)) / 32) * Math.sin(4 * mu) +
    ((151 * Math.pow(e1, 3)) / 96) * Math.sin(6 * mu) +
    ((1097 * Math.pow(e1, 4)) / 512) * Math.sin(8 * mu);

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const N1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
  const T1 = tanPhi1 * tanPhi1;
  const C1 = ePrime2 * cosPhi1 * cosPhi1;
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
  const D = x / (N1 * k0);

  const latRad =
    phi1 -
    ((N1 * tanPhi1) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ePrime2) * Math.pow(D, 4)) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ePrime2 - 3 * C1 * C1) *
          Math.pow(D, 6)) /
          720);

  const lon0Rad = (9 * Math.PI) / 180; // Central meridian for UTM Zone 32N = 9°E
  const lonRad =
    lon0Rad +
    (D -
      ((1 + 2 * T1 + C1) * Math.pow(D, 3)) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ePrime2 + 24 * T1 * T1) *
        Math.pow(D, 5)) /
        120) /
      cosPhi1;

  return {
    lat: Number(((latRad * 180) / Math.PI).toFixed(6)),
    lng: Number(((lonRad * 180) / Math.PI).toFixed(6)),
  };
}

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

function decodeSwmLocation(rawLat: number | string | null | undefined, rawLng: number | string | null | undefined): GeoPoint | null {
  const a = Number(rawLat);
  const b = Number(rawLng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;

  // Case 1: Standard SWM EPSG:25832 payload where rec.lat = Easting (~600k-800k) and rec.lng = Northing (~5.2M-5.5M)
  if (a > 400_000 && a < 900_000 && b > 5_000_000 && b < 6_000_000) {
    const pt = utm32nToWgs84(a, b);
    return isValidGermanyCoord(pt.lat, pt.lng) ? pt : null;
  }
  // Case 2: Unswapped EPSG:25832 (rec.lng = Easting, rec.lat = Northing)
  if (b > 400_000 && b < 900_000 && a > 5_000_000 && a < 6_000_000) {
    const pt = utm32nToWgs84(b, a);
    return isValidGermanyCoord(pt.lat, pt.lng) ? pt : null;
  }
  // Case 3: Direct WGS84 fallback if SWM ever changes output CRS
  if (isValidGermanyCoord(a, b)) {
    return { lat: Number(a.toFixed(6)), lng: Number(b.toFixed(6)) };
  }
  return null;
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

function mapSwmCause(code: string | null | undefined, nameExtern: string | null | undefined): string | null {
  const c = cleanText(code)?.toUpperCase();
  if (c === 'TECHDEF') return 'Technical defect (Technischer Defekt)';
  if (c === 'BAU' || c === 'BAUMASSNAHME') return 'Scheduled grid work (Baumaßnahme)';
  if (c === 'FREMD' || c === 'FREMDEINWIRKUNG') return 'Third-party damage (Fremdeinwirkung)';
  if (c === 'WETTER' || c === 'UNWETTER') return 'Severe weather (Unwetter)';
  return cleanText(nameExtern) ?? c ?? null;
}

export class DeSwmMunichAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'de-swm-munich',
    utility_name: 'SWM Infrastruktur (Munich)',
    country: 'DE',
    region: 'DE-BY',
    source_platform: 'swm-stoerungen-json',
    bbox: [48.03, 11.34, 48.27, 11.78],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchJson<SwmOutage[]>(SWM_API_URL, {
      timeoutMs: 15_000,
      headers: { Accept: 'application/json' },
    });
    if (!Array.isArray(raw)) {
      throw new Error('SWM Munich versorgungsunterbrechungen did not return an array');
    }

    const dedup = new Map<string, NormalizedOutage>();
    for (const rec of raw) {
      // Strictly electricity only (exclude GAS, WASSER, FERNWAERME) and active/planned only
      if (cleanText(rec.sparte)?.toUpperCase() !== 'STROM') continue;
      const status = cleanText(rec.status)?.toUpperCase();
      if (status === 'ERLEDIGT') continue;

      const ref =
        rec.id !== null && rec.id !== undefined ? String(rec.id) : stableHash(JSON.stringify(rec));
      const id = `${this.meta.utility_id}:${ref}`;
      if (dedup.has(id)) continue;

      const location = decodeSwmLocation(rec.lat, rec.lng);
      if (!location) continue;

      const typ = cleanText(rec.typ)?.toUpperCase();
      const outageType: OutageType =
        typ === 'GEPLANT' || status === 'GEPLANT' ? 'planned' : 'unplanned';

      const district = cleanText(rec.stadtbezirk);
      const isOutsideMunich = district?.startsWith('99 -') ?? false;
      const causeRaw = mapSwmCause(rec.unterbrechungsgrund, rec.nameExtern);
      const crewStatusRaw = status === 'IN_BEARBEITUNG' ? 'In Bearbeitung (Crew working)' : (status ?? null);

      // Verbatim German strings for /de/ SEO pages
      const titleDe =
        cleanText(rec.nameExtern) ??
        (outageType === 'planned' ? 'Geplante Unterbrechung' : 'Ausfall im Stromnetz');
      const grund = cleanText(rec.unterbrechungsgrund)?.toUpperCase();
      const grundDe =
        grund === 'TECHDEF'
          ? 'Technischer Defekt'
          : grund === 'BAU' || grund === 'BAUMASSNAHME'
            ? 'Baumaßnahme'
            : grund === 'FREMD' || grund === 'FREMDEINWIRKUNG'
              ? 'Fremdeinwirkung'
              : grund === 'WETTER' || grund === 'UNWETTER'
                ? 'Unwetter'
                : cleanText(rec.unterbrechungsgrund);
      const besonderheit = cleanText(rec.besonderheit);
      // Prefer SWM's free-text notice; otherwise the official German label of the cause code.
      const descriptionDe = besonderheit ?? grundDe ?? null;

      dedup.set(id, {
        id,
        source_outage_id: ref,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: isOutsideMunich ? 'München Umland' : 'München',
        area: district,
        outage_type: outageType,
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status:
          status === 'IN_BEARBEITUNG' ? 'on_site' : normalizeCrewStatus(crewStatusRaw),
        crew_status_raw: crewStatusRaw,
        start_time: berlinIso(rec.ereignisBeginn),
        etr: berlinIso(rec.ereignisEnde),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        title_de: titleDe,
        description_de: descriptionDe,
        area_de: district,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: 950_000,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
