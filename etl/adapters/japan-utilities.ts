/**
 * Japan Regional Electric Power T&D Utility Adapters
 *
 * Implements live official feeds for all 7 globally reachable regional T&D utilities in Japan:
 *   1. Hokkaido Electric Power Network (HEPCO / ほくでんネットワーク) — JP-HK
 *   2. Tohoku Electric Power Network (東北電力ネットワーク) — JP-TH (native 3-tier JSON)
 *   3. Hokuriku Electric Power T&D (北陸電力送配電 / Rikuden) — JP-HR
 *   4. Kansai Electric Power T&D (関西電力送配電 / KEPCO) — JP-KS (native English JSON)
 *   5. Chugoku Electric Power Network (中国電力ネットワーク / Energia) — JP-CG
 *   6. Shikoku Electric Power T&D (四国電力送配電 / Yonden) — JP-SK (native TopoJSON polygons)
 *   7. Kyushu Electric Power T&D (九州電力送配電 / Kyuden) — JP-KY (native 3-tier XML)
 *
 * Note: TEPCO PG (Kanto), Chubu EPCO PG (Chubu), and Okinawa EPCO (Okiden) enforce
 * Japan-only IP geo-blocks (HTTP 403 from outside Japan) and are documented transparently
 * in INTERNATIONAL_COVERAGE known_gaps.
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import {
  fetchJson,
  fetchText,
  fetchViaCurl,
  getJapanEgressProxyUrl,
  mapWithConcurrency,
  shouldProxyAllJapan,
} from '../utils/http.ts';
import {
  classifyJapanCause,
  classifyJapanCrewStatus,
  decodeTopoJsonPolygon,
  formatJapanMunicipality,
  lookupJapanCityGeo,
  lookupJapanPrefecture,
  parseJapanCount,
  parseJapanDateTime,
  type TopoJsonDocument,
} from '../utils/japan.ts';
import { cleanText, stableHash } from '../utils/normalize.ts';

const JP_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'ja,ja-JP;q=0.9',
};

function getOptionalJpProxy(): string | null {
  return shouldProxyAllJapan() ? getJapanEgressProxyUrl() : null;
}

function requireJpProxy(utilityName: string): string {
  const proxy = getJapanEgressProxyUrl();
  if (!proxy) {
    throw new Error(
      `${utilityName} requires JAPAN_EGRESS_PROXY_URL (Japan IP egress proxy) because the official portal blocks non-Japan IPs with HTTP 403.`
    );
  }
  return proxy;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildCountyAreas(
  region: string,
  outages: NormalizedOutage[]
): AdapterCountyArea[] {
  const grouped = new Map<
    string,
    { count: number; customers: number; latSum: number; lngSum: number; geoCount: number }
  >();

  for (const o of outages) {
    const name = o.municipality ?? 'Unknown Area';
    const cur = grouped.get(name) ?? {
      count: 0,
      customers: 0,
      latSum: 0,
      lngSum: 0,
      geoCount: 0,
    };
    cur.count += 1;
    cur.customers += o.customers_affected ?? 0;
    if (o.location) {
      cur.latSum += o.location.lat;
      cur.lngSum += o.location.lng;
      cur.geoCount += 1;
    }
    grouped.set(name, cur);
  }

  return Array.from(grouped.entries()).map(([name, s]) => ({
    country: 'JP',
    region,
    name,
    area_type: 'municipality',
    outages_count: s.count,
    customers_affected: s.customers,
    customers_served: null,
    location:
      s.geoCount > 0
        ? {
            lat: Number((s.latSum / s.geoCount).toFixed(6)),
            lng: Number((s.lngSum / s.geoCount).toFixed(6)),
          }
        : null,
    bbox: null,
    polygon: null,
  }));
}

// =============================================================================
// 1. TOHOKU ELECTRIC POWER NETWORK (JP-TH) — Native 3-tier JSON
// =============================================================================

interface TohokuTopJson {
  time?: string;
  total?: number;
  details?: Array<{ code: string; name: string; count: number }>;
}

interface TohokuPrefJson {
  time?: string;
  pref_code?: string;
  pref_name?: string;
  total?: number;
  details?: Array<{ code: string; name: string; count: number }>;
}

interface TohokuCityJson {
  time?: string;
  pref_code?: string;
  pref_name?: string;
  city_code?: string;
  city_name?: string;
  total?: number;
  details?: Array<{
    time?: string;
    recovery_outlook?: string;
    reason?: string;
    towns?: Array<{ name: string; count: number }>;
  }>;
}

export class JpTohokuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-tohoku',
    utility_name: 'Tohoku Electric Power Network',
    country: 'JP',
    region: 'JP-TH',
    source_platform: 'tohoku-epco-json',
    bbox: [36.8, 137.6, 41.6, 142.1],
  };

  private readonly baseUrl = 'https://nw.tohoku-epco.co.jp/teideninfo/blackout';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const top = await fetchJson<TohokuTopJson>(`${this.baseUrl}/top.json`, {
      headers: JP_HEADERS,
      timeoutMs: 12_000,
      proxyUrl,
    });
    if (!top) throw new Error('Empty response from Tohoku top.json');

    const updatedAt = parseJapanDateTime(top.time) ?? ingestedAt;
    const totalReported = typeof top.total === 'number' ? top.total : 0;
    const activePrefs = (top.details ?? []).filter((d) => (d.count ?? 0) > 0);

    const outages: NormalizedOutage[] = [];

    if (activePrefs.length > 0) {
      const prefPayloads = await mapWithConcurrency(activePrefs, 4, async (pref) => {
        const data = await fetchJson<TohokuPrefJson>(`${this.baseUrl}/${pref.code}.json`, {
          headers: JP_HEADERS,
          timeoutMs: 10_000,
          allow404: true,
        });
        return { pref, data };
      });

      const activeCities: Array<{
        prefCode: string;
        prefName: string;
        cityCode: string;
        cityName: string;
        count: number;
      }> = [];

      for (const { pref, data } of prefPayloads) {
        const cities = (data?.details ?? []).filter((c) => (c.count ?? 0) > 0);
        if (cities.length === 0) {
          // Fallback to prefecture-level incident if city breakdown unavailable
          const prefInfo = lookupJapanPrefecture(pref.code);
          const sourceId = stableHash(`tohoku|pref|${pref.code}`);
          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: 'JP',
            region: this.meta.region,
            municipality: prefInfo ? prefInfo.nameEn : pref.name,
            area: pref.name,
            outage_type: 'unplanned',
            customers_affected: pref.count,
            customers_affected_masked: false,
            cause_category: 'unknown',
            cause_raw: null,
            crew_status: 'unknown',
            crew_status_raw: null,
            start_time: null,
            etr: null,
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: prefInfo?.location ?? { lat: 38.2688, lng: 140.8721 },
            polygon: null,
          });
          continue;
        }
        for (const city of cities) {
          activeCities.push({
            prefCode: pref.code,
            prefName: pref.name,
            cityCode: city.code,
            cityName: city.name,
            count: city.count,
          });
        }
      }

      const cityPayloads = await mapWithConcurrency(activeCities, 5, async (city) => {
        const data = await fetchJson<TohokuCityJson>(`${this.baseUrl}/${city.cityCode}.json`, {
          headers: JP_HEADERS,
          timeoutMs: 10_000,
          allow404: true,
        });
        return { city, data };
      });

      for (const { city, data } of cityPayloads) {
        const prefInfo = lookupJapanPrefecture(city.prefCode);
        const geo = lookupJapanCityGeo(city.cityName, prefInfo);
        const municipality = formatJapanMunicipality(city.cityName, prefInfo);
        const details = data?.details ?? [];

        if (details.length === 0) {
          const sourceId = stableHash(`tohoku|${city.cityCode}`);
          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: 'JP',
            region: this.meta.region,
            municipality,
            area: city.cityName,
            outage_type: 'unplanned',
            customers_affected: city.count,
            customers_affected_masked: false,
            cause_category: 'unknown',
            cause_raw: null,
            crew_status: 'unknown',
            crew_status_raw: null,
            start_time: null,
            etr: null,
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: geo.location,
            polygon: null,
          });
          continue;
        }

        details.forEach((detail, idx) => {
          const townNames = (detail.towns ?? []).map((t) => t.name).filter(Boolean);
          const townSum = (detail.towns ?? []).reduce((acc, t) => acc + (t.count ?? 0), 0);
          const custCount = details.length === 1 ? city.count : townSum || city.count;
          const cause = classifyJapanCause(detail.reason);
          const crew = classifyJapanCrewStatus(detail.recovery_outlook);
          const sourceId = stableHash(
            `tohoku|${city.cityCode}|${detail.time ?? idx}|${townNames.join(',')}`
          );

          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: 'JP',
            region: this.meta.region,
            municipality,
            area: townNames.length > 0 ? townNames.join(', ') : city.cityName,
            outage_type: cause.category === 'planned_maintenance' ? 'planned' : 'unplanned',
            customers_affected: custCount,
            customers_affected_masked: false,
            cause_category: cause.category,
            cause_raw: cause.label,
            crew_status: crew,
            crew_status_raw: cleanText(detail.recovery_outlook),
            start_time: parseJapanDateTime(detail.time),
            etr: parseJapanDateTime(detail.recovery_outlook),
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: geo.location,
            polygon: null,
          });
        });
      }
    }

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalReported,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 2. SHIKOKU ELECTRIC POWER T&D / YONDEN (JP-SK) — Native TopoJSON Polygons
// =============================================================================

export class JpShikokuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-shikoku',
    utility_name: 'Shikoku Electric Power T&D (Yonden)',
    country: 'JP',
    region: 'JP-SK',
    source_platform: 'yonden-topojson',
    bbox: [32.7, 132.0, 34.6, 134.8],
  };

  private readonly topoUrl = 'https://teidenchizushikoku.com/TEIDENINFOTOPOJSON.topojson';
  private readonly portalUrl = 'https://www.yonden.co.jp/nw/teiden-info/';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const topo = await fetchJson<TopoJsonDocument>(this.topoUrl, {
      headers: JP_HEADERS,
      timeoutMs: 12_000,
      allow404: true,
      proxyUrl,
    });

    const outages: NormalizedOutage[] = [];

    if (topo && topo.type === 'Topology' && topo.objects) {
      const obj = Object.values(topo.objects)[0];
      const geoms = obj?.geometries ?? [];

      for (const geom of geoms) {
        const props = geom.properties ?? {};
        const prefCode = String(props.PREF ?? '').padStart(2, '0');
        const prefInfo =
          lookupJapanPrefecture(prefCode) ??
          lookupJapanPrefecture(String(props.PREF_NAME ?? ''));
        const cityJa = cleanText(String(props.CITY_NAME ?? ''));
        const townJa = cleanText(String(props.S_NAME ?? ''));
        const { count, masked } = parseJapanCount(
          props.TEIDENKOSU !== undefined ? String(props.TEIDENKOSU) : null
        );
        const startTime = parseJapanDateTime(String(props.TEIDENSTARTDT ?? ''));
        const cause = classifyJapanCause(String(props.GENINMSG ?? ''));
        const statusRaw = cleanText(String(props.JOKYOMSG ?? ''));
        const crew = classifyJapanCrewStatus(statusRaw);

        const decoded = decodeTopoJsonPolygon(topo, geom);
        const xCode = Number(props.X_CODE);
        const yCode = Number(props.Y_CODE);
        const location =
          Number.isFinite(yCode) && Number.isFinite(xCode) && yCode > 20 && xCode > 120
            ? { lat: Number(yCode.toFixed(6)), lng: Number(xCode.toFixed(6)) }
            : decoded.centroid ?? lookupJapanCityGeo(cityJa, prefInfo).location;

        const keyCode = cleanText(String(props.KEY_CODE ?? '')) ?? stableHash(`${cityJa}|${townJa}|${startTime}`);
        const municipality = formatJapanMunicipality(cityJa, prefInfo);

        outages.push({
          id: `${this.meta.utility_id}:${keyCode}`,
          source_outage_id: keyCode,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality,
          area: townJa,
          outage_type: cause.category === 'planned_maintenance' ? 'planned' : 'unplanned',
          customers_affected: count,
          customers_affected_masked: masked,
          cause_category: cause.category,
          cause_raw: cause.label,
          crew_status: crew,
          crew_status_raw: statusRaw,
          start_time: startTime,
          etr: null,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon: decoded.polygon,
        });
      }
    } else {
      // Verify portal is live if TopoJSON returned 404 (no active outages)
      const html = await fetchText(this.portalUrl, {
        headers: JP_HEADERS,
        timeoutMs: 10_000,
        proxyUrl,
      });
      if (!html) throw new Error('Shikoku outage portal unreachable');
    }

    const totalOut = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 3. KANSAI ELECTRIC POWER T&D / KEPCO (JP-KS) — Official English JSON
// =============================================================================

interface KansaiAlertJson {
  datetime?: string;
  children?: Array<{
    code?: string;
    name?: string;
    number?: number | null;
    lessthan?: number;
    children?: Array<{
      code?: string;
      name?: string;
      number?: number | null;
      lessthan?: number;
      offdatetime?: string;
      repairtime?: string;
      offcause?: string;
      children?: Array<{
        code?: string;
        name?: string;
        number?: number | null;
        lessthan?: number;
      }>;
    }>;
  }>;
}

interface KansaiSokuhouJson {
  updatetime?: string;
  list?: Array<{
    datetime?: string;
    children?: Array<Record<string, { name?: string; children?: unknown[] }>>;
  }>;
}

export class JpKansaiAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-kansai',
    utility_name: 'Kansai Electric Power T&D (KEPCO)',
    country: 'JP',
    region: 'JP-KS',
    source_platform: 'kansai-td-json',
    bbox: [33.4, 134.2, 35.8, 136.5],
  };

  private readonly baseUrl = 'https://www.kansai-td.co.jp/interchange/teiden-info/en';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const [alert, sokuhou] = await Promise.all([
      fetchJson<KansaiAlertJson>(`${this.baseUrl}/alert.json`, {
        headers: JP_HEADERS,
        timeoutMs: 12_000,
        proxyUrl,
      }),
      fetchJson<KansaiSokuhouJson>(`${this.baseUrl}/sokuhou_en.json`, {
        headers: JP_HEADERS,
        timeoutMs: 10_000,
        allow404: true,
        proxyUrl,
      }),
    ]);

    if (!alert) throw new Error('Empty response from Kansai alert.json');
    const updatedAt = parseJapanDateTime(alert.datetime ?? sokuhou?.updatetime) ?? ingestedAt;

    const outages: NormalizedOutage[] = [];

    for (const pref of alert.children ?? []) {
      const prefInfo = lookupJapanPrefecture(pref.code ?? pref.name);
      const cities = pref.children ?? [];

      if (cities.length === 0 && (pref.number ?? 0) > 0) {
        const sourceId = stableHash(`kansai|pref|${pref.code ?? pref.name}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: prefInfo?.nameEn ?? cleanText(pref.name),
          area: cleanText(pref.name),
          outage_type: 'unplanned',
          customers_affected: pref.number ?? null,
          customers_affected_masked: Number(pref.lessthan) === 1,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: prefInfo?.location ?? { lat: 34.6863, lng: 135.52 },
          polygon: null,
        });
        continue;
      }

      for (const city of cities) {
        const geo = lookupJapanCityGeo(city.name, prefInfo);
        const streets = (city.children ?? []).map((s) => s.name).filter(Boolean) as string[];
        const streetSum = (city.children ?? []).reduce((acc, s) => acc + (s.number ?? 0), 0);
        const customers =
          typeof city.number === 'number'
            ? city.number
            : streetSum > 0
              ? streetSum
              : Number(city.lessthan) === 1
                ? 5
                : null;
        const cause = classifyJapanCause(city.offcause);
        const sourceId = stableHash(
          `kansai|${pref.code ?? ''}|${city.code ?? city.name ?? ''}|${city.offdatetime ?? ''}`
        );

        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: formatJapanMunicipality(city.name, prefInfo),
          area: streets.length > 0 ? streets.join(', ') : cleanText(city.name),
          outage_type: cause.category === 'planned_maintenance' ? 'planned' : 'unplanned',
          customers_affected: customers,
          customers_affected_masked: Number(city.lessthan) === 1,
          cause_category: cause.category,
          cause_raw: cause.label,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: parseJapanDateTime(city.offdatetime),
          etr: parseJapanDateTime(city.repairtime),
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: geo.location ?? { lat: 34.6863, lng: 135.52 },
          polygon: null,
        });
      }
    }

    const totalOut = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 4. KYUSHU ELECTRIC POWER T&D / KYUDEN (JP-KY) — Native 3-tier XML
// =============================================================================

function xmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? m[1].trim() : '';
}

export class JpKyushuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-kyushu',
    utility_name: 'Kyushu Electric Power T&D (Kyuden)',
    country: 'JP',
    region: 'JP-KY',
    source_platform: 'kyuden-xml',
    bbox: [28.0, 128.5, 34.0, 132.1],
  };

  private readonly xmlBase = 'https://www.kyuden.co.jp/td_teiden/xml';

  private async fetchKyudenXml(url: string, allow404 = false): Promise<string | null> {
    if (!url.startsWith(`${this.xmlBase}/`)) {
      throw new Error(`Invalid Kyuden XML URL: ${url}`);
    }
    const proxyUrl = getOptionalJpProxy();
    if (proxyUrl) {
      return fetchViaCurl(url, {
        headers: JP_HEADERS,
        timeoutMs: 12_000,
        allow404,
        proxyUrl,
      });
    }
    try {
      return await fetchText(url, {
        headers: JP_HEADERS,
        timeoutMs: 10_000,
        retries: 0,
        allow404,
      });
    } catch {
      // Akamai on kyuden.co.jp rejects Node undici TLS fingerprint with 403;
      // fall back to libcurl transport (and Japan egress proxy if configured).
      return fetchViaCurl(url, {
        headers: JP_HEADERS,
        timeoutMs: 12_000,
        allow404,
        proxyUrl: getJapanEgressProxyUrl(),
      });
    }
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const xml = await this.fetchKyudenXml(`${this.xmlBase}/00.xml`);
    if (!xml || !xml.includes('<DATA_LIST>')) {
      throw new Error('Invalid XML from Kyuden 00.xml');
    }

    const updatedAt = parseJapanDateTime(xmlTag(xml, 'RELEASE_DATE')) ?? ingestedAt;

    const activePrefs: Array<{ prefId: string; prefName: string; count: number; masked: boolean }> =
      [];
    let reportedTotal = 0;

    for (const m of xml.matchAll(/<DATA>([\s\S]*?)<\/DATA>/gi)) {
      const block = m[1];
      const prefId = xmlTag(block, 'PREF_ID');
      const prefName = xmlTag(block, 'PREF_NAME');
      const { count, masked } = parseJapanCount(xmlTag(block, 'BLACKOUT_COUNT'));
      if (prefId === '00') {
        reportedTotal = count ?? 0;
        continue;
      }
      if ((count ?? 0) > 0) {
        activePrefs.push({ prefId, prefName, count: count ?? 0, masked });
      }
    }

    const outages: NormalizedOutage[] = [];

    if (activePrefs.length > 0) {
      await mapWithConcurrency(activePrefs, 4, async (pref) => {
        const prefInfo = lookupJapanPrefecture(pref.prefId);
        const prefXml = await this.fetchKyudenXml(`${this.xmlBase}/c${pref.prefId}.xml`, true);

        const activeRegions: Array<{ regionId: string; regionName: string; count: number }> = [];
        if (prefXml) {
          for (const rm of prefXml.matchAll(/<REGION>([\s\S]*?)<\/REGION>/gi)) {
            const rb = rm[1];
            const regionId = xmlTag(rb, 'REGION_ID');
            const regionName = xmlTag(rb, 'REGION_NAME');
            const { count } = parseJapanCount(xmlTag(rb, 'BLACKOUT_COUNT'));
            if ((count ?? 0) > 0 && regionId) {
              activeRegions.push({ regionId, regionName, count: count ?? 0 });
            }
          }
        }

        let emittedForPref = 0;
        for (const reg of activeRegions) {
          const regXml = await this.fetchKyudenXml(
            `${this.xmlBase}/${pref.prefId}_${reg.regionId}.xml`,
            true
          );
          if (!regXml) continue;

          for (const cm of regXml.matchAll(/<DATA>([\s\S]*?)<\/DATA>/gi)) {
            const cb = cm[1];
            const cityId = xmlTag(cb, 'CITY_ID');
            const cityName = xmlTag(cb, 'CITY_NAME');
            const { count, masked } = parseJapanCount(xmlTag(cb, 'BLACKOUT_COUNT'));
            const restoration = cleanText(xmlTag(cb, 'RESTORATION'));
            if (!count || count <= 0) continue;

            const geo = lookupJapanCityGeo(cityName, prefInfo);
            const sourceId = stableHash(`kyuden|${pref.prefId}|${reg.regionId}|${cityId || cityName}`);
            outages.push({
              id: `${this.meta.utility_id}:${sourceId}`,
              source_outage_id: sourceId,
              utility_id: this.meta.utility_id,
              utility_name: this.meta.utility_name,
              source_platform: this.meta.source_platform,
              country: 'JP',
              region: this.meta.region,
              municipality: formatJapanMunicipality(cityName, prefInfo),
              area: cleanText(reg.regionName),
              outage_type: 'unplanned',
              customers_affected: count,
              customers_affected_masked: masked,
              cause_category: 'unknown',
              cause_raw: null,
              crew_status: classifyJapanCrewStatus(restoration),
              crew_status_raw: restoration,
              start_time: null,
              etr: parseJapanDateTime(restoration),
              source_updated_at: updatedAt,
              ingested_at: ingestedAt,
              location: geo.location,
              polygon: null,
            });
            emittedForPref += 1;
          }
        }

        if (emittedForPref === 0) {
          const sourceId = stableHash(`kyuden|pref|${pref.prefId}`);
          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: 'JP',
            region: this.meta.region,
            municipality: prefInfo?.nameEn ?? pref.prefName,
            area: pref.prefName,
            outage_type: 'unplanned',
            customers_affected: pref.count,
            customers_affected_masked: pref.masked,
            cause_category: 'unknown',
            cause_raw: null,
            crew_status: 'unknown',
            crew_status_raw: null,
            start_time: null,
            etr: null,
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: prefInfo?.location ?? { lat: 32.7898, lng: 130.7417 },
            polygon: null,
          });
        }
      });
    }

    const extractedOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: reportedTotal || extractedOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 5. HOKURIKU ELECTRIC POWER T&D / RIKUDEN (JP-HR) — Official Live HTML
// =============================================================================

export class JpHokurikuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-hokuriku',
    utility_name: 'Hokuriku Electric Power T&D (Rikuden)',
    country: 'JP',
    region: 'JP-HR',
    source_platform: 'rikuden-html',
    bbox: [35.4, 135.4, 37.6, 137.8],
  };

  private readonly nowBase = 'https://www.rikuden.co.jp/nw/teiden/f1/now';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const html = await fetchText(`${this.nowBase}/otj030.html`, {
      headers: JP_HEADERS,
      timeoutMs: 12_000,
      proxyUrl,
    });
    if (!html || !html.includes('AreaContents')) {
      throw new Error('Unexpected response from Rikuden otj030.html');
    }

    const timeMatch = html.match(/<div id="time">([^<]+)<\/div>/i);
    const updatedAt = parseJapanDateTime(timeMatch ? stripHtml(timeMatch[1]) : null) ?? ingestedAt;

    const activePrefs: Array<{ href: string; prefName: string; count: number; masked: boolean }> =
      [];

    for (const m of html.matchAll(
      /<tr[^>]*data-href="([^"]+)"[^>]*>\s*<td[^>]*class="marea"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>\s*<div class="kosu">([\s\S]*?)<\/div>/gi
    )) {
      const href = m[1].trim();
      const prefName = stripHtml(m[2]);
      const kosuRaw = stripHtml(m[3]);
      const { count, masked } = parseJapanCount(kosuRaw);
      if ((count ?? 0) > 0) {
        activePrefs.push({ href, prefName, count: count ?? 0, masked });
      }
    }

    const outages: NormalizedOutage[] = [];

    if (activePrefs.length > 0) {
      await mapWithConcurrency(activePrefs, 4, async (pref) => {
        const prefInfo = lookupJapanPrefecture(pref.prefName);
        const prefHtml = await fetchText(`${this.nowBase}/${pref.href}`, {
          headers: JP_HEADERS,
          timeoutMs: 10_000,
          allow404: true,
        });

        let emittedForPref = 0;
        if (prefHtml) {
          for (const cm of prefHtml.matchAll(
            /<tr[^>]*data-href="([^"]+)"[^>]*>\s*<td[^>]*class="marea"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>\s*<div class="kosu">([\s\S]*?)<\/div>/gi
          )) {
            const cityName = stripHtml(cm[2]);
            const { count, masked } = parseJapanCount(stripHtml(cm[3]));
            if (!count || count <= 0) continue;

            const geo = lookupJapanCityGeo(cityName, prefInfo);
            const sourceId = stableHash(`rikuden|${pref.prefName}|${cityName}`);
            outages.push({
              id: `${this.meta.utility_id}:${sourceId}`,
              source_outage_id: sourceId,
              utility_id: this.meta.utility_id,
              utility_name: this.meta.utility_name,
              source_platform: this.meta.source_platform,
              country: 'JP',
              region: this.meta.region,
              municipality: formatJapanMunicipality(cityName, prefInfo),
              area: cityName,
              outage_type: 'unplanned',
              customers_affected: count,
              customers_affected_masked: masked,
              cause_category: 'unknown',
              cause_raw: null,
              crew_status: 'unknown',
              crew_status_raw: null,
              start_time: null,
              etr: null,
              source_updated_at: updatedAt,
              ingested_at: ingestedAt,
              location: geo.location,
              polygon: null,
            });
            emittedForPref += 1;
          }
        }

        if (emittedForPref === 0) {
          const sourceId = stableHash(`rikuden|pref|${pref.prefName}`);
          outages.push({
            id: `${this.meta.utility_id}:${sourceId}`,
            source_outage_id: sourceId,
            utility_id: this.meta.utility_id,
            utility_name: this.meta.utility_name,
            source_platform: this.meta.source_platform,
            country: 'JP',
            region: this.meta.region,
            municipality: prefInfo?.nameEn ?? pref.prefName,
            area: pref.prefName,
            outage_type: 'unplanned',
            customers_affected: pref.count,
            customers_affected_masked: pref.masked,
            cause_category: 'unknown',
            cause_raw: null,
            crew_status: 'unknown',
            crew_status_raw: null,
            start_time: null,
            etr: null,
            source_updated_at: updatedAt,
            ingested_at: ingestedAt,
            location: prefInfo?.location ?? { lat: 36.5947, lng: 136.6256 },
            polygon: null,
          });
        }
      });
    }

    const totalOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 6. HOKKAIDO ELECTRIC POWER NETWORK / HEPCO (JP-HK) — Official Live HTML
// =============================================================================

export class JpHokkaidoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-hokkaido',
    utility_name: 'Hokkaido Electric Power Network (HEPCO)',
    country: 'JP',
    region: 'JP-HK',
    source_platform: 'hepco-html',
    bbox: [41.3, 139.3, 45.6, 145.9],
  };

  private readonly topUrl = 'https://teiden-info.hepco.co.jp/';
  private readonly detailUrl = 'https://teiden-info.hepco.co.jp/generation_time000.html';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const topHtml = await fetchText(this.topUrl, {
      headers: JP_HEADERS,
      timeoutMs: 12_000,
      proxyUrl,
    });
    if (!topHtml || !topHtml.includes('ほくでんネットワーク')) {
      throw new Error('Unexpected response from HEPCO portal');
    }

    const timeMatch = topHtml.match(/(\d{1,2}月\d{1,2}日\s*\d{1,2}時\d{1,2}分現在)/);
    const updatedAt = parseJapanDateTime(timeMatch?.[1]) ?? ingestedAt;

    const totalMatch = topHtml.match(/全道計[\s\S]{0,120}?([約\d,]+\s*戸)/);
    const { count: reportedTotal } = parseJapanCount(totalMatch?.[1] ?? '0');

    const outages: NormalizedOutage[] = [];
    const prefInfo = lookupJapanPrefecture('01')!;

    if ((reportedTotal ?? 0) > 0) {
      const detailHtml = await fetchText(this.detailUrl, {
        headers: JP_HEADERS,
        timeoutMs: 10_000,
        allow404: true,
      });

      if (detailHtml) {
        const tableMatch = detailHtml.match(/<table[^>]*class="[^"]*red_table[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
        if (tableMatch) {
          for (const rowMatch of tableMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
            const tds = Array.from(rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((m) =>
              stripHtml(m[1])
            );
            if (tds.length < 3) continue;

            const startTime = parseJapanDateTime(tds[0]);
            const address = tds[1];
            const { count, masked } = parseJapanCount(tds[2]);
            const causeText = tds[3] ?? '';
            const cause = classifyJapanCause(causeText);

            const cityMatch = address.match(/^([^\s、,]+[市区町村])/);
            const cityJa = cityMatch ? cityMatch[1] : address.slice(0, 12);
            const geo = lookupJapanCityGeo(address, prefInfo);
            const sourceId = stableHash(`hepco|${tds[0]}|${cityJa}|${count ?? 0}`);

            outages.push({
              id: `${this.meta.utility_id}:${sourceId}`,
              source_outage_id: sourceId,
              utility_id: this.meta.utility_id,
              utility_name: this.meta.utility_name,
              source_platform: this.meta.source_platform,
              country: 'JP',
              region: this.meta.region,
              municipality: formatJapanMunicipality(cityJa, prefInfo),
              area: cleanText(address),
              outage_type: cause.category === 'planned_maintenance' ? 'planned' : 'unplanned',
              customers_affected: count,
              customers_affected_masked: masked,
              cause_category: cause.category,
              cause_raw: cause.label,
              crew_status: 'unknown',
              crew_status_raw: null,
              start_time: startTime,
              etr: null,
              source_updated_at: updatedAt,
              ingested_at: ingestedAt,
              location: geo.location,
              polygon: null,
            });
          }
        }
      }

      if (outages.length === 0) {
        const sourceId = stableHash(`hepco|total|${updatedAt}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: 'Hokkaido',
          area: 'Hokkaido service area',
          outage_type: 'unplanned',
          customers_affected: reportedTotal,
          customers_affected_masked: false,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: prefInfo.location,
          polygon: null,
        });
      }
    }

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: reportedTotal ?? 0,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 7. CHUGOKU ELECTRIC POWER NETWORK / ENERGIA (JP-CG) — Official Live HTML
// =============================================================================

export class JpChugokuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-chugoku',
    utility_name: 'Chugoku Electric Power Network (Energia)',
    country: 'JP',
    region: 'JP-CG',
    source_platform: 'energia-html',
    bbox: [33.7, 130.8, 36.4, 134.5],
  };

  private readonly portalUrl = 'https://www.teideninfo.energia.co.jp/';

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const proxyUrl = getOptionalJpProxy();
    const html = await fetchText(this.portalUrl, {
      headers: JP_HEADERS,
      timeoutMs: 12_000,
      proxyUrl,
    });
    if (!html || !html.includes('中国電力ネットワーク')) {
      throw new Error('Unexpected response from Chugoku Energia portal');
    }

    const timeMatch = html.match(/最終更新日時[：:]\s*([^<\n]+)/);
    const updatedAt = parseJapanDateTime(timeMatch?.[1]) ?? ingestedAt;

    const outages: NormalizedOutage[] = [];
    const noOutages = /現在発生中の\s*(?:<[^>]+>\s*)*停電はありません/.test(html);

    if (!noOutages) {
      // Parse prefecture summary links on main map when outages exist
      for (const m of html.matchAll(
        /<a[^>]*class="[^"]*p-map_areaValue[^"]*"[^>]*>([\s\S]*?)<\/a>/gi
      )) {
        const text = stripHtml(m[1]);
        const prefInfo = lookupJapanPrefecture(text);
        const { count, masked } = parseJapanCount(text);
        if (!count || count <= 0) continue;

        const sourceId = stableHash(`energia|${prefInfo?.code ?? text}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: prefInfo?.nameEn ?? text,
          area: text,
          outage_type: 'unplanned',
          customers_affected: count,
          customers_affected_masked: masked,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: prefInfo?.location ?? { lat: 34.3966, lng: 132.4596 },
          polygon: null,
        });
      }
    }

    const totalOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 8. TEPCO POWER GRID (JP-KT) — Routed via JAPAN_EGRESS_PROXY_URL
// =============================================================================

const TEPCO_PREF_CODES = ['13', '14', '11', '12', '08', '09', '10', '19', '22'];

function parseGenericJapaneseHtmlTable(
  html: string,
  allowedPrefCodes: string[]
): Array<{
  prefCode: string;
  municipalityJa: string;
  areaJa: string | null;
  customers: number;
  masked: boolean;
  startTime: string | null;
}> {
  const results: Array<{
    prefCode: string;
    municipalityJa: string;
    areaJa: string | null;
    customers: number;
    masked: boolean;
    startTime: string | null;
  }> = [];

  const allowedSet = new Set(allowedPrefCodes);
  const seenKeys = new Set<string>();

  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = rowMatch[1];
    if (/<th\b/i.test(rowHtml) && !/<td\b/i.test(rowHtml)) continue;
    const cells = Array.from(rowHtml.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)).map((m) =>
      stripHtml(m[1])
    );
    if (cells.length < 2) continue;

    const rowText = cells.join(' ');
    let countCellIdx = -1;
    let parsedCount: { count: number | null; masked: boolean } = { count: null, masked: false };

    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (/[軒戸]|未満/.test(c)) {
        const p = parseJapanCount(c);
        if ((p.count ?? 0) > 0) {
          countCellIdx = i;
          parsedCount = p;
          break;
        }
      }
    }
    if (countCellIdx === -1 || !parsedCount.count || parsedCount.count <= 0) continue;

    let matchedPref = lookupJapanPrefecture(rowText);
    if (matchedPref && !allowedSet.has(matchedPref.code)) {
      matchedPref = null;
    }

    let muniCell = cells.find(
      (c, idx) => idx !== countCellIdx && /[市区町村郡都道府県]/.test(c) && !/^\d{4}[年/]/.test(c)
    );
    if (!muniCell) {
      muniCell = cells.find((c, idx) => idx !== countCellIdx && c.length >= 2) ?? '';
    }
    if (!muniCell) continue;

    const prefCode = matchedPref?.code ?? allowedPrefCodes[0];
    const startMatch = rowText.match(
      /(?:\d{4}[年/\-])?\d{1,2}[月/\-]\d{1,2}日?\s+\d{1,2}[時:]\d{1,2}/
    );
    const areaCell =
      cells.find(
        (c, idx) =>
          idx !== countCellIdx &&
          c !== muniCell &&
          c.length >= 2 &&
          !/^\d{4}[年/]/.test(c) &&
          !/^(?:復旧|調査|確認)/.test(c)
      ) ?? null;

    const dedupKey = `${prefCode}|${muniCell}|${parsedCount.count}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    results.push({
      prefCode,
      municipalityJa: muniCell,
      areaJa: areaCell,
      customers: parsedCount.count,
      masked: parsedCount.masked,
      startTime: startMatch ? parseJapanDateTime(startMatch[0]) : null,
    });
  }

  return results;
}

export class JpTepcoAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-tepco',
    utility_name: 'TEPCO Power Grid (Tokyo / Kanto)',
    country: 'JP',
    region: 'JP-KT',
    source_platform: 'tepco-pg-proxy',
    bbox: [34.8, 138.2, 37.2, 140.9],
  };

  private readonly xmlBase = 'https://teideninfo.tepco.co.jp/flash/xml';
  private readonly htmlFallbacks = [
    'https://teideninfo.tepco.co.jp/html/00000000000.html',
    'https://teideninfo.tepco.co.jp/day/teiden/index-j.html',
    'https://teideninfo.tepco.co.jp/',
  ];

  async fetch(): Promise<AdapterExtractResult> {
    const proxyUrl = requireJpProxy(this.meta.utility_name);
    const ingestedAt = new Date().toISOString();

    const rootXml = await fetchViaCurl(`${this.xmlBase}/00000000000.xml`, {
      headers: { ...JP_HEADERS, Referer: 'https://teideninfo.tepco.co.jp/' },
      timeoutMs: 15_000,
      allow404: true,
      proxyUrl,
      detectShiftJis: true,
    });

    if (rootXml && /<\?xml|<停電|<エリア|<teiden/i.test(rootXml)) {
      const updatedAt =
        parseJapanDateTime(
          xmlTag(rootXml, '時刻') ||
            xmlTag(rootXml, '更新日時') ||
            xmlTag(rootXml, 'datetime') ||
            xmlTag(rootXml, 'time')
        ) ?? ingestedAt;

      const totalTag =
        xmlTag(rootXml, '合計軒数') ||
        xmlTag(rootXml, '停電軒数') ||
        xmlTag(rootXml, '軒数') ||
        xmlTag(rootXml, 'total');
      const { count: reportedTotal } = parseJapanCount(totalTag);

      const activeAreas: Array<{
        name: string;
        count: number;
        masked: boolean;
        childFile: string | null;
      }> = [];

      for (const m of rootXml.matchAll(
        /<(?:エリア|area|pref)[^>]*>([\s\S]*?)<\/(?:エリア|area|pref)>/gi
      )) {
        const block = m[1];
        const name = xmlTag(block, '名称') || xmlTag(block, '名前') || xmlTag(block, 'name');
        const countRaw =
          xmlTag(block, '軒数') ||
          xmlTag(block, '件数') ||
          xmlTag(block, '停電軒数') ||
          xmlTag(block, 'count');
        const childFile =
          xmlTag(block, 'ファイル') || xmlTag(block, 'file') || xmlTag(block, 'xml') || null;
        const { count, masked } = parseJapanCount(countRaw);
        if (name && (count ?? 0) > 0) {
          activeAreas.push({ name, count: count ?? 0, masked, childFile });
        }
      }

      const outages: NormalizedOutage[] = [];

      if (activeAreas.length > 0) {
        await mapWithConcurrency(activeAreas, 4, async (area) => {
          const prefInfo = lookupJapanPrefecture(area.name);
          let emittedChildren = 0;

          if (area.childFile && /^[\w./-]+\.xml$/i.test(area.childFile)) {
            const childUrl = area.childFile.startsWith('http')
              ? area.childFile
              : `${this.xmlBase}/${area.childFile.replace(/^\/+/, '')}`;
            const childXml = await fetchViaCurl(childUrl, {
              headers: { ...JP_HEADERS, Referer: 'https://teideninfo.tepco.co.jp/' },
              timeoutMs: 12_000,
              allow404: true,
              proxyUrl,
              detectShiftJis: true,
            });
            if (childXml) {
              for (const cm of childXml.matchAll(
                /<(?:エリア|area|city)[^>]*>([\s\S]*?)<\/(?:エリア|area|city)>/gi
              )) {
                const cb = cm[1];
                const cityName = xmlTag(cb, '名称') || xmlTag(cb, '名前') || xmlTag(cb, 'name');
                const { count, masked } = parseJapanCount(
                  xmlTag(cb, '軒数') || xmlTag(cb, '件数') || xmlTag(cb, 'count')
                );
                if (!cityName || !count || count <= 0) continue;

                const geo = lookupJapanCityGeo(cityName, prefInfo);
                const sourceId = stableHash(`tepco|${area.name}|${cityName}`);
                outages.push({
                  id: `${this.meta.utility_id}:${sourceId}`,
                  source_outage_id: sourceId,
                  utility_id: this.meta.utility_id,
                  utility_name: this.meta.utility_name,
                  source_platform: this.meta.source_platform,
                  country: 'JP',
                  region: this.meta.region,
                  municipality: formatJapanMunicipality(cityName, prefInfo),
                  area: cityName,
                  outage_type: 'unplanned',
                  customers_affected: count,
                  customers_affected_masked: masked,
                  cause_category: 'unknown',
                  cause_raw: null,
                  crew_status: 'unknown',
                  crew_status_raw: null,
                  start_time: null,
                  etr: null,
                  source_updated_at: updatedAt,
                  ingested_at: ingestedAt,
                  location: geo.location ?? { lat: 35.6895, lng: 139.6917 },
                  polygon: null,
                });
                emittedChildren += 1;
              }
            }
          }

          if (emittedChildren === 0) {
            const geo = lookupJapanCityGeo(area.name, prefInfo);
            const sourceId = stableHash(`tepco|pref|${area.name}`);
            outages.push({
              id: `${this.meta.utility_id}:${sourceId}`,
              source_outage_id: sourceId,
              utility_id: this.meta.utility_id,
              utility_name: this.meta.utility_name,
              source_platform: this.meta.source_platform,
              country: 'JP',
              region: this.meta.region,
              municipality: formatJapanMunicipality(area.name, prefInfo),
              area: area.name,
              outage_type: 'unplanned',
              customers_affected: area.count,
              customers_affected_masked: area.masked,
              cause_category: 'unknown',
              cause_raw: null,
              crew_status: 'unknown',
              crew_status_raw: null,
              start_time: null,
              etr: null,
              source_updated_at: updatedAt,
              ingested_at: ingestedAt,
              location: geo.location ?? { lat: 35.6895, lng: 139.6917 },
              polygon: null,
            });
          }
        });
      }

      const extractedOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
      return {
        source_updated_at: updatedAt,
        customers_served: null,
        customers_affected_reported: reportedTotal ?? extractedOut,
        outages_reported: outages.length,
        outages,
        county_areas: buildCountyAreas(this.meta.region, outages),
      };
    }

    let html: string | null = null;
    for (const url of this.htmlFallbacks) {
      html = await fetchViaCurl(url, {
        headers: JP_HEADERS,
        timeoutMs: 15_000,
        allow404: true,
        proxyUrl,
        detectShiftJis: true,
      });
      if (html && /東京電力|TEPCO|停電/i.test(html)) break;
    }

    if (!html) {
      throw new Error('TEPCO outage portal returned no valid XML or HTML via Japan egress proxy');
    }

    const timeMatch = html.match(
      /(\d{4}\s*[年/\-]\s*\d{1,2}\s*[月/\-]\s*\d{1,2}日?\s+\d{1,2}[時:]\d{1,2})/
    );
    const updatedAt = parseJapanDateTime(timeMatch?.[1]) ?? ingestedAt;
    const noOutages = /現在[、,\s]*停電は発生しておりません|停電情報はありません/.test(html);

    const outages: NormalizedOutage[] = [];
    if (!noOutages) {
      for (const row of parseGenericJapaneseHtmlTable(html, TEPCO_PREF_CODES)) {
        const prefInfo = lookupJapanPrefecture(row.prefCode);
        const geo = lookupJapanCityGeo(row.municipalityJa, prefInfo);
        const sourceId = stableHash(`tepco|html|${row.prefCode}|${row.municipalityJa}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: formatJapanMunicipality(row.municipalityJa, prefInfo),
          area: row.areaJa ?? row.municipalityJa,
          outage_type: 'unplanned',
          customers_affected: row.customers,
          customers_affected_masked: row.masked,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: row.startTime,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: geo.location ?? { lat: 35.6895, lng: 139.6917 },
          polygon: null,
        });
      }
    }

    const totalOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 9. CHUBU ELECTRIC POWER GRID (JP-CB) — Routed via JAPAN_EGRESS_PROXY_URL
// =============================================================================

const CHUBU_PREF_CODES = ['23', '21', '24', '20', '22'];

export class JpChubuAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-chubu',
    utility_name: 'Chubu Electric Power Grid',
    country: 'JP',
    region: 'JP-CB',
    source_platform: 'chuden-pg-proxy',
    bbox: [33.7, 135.8, 37.0, 139.1],
  };

  private readonly urls = [
    'https://teiden.powergrid.chuden.co.jp/p/index.html',
    'https://teiden.powergrid.chuden.co.jp/m/index.html',
    'https://teiden.powergrid.chuden.co.jp/',
  ];

  async fetch(): Promise<AdapterExtractResult> {
    const proxyUrl = requireJpProxy(this.meta.utility_name);
    const ingestedAt = new Date().toISOString();

    let html: string | null = null;
    for (const url of this.urls) {
      html = await fetchViaCurl(url, {
        headers: JP_HEADERS,
        timeoutMs: 15_000,
        allow404: true,
        proxyUrl,
        detectShiftJis: true,
      });
      if (html && /中部電力|停電/i.test(html)) break;
    }

    if (!html) {
      throw new Error('Chubu Power Grid outage portal unreachable via Japan egress proxy');
    }

    const timeMatch = html.match(
      /(\d{4}\s*[年/\-]\s*\d{1,2}\s*[月/\-]\s*\d{1,2}日?\s+\d{1,2}[時:]\d{1,2})/
    );
    const updatedAt = parseJapanDateTime(timeMatch?.[1]) ?? ingestedAt;
    const noOutages = /現在[、,\s]*停電は発生しておりません|停電情報はありません/.test(html);

    const outages: NormalizedOutage[] = [];
    if (!noOutages) {
      for (const row of parseGenericJapaneseHtmlTable(html, CHUBU_PREF_CODES)) {
        const prefInfo = lookupJapanPrefecture(row.prefCode);
        const geo = lookupJapanCityGeo(row.municipalityJa, prefInfo);
        const sourceId = stableHash(`chubu|${row.prefCode}|${row.municipalityJa}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: formatJapanMunicipality(row.municipalityJa, prefInfo),
          area: row.areaJa ?? row.municipalityJa,
          outage_type: 'unplanned',
          customers_affected: row.customers,
          customers_affected_masked: row.masked,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: row.startTime,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: geo.location ?? { lat: 35.1802, lng: 136.9066 },
          polygon: null,
        });
      }
    }

    const totalOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}

// =============================================================================
// 10. OKINAWA ELECTRIC POWER / OKIDEN (JP-OK) — Routed via JAPAN_EGRESS_PROXY_URL
// =============================================================================

export class JpOkinawaAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'jp-okinawa',
    utility_name: 'Okinawa Electric Power (Okiden)',
    country: 'JP',
    region: 'JP-OK',
    source_platform: 'okiden-proxy',
    bbox: [24.0, 122.9, 27.9, 131.4],
  };

  private readonly urls = [
    'https://www.okidenmail.jp/teiden/pc/',
    'https://www.okidenmail.jp/teiden/',
  ];

  async fetch(): Promise<AdapterExtractResult> {
    const proxyUrl = requireJpProxy(this.meta.utility_name);
    const ingestedAt = new Date().toISOString();

    let html: string | null = null;
    for (const url of this.urls) {
      html = await fetchViaCurl(url, {
        headers: JP_HEADERS,
        timeoutMs: 15_000,
        allow404: true,
        proxyUrl,
        detectShiftJis: true,
      });
      if (html && /沖縄電力|停電/i.test(html)) break;
    }

    if (!html) {
      throw new Error('Okinawa Electric Power outage portal unreachable via Japan egress proxy');
    }

    const timeMatch = html.match(
      /(\d{4}\s*[年/\-]\s*\d{1,2}\s*[月/\-]\s*\d{1,2}日?\s+\d{1,2}[時:]\d{1,2})/
    );
    const updatedAt = parseJapanDateTime(timeMatch?.[1]) ?? ingestedAt;
    const noOutages = /現在[、,\s]*停電は発生しておりません|停電情報はありません/.test(html);

    const prefInfo = lookupJapanPrefecture('47')!;
    const outages: NormalizedOutage[] = [];

    if (!noOutages) {
      for (const row of parseGenericJapaneseHtmlTable(html, ['47'])) {
        const geo = lookupJapanCityGeo(row.municipalityJa, prefInfo);
        const sourceId = stableHash(`okiden|${row.municipalityJa}`);
        outages.push({
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'JP',
          region: this.meta.region,
          municipality: formatJapanMunicipality(row.municipalityJa, prefInfo),
          area: row.areaJa ?? row.municipalityJa,
          outage_type: 'unplanned',
          customers_affected: row.customers,
          customers_affected_masked: row.masked,
          cause_category: 'unknown',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: row.startTime,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: geo.location ?? prefInfo.location,
          polygon: null,
        });
      }
    }

    const totalOut = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
    return {
      source_updated_at: updatedAt,
      customers_served: null,
      customers_affected_reported: totalOut,
      outages_reported: outages.length,
      outages,
      county_areas: buildCountyAreas(this.meta.region, outages),
    };
  }
}
