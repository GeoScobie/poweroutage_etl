/**
 * US Wave 24 — direct public electric outage feeds.
 * All bounding boxes: HIFLD Electric Retail Service Territories,
 * returnExtentOnly=true, WGS84, [south, west, north, east].
 */
import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson, fetchText } from '../utils/http.ts';
import { polygonCentroid } from '../utils/geo.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

type Row = Record<string, any>;
type BBox = [number, number, number, number];
const HTTP = { timeoutMs: 10_000, retries: 1 };

function meta(id: string, name: string, state: string, platform: string, bbox: BBox): AdapterMetadata {
  return { utility_id: id, utility_name: name, country: 'US', region: 'US-' + state, source_platform: platform, bbox };
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'string' && !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function count(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.round(n));
}

function inside(m: AdapterMetadata, lat: number, lng: number): boolean {
  const b = m.bbox!;
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= b[0] && lat <= b[2] && lng >= b[1] && lng <= b[3];
}

function point(m: AdapterMetadata, rawLat: unknown, rawLng: unknown): GeoPoint | null {
  const lat = num(rawLat), lng = num(rawLng);
  if (lat === null || lng === null || !inside(m, lat, lng)) return null;
  return { lat, lng };
}

function text(v: unknown): string | null {
  if (typeof v === 'number') return String(v);
  return cleanText(v);
}

/** Parse timestamps that are either explicitly zoned or local to the utility. */
export function wave24Time(v: unknown, zone: string): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return toIsoUtc(v);
  if (typeof v !== 'string') return null;
  let s = v.trim();
  const tz = s.match(/\s+(MT|MST|MDT|CT|CST|CDT|ET|EST|EDT|PT|PST|PDT)$/i);
  if (tz) {
    const c = tz[1][0].toUpperCase();
    zone = c === 'M' ? 'America/Denver' : c === 'C' ? 'America/Chicago' :
      c === 'E' ? 'America/New_York' : 'America/Los_Angeles';
    s = s.slice(0, tz.index).trim();
  }
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) && /^\d{4}-\d{2}-\d{2}T/.test(s)) return toIsoUtc(s);

  let y: string, mo: string, d: string, h: string, mi: string, sec = '00';
  let ap: string | undefined;
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
  if (us) {
    [, mo, d, y, h, mi] = us;
    sec = us[6] ?? '00';
    ap = us[7]?.toUpperCase();
  } else if (iso) {
    [, y, mo, d, h, mi] = iso;
    sec = iso[6] ?? '00';
  } else return null;
  let hour = Number(h);
  if (ap) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ap === 'PM' ? 12 : 0);
  }
  const p = (n: string | number) => String(n).padStart(2, '0');
  return localDateTimeToIsoUtc(y + '-' + p(mo) + '-' + p(d) + ' ' + p(hour) + ':' + mi + ':' + sec, zone);
}

interface Fields {
  id: string;
  customers: number | null;
  location: GeoPoint | null;
  polygon?: GeoPolygon | null;
  area?: string | null;
  municipality?: string | null;
  cause?: string | null;
  status?: string | null;
  start?: string | null;
  etr?: string | null;
  updated?: string | null;
  type?: OutageType;
  metadata?: Record<string, unknown>;
}

function make(m: AdapterMetadata, f: Fields, now: string): NormalizedOutage {
  const type = f.type ?? 'unplanned';
  const cause = f.cause && !/^none$/i.test(f.cause) ? f.cause : null;
  return {
    id: m.utility_id + ':' + f.id,
    source_outage_id: f.id,
    utility_id: m.utility_id,
    utility_name: m.utility_name,
    source_platform: m.source_platform,
    country: m.country,
    region: m.region,
    municipality: f.municipality ?? null,
    area: f.area ?? null,
    outage_type: type,
    customers_affected: f.customers,
    customers_affected_masked: false,
    cause_category: normalizeCause(cause, type),
    cause_raw: cause,
    crew_status: normalizeCrewStatus(f.status ?? null),
    crew_status_raw: f.status ?? null,
    start_time: f.start ?? null,
    etr: f.etr ?? null,
    source_updated_at: f.updated ?? now,
    ingested_at: now,
    location: f.location,
    polygon: f.polygon ?? null,
    ...(f.metadata ? { metadata: f.metadata } : {}),
  };
}

function result(outages: NormalizedOutage[], updated: string | null, served: number | null = null): AdapterExtractResult {
  const unique = new Map<string, NormalizedOutage>();
  for (const o of outages) if (!unique.has(o.id)) unique.set(o.id, o);
  const list = [...unique.values()];
  return {
    source_updated_at: updated,
    customers_served: served,
    customers_affected_reported: list.reduce((s, o) => s + (o.customers_affected ?? 0), 0),
    outages_reported: list.length,
    outages: list,
  };
}

function locationMeta(m: AdapterMetadata, lat: unknown, lng: unknown): Record<string, unknown> | undefined {
  const a = num(lat), b = num(lng);
  if (a !== null && b !== null && !(a === 0 && b === 0) && !inside(m, a, b)) {
    return { source_location_outside_territory: true };
  }
  return undefined;
}

const closed = (v: unknown) => /^(archived|restored|closed|completed|complete|resolved|cancelled|canceled|cleared)$/i.test(String(v ?? '').trim());

function nonElectric(r: Row): boolean {
  for (const k of ['ServiceType', 'serviceType', 'UtilityType', 'utilityType', 'Commodity', 'commodity', 'Service', 'service']) {
    const v = text(r[k]);
    if (v && !/^(electric|electricity|electrical|power|e)$/i.test(v)) return true;
  }
  return false;
}

export const NORTHWESTERN_URL = 'https://www.northwesternenergy.com/get-outage-map-data';

export class NorthWesternEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  constructor(private readonly state: 'MT' | 'SD') {
    this.meta = state === 'MT'
      ? meta('us-mt-northwestern', 'NorthWestern Energy (Montana)', 'MT', 'northwestern-json', [44.197655, -115.532561, 48.998968, -106.238474]) // EIA 12825
      : meta('us-sd-northwestern', 'NorthWestern Energy (South Dakota)', 'SD', 'northwestern-json', [42.762019, -100.581540, 45.938701, -96.451309]); // EIA 13809
  }

  parse(payload: unknown, now = new Date().toISOString()): AdapterExtractResult {
    let rows: unknown = (payload as Row | null)?.d;
    if (typeof rows === 'string') rows = JSON.parse(rows);
    if (!Array.isArray(rows)) throw new Error('NorthWestern Energy returned an invalid outage response');
    const outages: NormalizedOutage[] = [];
    for (const r of rows as Row[]) {
      if (!r || typeof r !== 'object') throw new Error('NorthWestern Energy returned an invalid outage record');
      if (closed(r.EVENT_STATUS) || closed(r.SUB_EVENT_TYPE)) continue;
      const customers = count(r.NUM_CUST);
      if (customers === 0) continue;
      const lng = num(r.XCOORD);
      // The Montana and eastern South Dakota territories are separated by Wyoming.
      let state: 'MT' | 'SD';
      if (lng !== null && lng !== 0) state = lng < -104.05 ? 'MT' : 'SD';
      else {
        const group = String(r.DISPATCHGROUP ?? '').toUpperCase();
        const stamp = String(r.LOCAL_OFF_DTS ?? r.OFF_DTS ?? '');
        state = /ABERDEEN|YANKTON|HURON|MITCHELL/.test(group) || /\bC[SD]?T$/i.test(stamp.trim()) ? 'SD' : 'MT';
      }
      if (state !== this.state) continue;
      const zone = state === 'MT' ? 'America/Denver' : 'America/Chicago';
      const planned = String(r.planned_yn ?? '').toUpperCase() === 'Y';
      const start = wave24Time(r.LOCAL_OFF_DTS ?? r.OFF_DTS, zone) ?? wave24Time(r.OFF_DTS, zone);
      if (planned && start && Date.parse(start) > Date.parse(now)) continue;
      const id = text(r.EVENTID) ?? text(r.EVENTNUM);
      if (!id) throw new Error('NorthWestern Energy outage is missing an event ID');
      const status = text(r.EVENT_STATUS);
      outages.push(make(this.meta, {
        id,
        customers,
        location: point(this.meta, r.YCOORD, r.XCOORD),
        area: text(r.SUBSTATION) ?? text(r.DISPATCHGROUP),
        cause: text(r.CAUSE_CODE),
        status: status === 'ENROUTE' ? 'En route' : status,
        start,
        etr: wave24Time(r.LOCAL_ERT ?? r.EST_REP_TIME, zone),
        type: planned ? 'planned' : 'unplanned',
        metadata: locationMeta(this.meta, r.YCOORD, r.XCOORD),
      }, now));
    }
    return result(outages, now);
  }

  async fetch(): Promise<AdapterExtractResult> {
    return this.parse(await fetchJson(NORTHWESTERN_URL, HTTP));
  }
}

export const CLARK_URL = 'https://www.clarkpublicutilities.com/outage-map/data.js';

export class ClarkPublicUtilitiesAdapter implements OutageAdapter {
  readonly meta = meta('us-wa-clarkcountypud', 'Clark Public Utilities', 'WA', 'clark-public-utilities-jsonp',
    [45.543541, -122.797781, 46.059632, -122.244720]); // EIA 3660

  parse(raw: string | null, now = new Date().toISOString()): AdapterExtractResult {
    const m = String(raw ?? '').trim().match(/^gksUpdateOutageData\s*\(\s*([\s\S]*?)\s*\)\s*;?$/);
    if (!m) throw new Error('Clark Public Utilities returned an invalid outage response');
    const data = JSON.parse(m[1]);
    if (data?.ok !== true || !Array.isArray(data?.result?.openOutages)) {
      throw new Error('Clark Public Utilities reported an outage data error');
    }
    const updated = toIsoUtc(data.result.generated);
    const outages: NormalizedOutage[] = [];
    for (const r of data.result.openOutages as Row[]) {
      const customers = count(r.affectedCustomerCount);
      if (customers === 0) continue;
      const id = text(r.id ?? r.outageId) ??
        stableHash(JSON.stringify([r.lat, r.lon, r.reported ?? null]));
      outages.push(make(this.meta, {
        id,
        customers,
        location: point(this.meta, r.lat, r.lon),
        cause: text(r.cause),
        start: wave24Time(r.reported, 'America/Los_Angeles'),
        etr: wave24Time(r.estimatedRestoration, 'America/Los_Angeles'),
        updated,
        metadata: locationMeta(this.meta, r.lat, r.lon),
      }, now));
    }
    const out = result(outages, updated);
    const reported = count(data.result.totalAffectedCustomerCount);
    if (reported !== null) out.customers_affected_reported = reported;
    return out;
  }

  async fetch(): Promise<AdapterExtractResult> {
    // Use the same five-minute cache key as the official map.
    return this.parse(await fetchText(CLARK_URL + '?v=' + Math.floor(Date.now() / 300_000), HTTP));
  }
}

export const MGE_URL = 'https://mge-svc.smartcmobile.com/WidgetAPI/Outage/PreloginGetOutageData?isPlannedOutage=0';

export class MadisonGasElectricAdapter implements OutageAdapter {
  readonly meta = meta('us-wi-madisongas', 'Madison Gas & Electric', 'WI', 'smartcmobile',
    [42.957331, -89.742392, 43.293171, -89.213746]); // EIA 11479

  parse(payload: unknown, now = new Date().toISOString()): AdapterExtractResult {
    const p = payload as Row | null;
    const data = p?.result?.Data;
    if (!p || (p.status_code !== undefined && Number(p.status_code) !== 200) || !data || typeof data !== 'object') {
      throw new Error('Madison Gas & Electric returned an invalid outage response');
    }
    let rows = data.listOutageResultSetTwo;
    const message = String(p.result?.Message ?? '');
    if (rows == null && /no (current |active )?outages/i.test(message)) rows = [];
    if (!Array.isArray(rows)) throw new Error('Madison Gas & Electric response lacks outage records');
    const total = Array.isArray(data.listTotalOutage) ? data.listTotalOutage[0] : null;
    const updated = wave24Time(total?.LastUpdated, 'America/Chicago');
    const outages: NormalizedOutage[] = [];
    for (const r of rows as Row[]) {
      if (!r || typeof r !== 'object') continue;
      if (r.Outageid == null && r.CustomerAffected == null) continue;
      if (nonElectric(r) || closed(r.OutageStatus)) continue;
      const customers = count(r.CustomerAffected);
      if (customers === 0) continue;
      const id = text(r.Outageid);
      if (!id) throw new Error('Madison Gas & Electric outage is missing an ID');
      const code = String(r.OutageStatus ?? '').toUpperCase();
      const status = text(r.CrewStatus) ??
        (['D', 'R', 'A'].includes(code) ? 'Assigned' : ['U', 'N', 'P'].includes(code) ? 'Pending' : text(r.OutageStatus));
      outages.push(make(this.meta, {
        id,
        customers,
        location: point(this.meta, r.OutageLatitude, r.OutageLongitude),
        area: r.ZipCode ? 'ZIP ' + String(r.ZipCode) : null,
        status,
        start: wave24Time(r.OutagedateDB, 'America/Chicago'),
        etr: wave24Time(r.RestorationdateDB, 'America/Chicago'),
        updated,
        metadata: locationMeta(this.meta, r.OutageLatitude, r.OutageLongitude),
      }, now));
    }
    return result(outages, updated, count(total?.TotalCusomerServed));
  }

  async fetch(): Promise<AdapterExtractResult> {
    // The public electric outage map uses this unauthenticated current-outage endpoint.
    return this.parse(await fetchJson(MGE_URL, HTTP));
  }
}

async function arcgisFeatures(layer: string, where = '1=1'): Promise<Row[]> {
  const all: Row[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100_000; offset += pageSize) {
    const params = new URLSearchParams({
      where,
      outFields: '*',
      outSR: '4326',
      f: 'geojson',
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
    });
    const data = await fetchJson<Row>(layer + '/query?' + params.toString(), HTTP);
    if (!data || data.error || !Array.isArray(data.features)) {
      throw new Error('Invalid ArcGIS outage response from ' + layer);
    }
    all.push(...data.features);
    const exceeded = data.exceededTransferLimit === true || data.properties?.exceededTransferLimit === true;
    if (!exceeded && data.features.length < pageSize) return all;
    if (data.features.length === 0) return all;
  }
  throw new Error('Too many ArcGIS outage pages from ' + layer);
}

export const CHELAN_LAYER = 'https://services1.arcgis.com/3ymEnGydxeYILJzI/arcgis/rest/services/Outages_view/FeatureServer/0';
export const SUN_PRAIRIE_LAYER = 'https://services5.arcgis.com/mIsAS27aLNtNPuyp/arcgis/rest/services/SPUOutageEventsPublic/FeatureServer/0';

export class Wave24PointArcGisAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  constructor(private readonly kind: 'chelan' | 'sunprairie') {
    this.meta = kind === 'chelan'
      ? meta('us-wa-chelancountypud', 'Chelan County PUD', 'WA', 'arcgis-featureserver', [47.260889, -121.180713, 48.550726, -119.859734]) // EIA 3413
      : meta('us-wi-sunprairie', 'Sun Prairie Utilities', 'WI', 'arcgis-featureserver', [43.150468, -89.288225, 43.210558, -89.181189]); // EIA 18312
  }

  parse(features: Row[], now = new Date().toISOString()): AdapterExtractResult {
    const outages: NormalizedOutage[] = [];
    const chelan = this.kind === 'chelan';
    for (const f of features) {
      const r: Row = f.properties ?? {};
      if (nonElectric(r)) continue;
      const status = text(chelan ? r.Status : r.OutageStatus);
      if (closed(status)) continue;
      const customers = count(chelan ? r.AffectedCustomers : r.NumberOfUnresolvedOutageCustomers);
      if (customers === 0) continue;
      const cause = text(chelan ? r.Cause : r.OutageReason);
      if (!chelan) {
        if (/^(n|no|false|0)$/i.test(String(r.OutagePublic ?? '').trim())) continue;
        const description = [cause, status, text(r.PublicStatusDescription)].filter(Boolean).join(' ');
        if (/\b(water main|water outage|sewer|wastewater|natural gas|gas leak)\b/i.test(description)) continue;
      }
      const id = text(chelan ? (r.OutageID ?? r.OBJECTID) : r.OBJECTID) ?? text(f.id);
      if (!id) throw new Error(this.meta.utility_name + ' outage is missing an ID');
      const coords = f.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : [];
      const zone = chelan ? 'America/Los_Angeles' : 'America/Chicago';
      const planned = /planned|scheduled/i.test([status, cause].filter(Boolean).join(' '));
      const start = wave24Time(chelan ? r.StartTime : r.OutageStartDate, zone);
      if (planned && start && Date.parse(start) > Date.parse(now)) continue;
      outages.push(make(this.meta, {
        id,
        customers,
        location: point(this.meta, coords[1], coords[0]),
        municipality: chelan ? text(r.CommunityName) : 'Sun Prairie',
        cause,
        status: chelan && /^(yes|true|y|1)$/i.test(String(r.CrewDispatched ?? '')) ? 'Crew dispatched' : status,
        start,
        etr: wave24Time(chelan ? r.EstimatedEndTime : r.EstimatedResolvedDate, zone),
        type: planned ? 'planned' : 'unplanned',
        metadata: locationMeta(this.meta, coords[1], coords[0]),
      }, now));
    }
    return result(outages, now);
  }

  async fetch(): Promise<AdapterExtractResult> {
    // Sun Prairie's official Electric Service Outage Map; only the current-outage layer.
    return this.parse(await arcgisFeatures(this.kind === 'chelan' ? CHELAN_LAYER : SUN_PRAIRIE_LAYER));
  }
}

export const CLEVELAND_WEBMAP = 'https://www.arcgis.com/sharing/rest/content/items/88719296c67e4874b0bdd2abd91658b2/data?f=json';
export const CLEVELAND_LAYER = 'https://services3.arcgis.com/dty2kHktVXHrqO8i/arcgis/rest/services/CPPFeederAreas_BufferXMBuff100v3/FeatureServer/0';

/**
 * Cleveland Public Power publishes outages by toggling and filtering a feeder
 * layer in its public web map. The underlying feeder layer contains every
 * feeder, so it must never be read without the web map's active filter.
 */
export class ClevelandPublicPowerAdapter implements OutageAdapter {
  readonly meta = meta('us-oh-cleveland', 'Cleveland Public Power', 'OH', 'arcgis-webmap',
    [41.089050, -82.068973, 41.854483, -80.994907]); // EIA 3762

  activeFilter(webmap: unknown): string | null {
    const layers = (webmap as Row | null)?.operationalLayers;
    if (!Array.isArray(layers)) throw new Error('Cleveland Public Power web map is invalid');
    const layer = layers.find((l: Row) => l?.url === CLEVELAND_LAYER);
    if (!layer) throw new Error('Cleveland Public Power outage layer is missing');
    if (layer.visibility === false) {
      const banner = layers.find((l: Row) => l?.title === 'Outage Banner');
      const labels: string[] = [];
      for (const group of banner?.featureCollection?.layers ?? []) {
        for (const f of group?.featureSet?.features ?? []) {
          if (typeof f?.symbol?.text === 'string') labels.push(f.symbol.text);
        }
      }
      if (banner?.visibility !== false && labels.some((s) => /no\b.*\boutages/i.test(s))) return null;
      throw new Error('Cleveland Public Power outage layer is hidden without a no-outage notice');
    }
    const filter = text(layer.layerDefinition?.definitionExpression);
    if (!filter || /^\(?\s*1\s*=\s*1\s*\)?$/.test(filter)) {
      throw new Error('Cleveland Public Power visible outage layer has no active-outage filter');
    }
    return filter;
  }

  parse(features: Row[], now = new Date().toISOString()): AdapterExtractResult {
    const outages: NormalizedOutage[] = [];
    for (const f of features) {
      const r: Row = f.properties ?? {};
      const customers = count(r.COUNT_);
      if (customers === 0) continue;
      const feeder = text(r.FEEDER_ID1);
      const id = feeder ?? text(r.OBJECTID1 ?? r.OBJECTID);
      if (!id) throw new Error('Cleveland Public Power outage is missing an ID');
      let rings: number[][][] = [];
      if (f.geometry?.type === 'Polygon') rings = f.geometry.coordinates;
      else if (f.geometry?.type === 'MultiPolygon') {
        const parts: number[][][][] = f.geometry.coordinates;
        rings = [...parts].sort((a, b) => (b[0]?.length ?? 0) - (a[0]?.length ?? 0))[0] ?? [];
      }
      let polygon: GeoPolygon | null = null;
      let location: GeoPoint | null = null;
      if (rings[0]?.length) {
        const candidate: GeoPolygon = { type: 'Polygon', coordinates: rings };
        const bounded = rings.every((ring) => ring.every((p) => inside(this.meta, p[1], p[0])));
        if (bounded) polygon = candidate;
        const c = polygonCentroid(candidate);
        if (c) location = point(this.meta, c.lat, c.lng);
        if (!location) {
          const p = rings[0].find((q) => inside(this.meta, q[1], q[0]));
          if (p) location = { lat: p[1], lng: p[0] };
        }
      }
      outages.push(make(this.meta, {
        id,
        customers,
        location,
        polygon,
        municipality: 'Cleveland',
        area: feeder ? 'Feeder ' + feeder : null,
        metadata: { approximate_customer_count: true },
      }, now));
    }
    return result(outages, now);
  }

  async fetch(): Promise<AdapterExtractResult> {
    const filter = this.activeFilter(await fetchJson(CLEVELAND_WEBMAP, HTTP));
    if (filter === null) return result([], new Date().toISOString());
    return this.parse(await arcgisFeatures(CLEVELAND_LAYER, filter));
  }
}

export const CORRIDOR_URL = 'https://outagemap.corridorenergy.coop/';

// Representative points within both the county and the HIFLD service territory.
// The utility hides individual locations for outages affecting fewer than 10 members.
const CORRIDOR_COUNTIES: Record<string, { fips: string; lat: number; lng: number }> = {
  Benton: { fips: '19011', lat: 42.146116, lng: -91.833830 },
  Cedar: { fips: '19031', lat: 41.761992, lng: -91.331646 },
  Iowa: { fips: '19095', lat: 41.779444, lng: -91.831605 },
  Johnson: { fips: '19103', lat: 41.721769, lng: -91.599699 },
  Jones: { fips: '19105', lat: 42.033044, lng: -91.365083 },
  Linn: { fips: '19113', lat: 42.078408, lng: -91.599767 },
};

export class CorridorEnergyAdapter implements OutageAdapter {
  readonly meta = meta('us-ia-corridor', 'Corridor Energy Cooperative', 'IA', 'utility-county-html',
    [41.597769, -91.835262, 42.296893, -91.180469]); // EIA 11053, formerly Linn County REC

  parse(raw: string | null, now = new Date().toISOString()): AdapterExtractResult {
    const html = String(raw ?? '').replace(/<!--[\s\S]*?-->/g, '');
    if (!/Corridor Energy Cooperative/i.test(html)) {
      throw new Error('Corridor Energy Cooperative branding is missing from the outage page');
    }
    const table = html.match(/<table\b[^>]*\bid=["']outagestats["'][^>]*>([\s\S]*?)<\/table>/i);
    if (!table) throw new Error('Corridor Energy Cooperative county table is missing');
    const body = table[1].match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
    if (!body) throw new Error('Corridor Energy Cooperative county rows are missing');
    const decode = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
    const parseCount = (s: string): number => {
      if (!/^\d[\d,]*$/.test(s)) throw new Error('Corridor Energy Cooperative returned an invalid count: ' + s);
      return Number(s.replace(/,/g, ''));
    };
    const stamp = html.match(/Last Updated:\s*(?:[A-Za-z]{3}\s+)?([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    let updated: string | null = null;
    if (stamp) {
      const month = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(stamp[1].toLowerCase()) + 1;
      if (month > 0) updated = wave24Time(month + '/' + stamp[2] + '/' + stamp[3] + ' ' + stamp[4] + ':' + stamp[5] + ' ' + stamp[6], 'America/Chicago');
    }
    const counties: AdapterCountyArea[] = [];
    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();
    let served = 0;
    for (const row of body[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => decode(c[1]));
      if (!cells.length) continue;
      if (cells.length !== 3) throw new Error('Corridor Energy Cooperative returned an unrecognized county row');
      const name = cells[0];
      const county = CORRIDOR_COUNTIES[name];
      if (!county) throw new Error('Corridor Energy Cooperative returned an unknown county: ' + name);
      if (seen.has(name)) throw new Error('Corridor Energy Cooperative returned a duplicate county: ' + name);
      seen.add(name);
      // Despite the "Total Outages" heading, this column counts affected members.
      const affected = parseCount(cells[1]);
      const members = parseCount(cells[2]);
      served += members;
      const location = { lat: county.lat, lng: county.lng };
      const countyName = name + ' County';
      counties.push({
        country: 'US', region: 'US-IA', name: countyName, area_type: 'county',
        outages_count: affected > 0 ? 1 : 0,
        customers_affected: affected, customers_served: members, location,
      });
      if (affected > 0) {
        const o = make(this.meta, {
          id: 'county-' + county.fips, customers: affected, location,
          area: countyName, updated, metadata: { aggregate: 'county' },
        }, now);
        o.census_division = countyName;
        o.census_division_id = county.fips;
        outages.push(o);
      }
    }
    if (!counties.length) throw new Error('Corridor Energy Cooperative county table is empty');
    const foot = table[1].match(/<tfoot\b[^>]*>([\s\S]*?)<\/tfoot>/i);
    if (foot) {
      const cells = [...foot[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => decode(c[1]));
      if (cells.length === 3) {
        const total = outages.reduce((s, o) => s + (o.customers_affected ?? 0), 0);
        if (parseCount(cells[1]) !== total) throw new Error('Corridor Energy Cooperative county totals do not match');
      }
    }
    return { ...result(outages, updated, served), county_areas: counties };
  }

  async fetch(): Promise<AdapterExtractResult> {
    return this.parse(await fetchText(CORRIDOR_URL, HTTP));
  }
}
