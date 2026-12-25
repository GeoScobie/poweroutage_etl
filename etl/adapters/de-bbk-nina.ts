/**
 * Federal BBK NINA (MoWaS / KATWARN / BIWAPP) Civil Power-Outage Alerts Adapter (Germany)
 *
 * Official German Federal Office of Civil Protection and Disaster Assistance (BBK)
 * open OAS3 REST API (https://warnung.bund.de/api31):
 *   - /mowas/mapData.json
 *   - /katwarn/mapData.json
 *   - /biwapp/mapData.json
 *   - /warnings/{id}.json (CAP metadata + 12-digit ARS region codes)
 *   - /warnings/{id}.geojson (exact WGS84 alert polygon)
 *
 * Strictly filters to real power-outage civil-defense alerts (e.g., Stromausfall,
 * Energieversorgung, Blackout) — fires only for major/prolonged grid emergencies,
 * never routine LV faults or non-power alerts (drinking water, flood, fire, weather).
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { polygonCentroid } from '../utils/geo.ts';
import { fetchJson } from '../utils/http.ts';
import { cleanText, normalizeCause } from '../utils/normalize.ts';

interface NinaMapItem {
  id?: string | null;
  version?: number | null;
  startDate?: string | null;
  expiresDate?: string | null;
  severity?: string | null;
  urgency?: string | null;
  type?: string | null;
  i18nTitle?: Record<string, string> | null;
}

interface NinaWarningDetail {
  identifier?: string;
  sent?: string;
  status?: string;
  msgType?: string;
  info?: Array<{
    language?: string;
    category?: string[];
    event?: string;
    headline?: string;
    description?: string;
    onset?: string;
    expires?: string;
    area?: Array<{
      areaDesc?: string;
      geocode?: Array<{ valueName?: string; value?: string }>;
    }>;
  }>;
}

interface NinaGeoJson {
  type?: string;
  features?: Array<{
    geometry?: {
      type?: string;
      coordinates?: unknown;
    } | null;
  }>;
}

const NINA_BASE = 'https://warnung.bund.de/api31';
const NINA_FEEDS = ['mowas', 'katwarn', 'biwapp'] as const;

const POWER_OUTAGE_RE =
  /\b(stromausfall|stromausfälle|stromausfaelle|stromversorgung|energieversorgung|blackout|stromnetz|netzstörung|netzstoerung|power\s*outage|electricity\s*outage)\b/i;

const ARS_PREFIX_TO_BUNDESLAND: Record<string, string> = {
  '01': 'DE-SH',
  '02': 'DE-HH',
  '03': 'DE-NI',
  '04': 'DE-HB',
  '05': 'DE-NW',
  '06': 'DE-HE',
  '07': 'DE-RP',
  '08': 'DE-BW',
  '09': 'DE-BY',
  '10': 'DE-SL',
  '11': 'DE-BE',
  '12': 'DE-BB',
  '13': 'DE-MV',
  '14': 'DE-SN',
  '15': 'DE-ST',
  '16': 'DE-TH',
};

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

function isoOrNull(raw: string | null | undefined): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  const d = new Date(cleaned);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function extractFirstPolygon(geojson: NinaGeoJson | null): GeoPolygon | null {
  if (!geojson || !Array.isArray(geojson.features)) return null;
  for (const f of geojson.features) {
    const geom = f?.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      return { type: 'Polygon', coordinates: geom.coordinates as number[][][] };
    }
    if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      return { type: 'Polygon', coordinates: (geom.coordinates as number[][][][])[0] };
    }
  }
  return null;
}

function resolveRegionFromArs(detail: NinaWarningDetail | null): string {
  const areas = detail?.info?.[0]?.area ?? [];
  for (const area of areas) {
    for (const g of area.geocode ?? []) {
      const val = cleanText(g.value);
      if (val && /^\d{2}/.test(val)) {
        const mapped = ARS_PREFIX_TO_BUNDESLAND[val.slice(0, 2)];
        if (mapped) return mapped;
      }
    }
  }
  return 'DE-ALL';
}

export class DeBbkNinaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'de-bbk-nina',
    utility_name: 'BBK NINA / MoWaS Civil Power Alerts (Germany)',
    country: 'DE',
    region: 'DE-ALL',
    source_platform: 'bbk-nina-oas3',
    bbox: [47.2, 5.8, 55.1, 15.1],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const lists = await Promise.all(
      NINA_FEEDS.map((feed) =>
        fetchJson<NinaMapItem[]>(`${NINA_BASE}/${feed}/mapData.json`, {
          timeoutMs: 12_000,
          headers: { Accept: 'application/json' },
        })
      )
    );

    const candidates = new Map<string, NinaMapItem>();
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const id = cleanText(item.id);
        if (!id || candidates.has(id)) continue;
        const type = cleanText(item.type)?.toLowerCase();
        if (type === 'cancel' || type === 'test') continue;

        const titleText = Object.values(item.i18nTitle ?? {}).join(' ');
        if (!POWER_OUTAGE_RE.test(titleText)) continue;
        candidates.set(id, item);
      }
    }

    const outages: NormalizedOutage[] = [];
    for (const [warnId, item] of candidates.entries()) {
      const [detail, geojson] = await Promise.all([
        fetchJson<NinaWarningDetail>(`${NINA_BASE}/warnings/${encodeURIComponent(warnId)}.json`, {
          timeoutMs: 10_000,
        }).catch(() => null),
        fetchJson<NinaGeoJson>(`${NINA_BASE}/warnings/${encodeURIComponent(warnId)}.geojson`, {
          timeoutMs: 10_000,
        }).catch(() => null),
      ]);

      if (detail?.status && detail.status !== 'Actual') continue;
      if (detail?.msgType === 'Cancel' || detail?.msgType === 'Test') continue;

      const polygon = extractFirstPolygon(geojson);
      const centroid: GeoPoint | null = polygon ? polygonCentroid(polygon) : null;
      if (!centroid || !isValidGermanyCoord(centroid.lat, centroid.lng)) continue;

      const infos = Array.isArray(detail?.info) ? detail!.info! : [];
      const info = infos.find((i) => cleanText(i?.language)?.toLowerCase() === 'de') ?? infos[0];
      const infoEn = infos.find((i) => cleanText(i?.language)?.toLowerCase().startsWith('en'));
      const headline =
        cleanText(info?.headline) ??
        cleanText(item.i18nTitle?.de) ??
        cleanText(item.i18nTitle?.en) ??
        'Civil protection power outage alert';
      const areaDesc = cleanText(info?.area?.[0]?.areaDesc);
      const region = resolveRegionFromArs(detail);

      // Verbatim German strings for /de/ SEO pages
      const titleDe =
        cleanText(info?.headline) ?? cleanText(item.i18nTitle?.de) ?? cleanText(info?.event);
      const descriptionDe = cleanText(info?.description);
      // Official English headline from BBK when published; otherwise translated in the pipeline.
      const officialEn = cleanText(infoEn?.headline) ?? cleanText(item.i18nTitle?.en);
      const titleEn = officialEn && officialEn !== titleDe ? officialEn : null;

      outages.push({
        id: `${this.meta.utility_id}:${warnId}`,
        source_outage_id: warnId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region,
        municipality: areaDesc,
        area: cleanText(info?.event),
        outage_type: 'unplanned',
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: normalizeCause(headline, 'unplanned'),
        cause_raw: headline,
        crew_status: 'unknown',
        crew_status_raw: cleanText(item.severity),
        start_time: isoOrNull(info?.onset ?? item.startDate ?? detail?.sent),
        etr: isoOrNull(info?.expires ?? item.expiresDate),
        source_updated_at: isoOrNull(detail?.sent ?? item.startDate) ?? ingestedAt,
        ingested_at: ingestedAt,
        location: centroid,
        polygon,
        ...(titleDe
          ? {
              title_de: titleDe,
              description_de: descriptionDe,
              area_de: areaDesc,
              ...(titleEn ? { title_en: titleEn } : {}),
            }
          : {}),
      });
    }

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
