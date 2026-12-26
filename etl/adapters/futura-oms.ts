/**
 * Shared Futura Systems OMS Public Outage Map Adapter (v1 & v2)
 *
 * Powers electric cooperatives and municipal utilities across the US running
 * Futura OMS public outage portals:
 *
 * - v1 (OMSWebMap / OutageWebMap ASP.NET ASMX):
 *     POST <baseUrl>/MobileMap/OMSMobileService.asmx/GetAllOutages
 *     Returns { d: { Outages: [...], TotalCustAffected, TotalCustomers, OldestOutageTime } }
 *
 * - v2 (Futura OMS Angular UI / omspublicoutagemap):
 *     GET <baseUrl>/api/Maps/activeOutages
 *     GET <baseUrl>/api/Maps/summary
 *     Returns { $values: [...] } (or plain array)
 *
 * Always polls the official utility portal directly. No aggregators.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
  toIsoUtc,
} from '../utils/normalize.ts';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MIN_VALID_EPOCH_MS = Date.UTC(2000, 0, 1);

export interface FuturaOmsConfig {
  utility_id: string;
  utility_name: string;
  country: string;
  region: string;
  /** Portal base URL (e.g. "https://outagemap.otec.coop" or "https://outages.tce.coop/omspublicoutagemap") */
  baseUrl: string;
  /** 'v1' = OMSMobileService.asmx/GetAllOutages; 'v2' = api/Maps/activeOutages + api/Maps/summary */
  version: 'v1' | 'v2';
  /** Optional [minLat, minLng, maxLat, maxLng] WGS84 bounds guard */
  bbox?: [number, number, number, number];
  timeoutMs?: number;
}

interface FuturaV1Outage {
  CaseNumber?: string | null;
  OutageTime?: string | null;
  StartTime?: string | null;
  EndTime?: string | null;
  RestorationTime?: string | null;
  /** Note: Futura v1 ASMX literally spells this "CutomersAffected" */
  CutomersAffected?: number | null;
  CustomersAffected?: number | null;
  CaseStatus?: string | null;
  Cause?: string | null;
  AffectedRegions?: string | null;
  AffectedCounties?: string | null;
  PoleNumber?: string | null;
  ElementName?: string | null;
  X?: number | null;
  Y?: number | null;
}

interface FuturaV1Response {
  d?: {
    Outages?: FuturaV1Outage[] | null;
    TotalCustAffected?: number | null;
    TotalCustomers?: number | null;
  } | null;
}

interface FuturaV2Outage {
  caseNumber?: string | null;
  status?: string | null;
  startedOn?: string | null;
  etor?: string | null;
  cause?: string | null;
  region?: string | null;
  county?: string | null;
  affectedCustomers?: number | null;
  totalImpactedCustomers?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  isCrewAssigned?: boolean | null;
  crewStatus?: string | null;
  otherReason?: string | null;
}

interface FuturaV2SummaryRow {
  activeOutages?: number | null;
  totalAffectedCustomers?: number | null;
  totalCustomersServed?: number | null;
}

function parseDotNetOrIsoDate(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/\/Date\((-?\d+)(?:[+-]\d+)?\)\//);
  if (m) {
    const ms = Number(m[1]);
    if (!Number.isFinite(ms) || ms < MIN_VALID_EPOCH_MS) return null;
    return new Date(ms).toISOString();
  }
  const iso = toIsoUtc(trimmed);
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms < MIN_VALID_EPOCH_MS) return null;
  return iso;
}

function unwrapValues<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { $values?: unknown[] }).$values)) {
    return (raw as { $values: T[] }).$values;
  }
  return [];
}

export class FuturaOmsAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: FuturaOmsConfig;
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(cfg: FuturaOmsConfig) {
    this.cfg = cfg;
    this.base = cfg.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? 12_000;
    this.meta = {
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: cfg.country,
      region: cfg.region,
      source_platform: cfg.version === 'v1' ? 'futura-oms-v1' : 'futura-oms-v2',
      bbox: cfg.bbox,
    };
  }

  private validPoint(lat: unknown, lng: unknown): GeoPoint | null {
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
    if (Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
    if (Math.abs(la) < 0.001 && Math.abs(ln) < 0.001) return null;
    if (this.cfg.bbox) {
      const [minLat, minLng, maxLat, maxLng] = this.cfg.bbox;
      const pad = 0.25;
      if (la < minLat - pad || la > maxLat + pad || ln < minLng - pad || ln > maxLng + pad) {
        return null;
      }
    }
    return { lat: Number(la.toFixed(6)), lng: Number(ln.toFixed(6)) };
  }

  async fetch(): Promise<AdapterExtractResult> {
    return this.cfg.version === 'v1' ? this.fetchV1() : this.fetchV2();
  }

  private async fetchV1(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const url = `${this.base}/MobileMap/OMSMobileService.asmx/GetAllOutages`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: '{}',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText} from ${url}`);
    }
    const payload = (await resp.json()) as FuturaV1Response;
    const d = payload?.d;
    if (!d || !Array.isArray(d.Outages)) {
      throw new Error(`Unexpected Futura OMS v1 payload from ${url}`);
    }

    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();
    let sumCust = 0;

    for (const item of d.Outages) {
      if (!item) continue;
      const location = this.validPoint(item.Y, item.X);
      if (!location) continue;

      const custRaw = item.CutomersAffected ?? item.CustomersAffected ?? 0;
      const customers = Math.max(0, Math.round(Number(custRaw) || 0));
      sumCust += customers;

      const sourceOutageId =
        cleanText(item.CaseNumber) ||
        stableHash(`${this.cfg.utility_id}:${location.lat}:${location.lng}:${item.OutageTime ?? ''}`);
      if (seen.has(sourceOutageId)) continue;
      seen.add(sourceOutageId);

      const causeRaw = cleanText(item.Cause);
      const statusRaw = cleanText(item.CaseStatus);
      const area = cleanText(item.AffectedCounties ?? item.AffectedRegions);
      const isPlanned = /planned|scheduled/i.test(`${statusRaw ?? ''} ${causeRaw ?? ''}`);
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      outages.push({
        id: `${this.cfg.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: area || null,
        area: area || null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw || null,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw || null,
        start_time: parseDotNetOrIsoDate(item.OutageTime) ?? parseDotNetOrIsoDate(item.StartTime),
        etr: parseDotNetOrIsoDate(item.RestorationTime) ?? parseDotNetOrIsoDate(item.EndTime),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const totalCustomers =
      typeof d.TotalCustomers === 'number' && Number.isFinite(d.TotalCustomers) && d.TotalCustomers > 0
        ? Math.round(d.TotalCustomers)
        : null;
    const totalAffected =
      typeof d.TotalCustAffected === 'number' && Number.isFinite(d.TotalCustAffected)
        ? Math.max(0, Math.round(d.TotalCustAffected))
        : sumCust;

    return {
      source_updated_at: ingestedAt,
      customers_served: totalCustomers,
      customers_affected_reported: totalAffected,
      outages_reported: outages.length,
      outages,
    };
  }

  private async fetchV2(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const activeUrl = `${this.base}/api/Maps/activeOutages`;
    const summaryUrl = `${this.base}/api/Maps/summary`;

    const [activeResp, summaryResp] = await Promise.all([
      fetch(activeUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(this.timeoutMs) }),
      fetch(summaryUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(this.timeoutMs) }).catch(() => null),
    ]);

    if (!activeResp.ok) {
      throw new Error(`HTTP ${activeResp.status} ${activeResp.statusText} from ${activeUrl}`);
    }

    const rawOutages = unwrapValues<FuturaV2Outage>(await activeResp.json());
    let summaryRow: FuturaV2SummaryRow | null = null;
    if (summaryResp && summaryResp.ok) {
      try {
        const rows = unwrapValues<FuturaV2SummaryRow>(await summaryResp.json());
        summaryRow = rows[0] ?? null;
      } catch {
        // Optional summary endpoint
      }
    }

    const outages: NormalizedOutage[] = [];
    const seen = new Set<string>();
    let sumCust = 0;

    for (const item of rawOutages) {
      if (!item) continue;
      const location = this.validPoint(item.latitude, item.longitude);
      if (!location) continue;

      const custRaw =
        typeof item.affectedCustomers === 'number' && Number.isFinite(item.affectedCustomers)
          ? item.affectedCustomers
          : (item.totalImpactedCustomers ?? 0);
      const customers = Math.max(0, Math.round(Number(custRaw) || 0));
      sumCust += customers;

      const sourceOutageId =
        cleanText(item.caseNumber) ||
        stableHash(`${this.cfg.utility_id}:${location.lat}:${location.lng}:${item.startedOn ?? ''}`);
      if (seen.has(sourceOutageId)) continue;
      seen.add(sourceOutageId);

      const causeRaw = cleanText(item.cause ?? item.otherReason);
      const statusRaw = cleanText(item.crewStatus ?? item.status ?? (item.isCrewAssigned ? 'Crew Assigned' : null));
      const area = cleanText(item.county ?? item.region);
      const isPlanned = /planned|scheduled/i.test(`${item.status ?? ''} ${causeRaw ?? ''}`);
      const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

      outages.push({
        id: `${this.cfg.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.cfg.utility_id,
        utility_name: this.cfg.utility_name,
        source_platform: this.meta.source_platform,
        country: this.cfg.country,
        region: this.cfg.region,
        municipality: area || null,
        area: area || null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw),
        cause_raw: causeRaw || null,
        crew_status: normalizeCrewStatus(statusRaw),
        crew_status_raw: statusRaw || null,
        start_time: parseDotNetOrIsoDate(item.startedOn),
        etr: parseDotNetOrIsoDate(item.etor),
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const totalServed =
      typeof summaryRow?.totalCustomersServed === 'number' &&
      Number.isFinite(summaryRow.totalCustomersServed) &&
      summaryRow.totalCustomersServed > 0
        ? Math.round(summaryRow.totalCustomersServed)
        : null;
    const totalAffected =
      typeof summaryRow?.totalAffectedCustomers === 'number' &&
      Number.isFinite(summaryRow.totalAffectedCustomers)
        ? Math.max(0, Math.round(summaryRow.totalAffectedCustomers))
        : sumCust;

    return {
      source_updated_at: ingestedAt,
      customers_served: totalServed,
      customers_affected_reported: totalAffected,
      outages_reported: outages.length,
      outages,
    };
  }
}
