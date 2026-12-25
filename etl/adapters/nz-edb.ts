/**
 * New Zealand Electricity Distribution Business (EDB) Outage Adapters
 *
 * Direct official utility endpoints (no aggregators, no powercut.io):
 *   - NzVectorAdapter               (Vector — Greater Auckland)
 *   - NzOrionAdapter                (Orion NZ — Christchurch & Selwyn)
 *   - NzWellingtonElectricityAdapter(Wellington Electricity — Wellington/Hutt/Porirua)
 *   - NzWelNetworksAdapter          (WEL Networks — Hamilton & Waikato)
 *   - NzTopEnergyAdapter            (Top Energy — Far North)
 *   - NzCentralinesAdapter          (Centralines — Central Hawke's Bay)
 *   - NzNorthpowerAdapter           (Northpower — Whangarei & Kaipara; electricity only)
 *   - NzPccOutageAdapter            (MainPower NZ & Westpower — object-keyed PCC JSON)
 *   - NzEaNetworksAdapter           (EA Networks — Mid-Canterbury / Ashburton)
 *   - NzNetworkTasmanAdapter        (Network Tasman — Nelson & Tasman)
 *   - NzNetworkWaitakiAdapter       (Network Waitaki — North Otago; ArcGIS outSR=4326)
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import {
  cleanText,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';
import {
  extractNzGeometry,
  fetchNzJson,
  fetchNzText,
  isNzInactiveStatus,
  lookupNzLocalityGeo,
  makeNzPoint,
  nzPolygonCentroid,
  parseNzCustomerCount,
  parseNzDateTime,
  sanitizeNzPolygon,
} from '../utils/nz.ts';

function summarizeCustomers(outages: NormalizedOutage[]): number | null {
  const hasAny = outages.some((o) => o.customers_affected !== null);
  if (!hasAny) return null;
  return outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

// =============================================================================
// 1. VECTOR (nz-vector) — Greater Auckland
// =============================================================================

interface VectorConfigKeys {
  apikey: string;
  outageCentreApikey: string;
  fetchedAt: number;
}

const VECTOR_KEY_TTL_MS = 24 * 60 * 60 * 1000;
let cachedVectorKeys: VectorConfigKeys | null = null;

async function getVectorApiKeys(): Promise<{ apikey: string; outageCentreApikey: string }> {
  if (cachedVectorKeys && Date.now() - cachedVectorKeys.fetchedAt < VECTOR_KEY_TTL_MS) {
    return cachedVectorKeys;
  }
  const js = await fetchNzText('https://help.vector.co.nz/config.js', {
    origin: 'https://help.vector.co.nz',
    timeoutMs: 12_000,
  });
  if (!js) throw new Error('Failed to fetch Vector config.js');
  const apikey = js.match(/\bapikey\s*:\s*["']([^"']+)["']/)?.[1];
  const outageCentreApikey = js.match(/\boutageCentreApikey\s*:\s*["']([^"']+)["']/)?.[1];
  if (!apikey || !outageCentreApikey) {
    throw new Error('Could not parse public API keys from Vector config.js');
  }
  cachedVectorKeys = { apikey, outageCentreApikey, fetchedAt: Date.now() };
  return cachedVectorKeys;
}

interface GeoJsonFC {
  type?: string;
  features?: Array<{
    id?: string | number;
    properties?: Record<string, unknown>;
    geometry?: unknown;
  }>;
}

export class NzVectorAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-vector',
    utility_name: 'Vector (Auckland)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-vector',
    bbox: [174.1, -37.25, 175.3, -36.05],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const { apikey, outageCentreApikey } = await getVectorApiKeys();
    const origin = 'https://help.vector.co.nz';

    const [unplannedFc, plannedFc] = await Promise.all([
      fetchNzJson<GeoJsonFC>(
        'https://outagereporter.api.vector.co.nz/outagereporter/outages/shapes',
        { origin, headers: { apikey }, timeoutMs: 15_000 }
      ),
      fetchNzJson<GeoJsonFC>(
        'https://outage-centre.api.vector.co.nz/v1/outages/planned-outages/shapes',
        { origin, headers: { apikey: outageCentreApikey }, timeoutMs: 15_000, allow404: true }
      ).catch(() => null),
    ]);

    const dedup = new Map<string, NormalizedOutage>();

    const ingest = (fc: GeoJsonFC | null, isPlannedFeed: boolean) => {
      const features = Array.isArray(fc?.features) ? fc.features : [];
      for (const feat of features) {
        const props = feat.properties ?? {};
        const rawType = cleanText(props.outageType);
        if (!isPlannedFeed && rawType?.toLowerCase() === 'planned') continue;

        const { location, polygon } = extractNzGeometry(feat.geometry);
        if (!location && !polygon) continue;

        const outageType: OutageType =
          isPlannedFeed || rawType?.toLowerCase() === 'planned' ? 'planned' : 'unplanned';
        const sourceId = stableHash(
          `${outageType}|${location?.lat ?? ''},${location?.lng ?? ''}|${polygon?.coordinates[0]?.length ?? 0}`
        );
        if (dedup.has(sourceId)) continue;

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: 'Auckland',
          area: null,
          outage_type: outageType,
          customers_affected: null,
          customers_affected_masked: false,
          cause_category: normalizeCause(null, outageType),
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon,
        });
      }
    };

    ingest(unplannedFc, false);
    ingest(plannedFc, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 2. ORION NZ (nz-orion) — Christchurch & Selwyn
// =============================================================================

interface OrionRecord {
  Id?: number | string;
  IncidentRef?: string | null;
  MaxNumberOff?: number | null;
  NumPlanned?: number | null;
  TotalNumberOff?: number | null;
  PlannedStart?: string | null;
  PlannedEnd?: string | null;
  TimeDown?: string | null;
  EstTimeUp?: string | null;
  PublicComments?: string | null;
  OutageCause?: string | null;
  State?: string | null;
  Planned?: boolean | null;
  Published?: boolean | null;
  JobStatus?: string | null;
  Areas?: string | null;
  Latitude?: number | null;
  Longitude?: number | null;
  Centroid?: { Latitude?: number | null; Longitude?: number | null } | null;
}

interface OrionPayload {
  CurrentOutages?: OrionRecord[];
  PlannedOutages?: OrionRecord[];
  TimeStamp?: string | null;
}

export class NzOrionAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-orion',
    utility_name: 'Orion New Zealand (Christchurch)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-orion',
    bbox: [171.3, -44.0, 173.2, -43.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchNzJson<OrionPayload>(
      'https://www.oriongroup.co.nz/outages-and-support/outages/refresh-outages',
      {
        referer: 'https://www.oriongroup.co.nz/outages-and-support/outages',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        timeoutMs: 16_000,
      }
    );
    if (!data || typeof data !== 'object') {
      throw new Error('Orion NZ returned empty payload');
    }

    const sourceUpdatedAt = parseNzDateTime(data.TimeStamp) ?? ingestedAt;
    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();

    const ingest = (rows: OrionRecord[] | undefined, isPlannedList: boolean) => {
      for (const r of rows ?? []) {
        if (r.Published === false) continue;
        const state = cleanText(r.State);
        const jobStatus = cleanText(r.JobStatus);
        if (isPlannedList) {
          // Orion marks scheduled future planned jobs with State='CLOSED'; only drop Cancelled/expired.
          if (/cancel/i.test(`${state ?? ''} ${jobStatus ?? ''}`)) continue;
        } else {
          if (isNzInactiveStatus(state, r.PublicComments)) continue;
        }

        const outageType: OutageType = isPlannedList || r.Planned ? 'planned' : 'unplanned';
        const startTime = parseNzDateTime(outageType === 'planned' ? (r.PlannedStart ?? r.TimeDown) : (r.TimeDown ?? r.PlannedStart));
        const etr = parseNzDateTime(outageType === 'planned' ? (r.PlannedEnd ?? r.EstTimeUp) : (r.EstTimeUp ?? r.PlannedEnd));

        if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

        const rawCust = outageType === 'planned'
          ? (r.NumPlanned ?? r.MaxNumberOff ?? r.TotalNumberOff)
          : (r.TotalNumberOff ?? r.MaxNumberOff);
        const { count: customers, masked } = parseNzCustomerCount(rawCust);

        const area = cleanText(r.Areas);
        const loc =
          makeNzPoint(r.Latitude, r.Longitude) ??
          makeNzPoint(r.Centroid?.Latitude, r.Centroid?.Longitude) ??
          lookupNzLocalityGeo(area, { lat: -43.5321, lng: 172.6362 }).location;

        const sourceId = cleanText(r.IncidentRef) ?? (r.Id !== undefined ? String(r.Id) : stableHash(`${area}|${startTime}`));
        if (dedup.has(sourceId)) continue;

        const causeRaw = cleanText(r.OutageCause) ?? cleanText(r.PublicComments);
        const locality = lookupNzLocalityGeo(area, null).locality ?? 'Christchurch';

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: locality,
          area,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(jobStatus ?? state),
          crew_status_raw: jobStatus ?? state,
          start_time: startTime,
          etr,
          source_updated_at: sourceUpdatedAt,
          ingested_at: ingestedAt,
          location: loc,
          polygon: null,
        });
      }
    };

    ingest(data.CurrentOutages, false);
    ingest(data.PlannedOutages, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 3. WELLINGTON ELECTRICITY (nz-welectricity)
// =============================================================================

interface WellingtonPayload {
  unplannedOutages?: Array<Record<string, unknown>>;
  plannedOutages?: Array<Record<string, unknown>>;
}

export class NzWellingtonElectricityAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-welectricity',
    utility_name: 'Wellington Electricity',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-welectricity',
    bbox: [174.6, -41.45, 175.3, -40.95],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchNzJson<WellingtonPayload>(
      'https://www.welectricity.co.nz/outages/getalloutages',
      { origin: 'https://www.welectricity.co.nz', timeoutMs: 16_000 }
    );
    if (!data || typeof data !== 'object') {
      throw new Error('Wellington Electricity returned empty payload');
    }

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    const ingest = (rows: Array<Record<string, unknown>> | undefined, isPlanned: boolean) => {
      for (const r of rows ?? []) {
        const status = cleanText(r.status);
        const timeStatus = cleanText(r.timeBasedStatus);
        if (isNzInactiveStatus(status)) continue;
        if (timeStatus?.toLowerCase() === 'recent') continue;

        const useAlt = Number(r.useAlternateDate) === 1;
        const startTime = parseNzDateTime(
          isPlanned
            ? (useAlt ? r.alternateStartDateTime : r.outageStartDateTime)
            : r.timeOfFault
        );
        const etr = parseNzDateTime(
          isPlanned
            ? (useAlt ? r.alternateEndDateTime : r.outageEndDateTime)
            : r.lastUpdatedEta
        );
        if (isPlanned && etr && Date.parse(etr) < nowMs) continue;

        const updatedAt = parseNzDateTime(r.lastUpdatedTime) ?? startTime;
        if (updatedAt) {
          const ms = Date.parse(updatedAt);
          if (ms > latestMs) latestMs = ms;
        }

        const { count: customers, masked } = parseNzCustomerCount(
          isPlanned ? r.customersAffected : r.lastUpdatedCustomersAffected
        );
        const locObj = (r.location ?? {}) as Record<string, unknown>;
        const suburbs = cleanText(r.suburbsText);
        const location =
          makeNzPoint(locObj.lat, locObj.lng) ??
          lookupNzLocalityGeo(suburbs, { lat: -41.2865, lng: 174.7762 }).location;

        const sourceId = `${isPlanned ? 'P' : 'U'}-${String(r.id ?? stableHash(`${suburbs}|${startTime}`))}`;
        if (dedup.has(sourceId)) continue;

        const causeRaw = cleanText(isPlanned ? r.reasonForOutage : r.lastUpdatedComments);
        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: lookupNzLocalityGeo(suburbs, null).locality ?? 'Wellington',
          area: suburbs,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(status),
          crew_status_raw: status,
          start_time: startTime,
          etr,
          source_updated_at: updatedAt ?? ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon: null,
        });
      }
    };

    ingest(data.unplannedOutages, false);
    ingest(data.plannedOutages, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 4. WEL NETWORKS (nz-wel) — Hamilton & Waikato
// =============================================================================

interface WelPayload {
  payload?: {
    groupedFaults?: Array<{
      lat?: number;
      lng?: number;
      geometry?: Array<{ lat?: number; lng?: number }>;
      incidents?: Array<{
        incidentReference?: string;
        start?: string;
        end?: string;
        reason?: string;
        street?: string;
        suburb?: string;
        status?: number;
        faultType?: number;
        propertiesAffected?: number;
      }>;
    }>;
  };
}

export class NzWelNetworksAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-wel',
    utility_name: 'WEL Networks (Waikato)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-wel-ourpower',
    bbox: [174.6, -38.1, 175.6, -37.2],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchNzJson<WelPayload>(
      'https://server.ourpower.co.nz/api/?FETCH_GROUPED_FAULTS',
      {
        method: 'POST',
        origin: 'https://outages.wel.co.nz',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          application: 'outages',
          emit: true,
          type: 'FETCH_GROUPED_FAULTS',
        }),
        timeoutMs: 16_000,
      }
    );

    const groups = data?.payload?.groupedFaults ?? [];
    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();

    for (const grp of groups) {
      const { location: geomLoc, polygon } = extractNzGeometry(grp.geometry, grp.lat, grp.lng);
      for (const inc of grp.incidents ?? []) {
        const startTime = parseNzDateTime(inc.start);
        const etr = parseNzDateTime(inc.end);
        // Drop ended/restored incidents whose end time is already in the past
        if (etr && Date.parse(etr) < nowMs) continue;

        const reason = cleanText(inc.reason);
        const outageType: OutageType =
          inc.faultType === 1 || /maint|plan/i.test(reason ?? '') ? 'planned' : 'unplanned';
        const area = cleanText([inc.street, inc.suburb].filter(Boolean).join(', '));
        const localityLookup = lookupNzLocalityGeo(area, { lat: -37.787, lng: 175.2793 });
        const location = geomLoc ?? localityLookup.location;

        const sourceId =
          cleanText(inc.incidentReference) ?? stableHash(`${area}|${startTime}|${location?.lat}`);
        if (dedup.has(sourceId)) continue;

        const { count: customers, masked } = parseNzCustomerCount(inc.propertiesAffected);

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: localityLookup.locality ?? 'Hamilton',
          area,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(reason, outageType),
          cause_raw: reason,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: startTime,
          etr,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon,
        });
      }
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 5. TOP ENERGY (nz-topenergy) — Far North
// =============================================================================

export class NzTopEnergyAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-topenergy',
    utility_name: 'Top Energy (Far North)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-topenergy',
    bbox: [172.6, -35.65, 174.4, -34.35],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const data = await fetchNzJson<unknown>('https://outages.topenergy.co.nz/api/outages', {
      origin: 'https://outages.topenergy.co.nz',
      timeoutMs: 15_000,
    });

    if (!data || (typeof data === 'object' && (data as Record<string, unknown>).no_results === true)) {
      return {
        source_updated_at: ingestedAt,
        customers_served: null,
        customers_affected_reported: 0,
        outages_reported: 0,
        outages: [],
      };
    }

    const rows: Array<Record<string, unknown>> = Array.isArray(data)
      ? (data as Array<Record<string, unknown>>)
      : Object.values(data as Record<string, unknown>).flatMap((v) =>
          Array.isArray(v) ? (v as Array<Record<string, unknown>>) : []
        );

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();

    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      const status = cleanText(r.status ?? r.Status);
      if (isNzInactiveStatus(status)) continue;

      const rawType = cleanText(r.type ?? r.outageType ?? r.category);
      const outageType: OutageType = /plan|sched|maint/i.test(rawType ?? '') ? 'planned' : 'unplanned';
      const startTime = parseNzDateTime(r.startTime ?? r.start_time ?? r.start);
      const etr = parseNzDateTime(r.etr ?? r.endTime ?? r.end_time ?? r.estimatedRestoration);
      if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

      const area = cleanText(r.area ?? r.suburb ?? r.location ?? r.title ?? r.name);
      const { location: geomLoc, polygon } = extractNzGeometry(
        r.geometry ?? r.polygon,
        r.lat ?? r.latitude,
        r.lng ?? r.lon ?? r.longitude
      );
      const locLookup = lookupNzLocalityGeo(area, { lat: -35.2283, lng: 173.9478 });
      const location = geomLoc ?? locLookup.location;

      const rawId = r.id ?? r.outageId ?? r.reference;
      const sourceId = rawId !== undefined && rawId !== null ? String(rawId) : stableHash(`${area}|${startTime}`);
      if (dedup.has(sourceId)) continue;

      const { count: customers, masked } = parseNzCustomerCount(
        r.customersAffected ?? r.customers_affected ?? r.customers ?? r.icps
      );
      const causeRaw = cleanText(r.cause ?? r.reason);

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: locLookup.locality ?? 'Kerikeri',
        area,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: masked,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(status),
        crew_status_raw: status,
        start_time: startTime,
        etr,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 6. CENTRALINES (nz-centralines) — Central Hawke's Bay
// =============================================================================

interface CentralinesRecord {
  outageID?: string;
  outageType?: string;
  outageStatus?: string;
  isPlanned?: boolean;
  outageState?: string;
  interruptionReason?: string;
  utilityType?: string;
  customersOff?: number;
  areaAffected?: string;
  startTime?: string;
  finishTime?: string;
  lastUpdatedTime?: string;
  outageWindows?: Array<{
    status?: string;
    outageArea?: number[][][];
  }>;
}

export class NzCentralinesAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-centralines',
    utility_name: 'Centralines (Central Hawke\x27s Bay)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-unison-umbraco',
    bbox: [176.0, -40.45, 177.0, -39.75],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const rows = await fetchNzJson<CentralinesRecord[]>(
      'https://www.centralines.co.nz/api/outages',
      { origin: 'https://www.centralines.co.nz', timeoutMs: 16_000 }
    );
    if (!Array.isArray(rows)) {
      throw new Error('Centralines /api/outages did not return an array');
    }

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const r of rows) {
      if (r.utilityType && r.utilityType.toLowerCase() !== 'electricity') continue;
      const status = cleanText(r.outageStatus);
      const state = cleanText(r.outageState);
      if (isNzInactiveStatus(status)) continue;
      if (state?.toLowerCase() === 'recent') continue;

      const outageType: OutageType =
        r.isPlanned || /plan/i.test(r.outageType ?? '') ? 'planned' : 'unplanned';
      const startTime = parseNzDateTime(r.startTime);
      const etr = parseNzDateTime(r.finishTime);
      if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

      const updatedAt = parseNzDateTime(r.lastUpdatedTime) ?? startTime;
      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (ms > latestMs) latestMs = ms;
      }

      let polygon: GeoPolygon | null = null;
      for (const win of r.outageWindows ?? []) {
        if (Array.isArray(win.outageArea) && win.outageArea.length > 0) {
          const candidate = sanitizeNzPolygon(win.outageArea);
          if (candidate) {
            polygon = candidate;
            break;
          }
        }
      }

      const area = cleanText(r.areaAffected);
      const locLookup = lookupNzLocalityGeo(area, { lat: -39.995, lng: 176.5558 });
      const location = nzPolygonCentroid(polygon) ?? locLookup.location;

      const sourceId = cleanText(r.outageID) ?? stableHash(`${area}|${startTime}`);
      if (dedup.has(sourceId)) continue;

      const { count: customers, masked } = parseNzCustomerCount(r.customersOff);
      const causeRaw = cleanText(r.interruptionReason);

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: locLookup.locality ?? 'Waipukurau',
        area,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: masked,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(status),
        crew_status_raw: status,
        start_time: startTime,
        etr,
        source_updated_at: updatedAt ?? ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 7. NORTHPOWER (nz-northpower) — Whangarei & Kaipara (Livewire home snapshot)
// =============================================================================

function unwrapLivewire(val: unknown): unknown {
  if (
    Array.isArray(val) &&
    val.length === 2 &&
    val[1] &&
    typeof val[1] === 'object' &&
    !Array.isArray(val[1]) &&
    's' in (val[1] as Record<string, unknown>)
  ) {
    return unwrapLivewire(val[0]);
  }
  if (Array.isArray(val)) return val.map(unwrapLivewire);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = unwrapLivewire(v);
    }
    return out;
  }
  return val;
}

export class NzNorthpowerAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-northpower',
    utility_name: 'Northpower (Whangarei & Kaipara)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-northpower-livewire',
    bbox: [173.4, -36.35, 174.7, -35.4],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const html = await fetchNzText('https://outages.northpower.nz/', {
      origin: 'https://outages.northpower.nz',
      timeoutMs: 16_000,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*' },
    });
    if (!html) throw new Error('Northpower returned empty HTML');

    let homeData: Record<string, unknown> | null = null;
    const snapRe = /wire:snapshot="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = snapRe.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(decodeHtmlEntities(m[1])) as {
          memo?: { name?: string };
          data?: Record<string, unknown>;
        };
        if (parsed.memo?.name === 'home' && parsed.data) {
          homeData = unwrapLivewire(parsed.data) as Record<string, unknown>;
          break;
        }
      } catch {
        // Skip non-matching snapshots
      }
    }

    if (!homeData) {
      throw new Error('Could not find Livewire home snapshot on Northpower page');
    }

    const plannedRaw = homeData.plannedElectricityOutages;
    const plannedItems: Array<Record<string, unknown>> = [];
    const collectObjects = (node: unknown) => {
      if (Array.isArray(node)) {
        for (const item of node) collectObjects(item);
      } else if (node && typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if ('caseNumber' in obj || 'incidentRef' in obj || 'title' in obj) {
          plannedItems.push(obj);
        } else {
          for (const v of Object.values(obj)) collectObjects(v);
        }
      }
    };
    collectObjects(plannedRaw);

    const unplannedItems: Array<Record<string, unknown>> = Array.isArray(
      homeData.unplannedElectricityOutages
    )
      ? (homeData.unplannedElectricityOutages as Array<Record<string, unknown>>)
      : [];

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    const ingest = (items: Array<Record<string, unknown>>, isPlanned: boolean) => {
      for (const r of items) {
        if (!r || typeof r !== 'object') continue;
        const status = cleanText(r.trackerStatus ?? r.publicStatus ?? r.status);
        if (isNzInactiveStatus(status, cleanText(r.publicNotes))) continue;

        const outageType: OutageType = isPlanned ? 'planned' : 'unplanned';
        const startTime = parseNzDateTime(isPlanned ? r.outageStartDate : r.faultStartTime);
        const etr = parseNzDateTime(isPlanned ? r.outageEndDate : r.publicETR);
        if (isPlanned && etr && Date.parse(etr) < nowMs) continue;

        const updatedAt = parseNzDateTime(r.updatedDate) ?? startTime;
        if (updatedAt) {
          const ms = Date.parse(updatedAt);
          if (ms > latestMs) latestMs = ms;
        }

        const locObj = (r.location ?? {}) as Record<string, unknown>;
        const fc = locObj.geometry as GeoJsonFC | undefined;
        const firstGeom = Array.isArray(fc?.features) ? fc.features[0]?.geometry : undefined;
        const { location: geomLoc, polygon } = extractNzGeometry(firstGeom);

        const title = cleanText(r.title);
        const area = cleanText(r.localityDescription) ?? title;
        const locLookup = lookupNzLocalityGeo(`${title ?? ''} ${area ?? ''}`, {
          lat: -35.7275,
          lng: 174.3166,
        });
        const location = geomLoc ?? locLookup.location;

        const sourceId =
          cleanText(r.incidentRef ?? r.caseNumber) ?? stableHash(`${title}|${startTime}`);
        if (dedup.has(sourceId)) continue;

        const { count: customers, masked } = parseNzCustomerCount(
          r.publicCustomerCount ?? r.customerCount
        );
        const causeRaw = cleanText(isPlanned ? r.shutdownReason : r.publicCause);

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: locLookup.locality ?? 'Whangārei',
          area: title ?? area,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(status),
          crew_status_raw: status,
          start_time: startTime,
          etr,
          source_updated_at: updatedAt ?? ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon,
        });
      }
    };

    // Electricity feeds only (unplannedFibreOutages is intentionally ignored)
    ingest(unplannedItems, false);
    ingest(plannedItems, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 8 & 9. MAINPOWER NZ (nz-mainpower) & WESTPOWER (nz-westpower) — PCC JSON
// =============================================================================

export interface NzPccAdapterConfig {
  utility_id: string;
  utility_name: string;
  url: string;
  origin: string;
  bbox: [number, number, number, number];
  fallbackCenter: GeoPoint;
  defaultMunicipality: string;
}

interface PccJob {
  JobId?: string;
  Type?: string;
  Status?: string;
  Reason?: string | null;
  Updates?: string | null;
  WebNotes?: string | null;
  Area?: string | null;
  Substation?: string | null;
  CustomersOff?: number | null;
  ActualStartTime?: string | null;
  ActualEndTime?: string | null;
  PlannedStartTime?: string | null;
  PlannedEndTime?: string | null;
  AlternateStartTime?: string | null;
  AlternateEndTime?: string | null;
  'Using-Alt-Date'?: boolean | number | null;
  'Estimated-Restore-Time'?: string | null;
  Place?: { summary?: string | null; towns?: string[] } | null;
  plans?: Record<string, { properties?: Record<string, unknown>; geometry?: unknown }>;
}

export class NzPccOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: NzPccAdapterConfig;

  constructor(config: NzPccAdapterConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: 'NZ',
      region: 'NZ-ALL',
      source_platform: 'nz-pcc-json',
      bbox: config.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const raw = await fetchNzJson<Record<string, unknown>>(this.cfg.url, {
      origin: this.cfg.origin,
      timeoutMs: 16_000,
    });
    if (!raw || typeof raw !== 'object') {
      throw new Error(`${this.meta.utility_id} returned empty payload`);
    }

    const root = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as {
      current_outages?: Record<string, PccJob>;
      planned_jobs?: Record<string, PccJob>;
    };

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();

    const ingestMap = (jobMap: Record<string, PccJob> | undefined, isPlannedBucket: boolean) => {
      if (!jobMap || typeof jobMap !== 'object') return;
      for (const [key, job] of Object.entries(jobMap)) {
        if (!job || typeof job !== 'object') continue;
        const status = cleanText(job.Status);
        if (isNzInactiveStatus(status, cleanText(job.Updates ?? job.WebNotes))) continue;

        const outageType: OutageType =
          isPlannedBucket || /plan/i.test(job.Type ?? '') ? 'planned' : 'unplanned';

        const useAlt = Boolean(job['Using-Alt-Date']);
        const startTime = parseNzDateTime(
          outageType === 'planned'
            ? (useAlt ? (job.AlternateStartTime ?? job.PlannedStartTime) : (job.PlannedStartTime ?? job.ActualStartTime))
            : (job.ActualStartTime ?? job.PlannedStartTime)
        );
        const etr = parseNzDateTime(
          outageType === 'planned'
            ? (useAlt ? (job.AlternateEndTime ?? job.PlannedEndTime) : (job.PlannedEndTime ?? job.ActualEndTime))
            : (job['Estimated-Restore-Time'] ?? job.ActualEndTime ?? job.PlannedEndTime)
        );
        if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

        let location: GeoPoint | null = null;
        let polygon: GeoPolygon | null = null;
        if (job.plans && typeof job.plans === 'object') {
          for (const plan of Object.values(job.plans)) {
            const props = plan?.properties ?? {};
            const res = extractNzGeometry(plan?.geometry, props.Lat ?? props.lat, props.Lon ?? props.lng);
            if (res.polygon || res.location) {
              polygon = res.polygon;
              location = res.location;
              break;
            }
          }
        }

        const area = cleanText(job.Place?.summary ?? job.Area ?? job.Substation);
        const locLookup = lookupNzLocalityGeo(
          `${area ?? ''} ${job.Place?.towns?.join(' ') ?? ''} ${job.Substation ?? ''}`,
          this.cfg.fallbackCenter
        );
        if (!location) location = locLookup.location;

        const sourceId = cleanText(job.JobId) ?? key;
        if (dedup.has(sourceId)) continue;

        const { count: customers, masked } = parseNzCustomerCount(job.CustomersOff);
        const causeRaw = cleanText(job.Reason ?? job.WebNotes);

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: locLookup.locality ?? this.cfg.defaultMunicipality,
          area,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(status),
          crew_status_raw: status,
          start_time: startTime,
          etr,
          source_updated_at: ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon,
        });
      }
    };

    // Current outages take precedence over planned_jobs when active work appears in both
    ingestMap(root.current_outages, false);
    ingestMap(root.planned_jobs, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 10. EA NETWORKS (nz-eanetworks) — Mid-Canterbury / Ashburton
// =============================================================================

interface EaNetworksPayload {
  outages?: Array<{
    outage_id?: string;
    incident_id?: string;
    name?: string;
    outage_type?: string;
    status?: string;
    latitude?: number;
    longitude?: number;
    start_time?: string;
    estimated_end_time?: string;
    reason?: string;
    current_affected_customers?: number;
    total_affected_customers?: number;
    updated_at?: string;
    polygon?: unknown;
    streets_affected?: string;
  }>;
}

export class NzEaNetworksAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-eanetworks',
    utility_name: 'EA Networks (Mid-Canterbury)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-eanetworks',
    bbox: [170.8, -44.2, 172.3, -43.3],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const origin = 'https://outages-eanetworks-co-nz.vercel.app';

    const [currentData, plannedData] = await Promise.all([
      fetchNzJson<EaNetworksPayload>(`${origin}/api/get-outages?tab=current`, {
        origin,
        timeoutMs: 15_000,
      }),
      fetchNzJson<EaNetworksPayload>(`${origin}/api/get-outages?tab=planned`, {
        origin,
        timeoutMs: 15_000,
        allow404: true,
      }).catch(() => null),
    ]);

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    const ingest = (payload: EaNetworksPayload | null, isPlannedTab: boolean) => {
      for (const r of payload?.outages ?? []) {
        const status = cleanText(r.status);
        if (isNzInactiveStatus(status)) continue;

        const outageType: OutageType =
          isPlannedTab || /plan/i.test(r.outage_type ?? '') ? 'planned' : 'unplanned';
        // EA Networks timestamps are naive UTC
        const startTime = parseNzDateTime(r.start_time, { naiveIsUtc: true });
        const etr = parseNzDateTime(r.estimated_end_time, { naiveIsUtc: true });
        if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

        const updatedAt = parseNzDateTime(r.updated_at, { naiveIsUtc: true }) ?? startTime;
        if (updatedAt) {
          const ms = Date.parse(updatedAt);
          if (ms > latestMs) latestMs = ms;
        }

        const area = cleanText(r.name ?? r.streets_affected);
        const { location: geomLoc, polygon } = extractNzGeometry(r.polygon, r.latitude, r.longitude);
        const locLookup = lookupNzLocalityGeo(area, { lat: -43.9008, lng: 171.7492 });
        const location = geomLoc ?? locLookup.location;

        const sourceId = cleanText(r.outage_id ?? r.incident_id) ?? stableHash(`${area}|${startTime}`);
        if (dedup.has(sourceId)) continue;

        const rawCust = outageType === 'planned'
          ? (r.total_affected_customers ?? r.current_affected_customers)
          : (r.current_affected_customers ?? r.total_affected_customers);
        const { count: customers, masked } = parseNzCustomerCount(rawCust);
        const causeRaw = cleanText(r.reason);

        dedup.set(sourceId, {
          id: `${this.meta.utility_id}:${sourceId}`,
          source_outage_id: sourceId,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'NZ',
          region: 'NZ-ALL',
          municipality: locLookup.locality ?? 'Ashburton',
          area,
          outage_type: outageType,
          customers_affected: customers,
          customers_affected_masked: masked,
          cause_category: normalizeCause(causeRaw, outageType),
          cause_raw: causeRaw,
          crew_status: normalizeCrewStatus(status),
          crew_status_raw: status,
          start_time: startTime,
          etr,
          source_updated_at: updatedAt ?? ingestedAt,
          ingested_at: ingestedAt,
          location,
          polygon,
        });
      }
    };

    ingest(currentData, false);
    ingest(plannedData, true);

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 11. NETWORK TASMAN (nz-networktasman) — Nelson & Tasman
// =============================================================================

interface NetworkTasmanRecord {
  OutageReference?: number | string;
  OutageType?: string;
  OutageArea?: string;
  OutageAreaDetails?: string;
  StartTime?: string;
  FinishTime?: string;
  AltStartTime?: string;
  AltFinishTime?: string;
  PlannedAltEnabled?: boolean;
  CustomersAffected?: number;
  Reason?: string;
  LastUpdated?: string;
  AlertStatus?: string;
  Restored?: boolean;
}

export class NzNetworkTasmanAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-networktasman',
    utility_name: 'Network Tasman (Nelson & Tasman)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'nz-networktasman',
    bbox: [172.0, -42.0, 173.7, -40.5],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const rows = await fetchNzJson<NetworkTasmanRecord[]>('https://networktasman.co.nz/outages.json', {
      origin: 'https://networktasman.co.nz',
      timeoutMs: 15_000,
    });
    if (!Array.isArray(rows)) {
      throw new Error('Network Tasman outages.json did not return an array');
    }

    const nowMs = Date.now();
    const dedup = new Map<string, NormalizedOutage>();
    let latestMs = 0;

    for (const r of rows) {
      if (r.Restored === true) continue;
      const status = cleanText(r.AlertStatus);
      if (isNzInactiveStatus(status)) continue;

      const outageType: OutageType = /plan/i.test(r.OutageType ?? '') ? 'planned' : 'unplanned';
      const useAlt = r.PlannedAltEnabled === true;
      const startTime = parseNzDateTime(useAlt ? (r.AltStartTime ?? r.StartTime) : r.StartTime);
      const etr = parseNzDateTime(useAlt ? (r.AltFinishTime ?? r.FinishTime) : r.FinishTime);
      if (outageType === 'planned' && etr && Date.parse(etr) < nowMs) continue;

      const updatedAt = parseNzDateTime(r.LastUpdated) ?? startTime;
      if (updatedAt) {
        const ms = Date.parse(updatedAt);
        if (ms > latestMs) latestMs = ms;
      }

      const area = cleanText(r.OutageArea ?? r.OutageAreaDetails);
      const locLookup = lookupNzLocalityGeo(
        `${r.OutageArea ?? ''} ${r.OutageAreaDetails ?? ''}`,
        { lat: -41.2706, lng: 173.284 }
      );

      const sourceId =
        r.OutageReference !== undefined && r.OutageReference !== null
          ? String(r.OutageReference)
          : stableHash(`${area}|${startTime}`);
      if (dedup.has(sourceId)) continue;

      const { count: customers, masked } = parseNzCustomerCount(r.CustomersAffected);
      const causeRaw = cleanText(r.Reason);

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: locLookup.locality ?? 'Nelson',
        area,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: masked,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: status,
        start_time: startTime,
        etr,
        source_updated_at: updatedAt ?? ingestedAt,
        ingested_at: ingestedAt,
        location: locLookup.location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: summarizeCustomers(outages),
      outages_reported: outages.length,
      outages,
    };
  }
}

// =============================================================================
// 12. NETWORK WAITAKI (nz-networkwaitaki) — North Otago (ArcGIS outSR=4326)
// =============================================================================

interface WaitakiArcGisResponse {
  error?: { message?: string };
  features?: Array<{
    attributes?: {
      OBJECTID?: number;
      Type_of_Outage?: string | null;
      Outage_Description?: string | null;
      Start_Time?: number | null;
      End_Time?: number | null;
      Outage_AreasAffected?: string | null;
    };
    geometry?: { rings?: number[][][] } | null;
  }>;
}

export class NzNetworkWaitakiAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'nz-networkwaitaki',
    utility_name: 'Network Waitaki (North Otago)',
    country: 'NZ',
    region: 'NZ-ALL',
    source_platform: 'arcgis',
    bbox: [169.6, -45.4, 171.3, -44.3],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const nowMs = Date.now();
    // Format UTC timestamp for ArcGIS SQL so we only download active/future non-draft rows
    const nowSql = new Date(nowMs).toISOString().slice(0, 19).replace('T', ' ');
    const params = new URLSearchParams({
      where: `Type_of_Outage <> 'Planned Outage - Draft' AND (End_Time IS NULL OR End_Time >= TIMESTAMP '${nowSql}')`,
      // Deliberately omit ICP_List
      outFields: 'OBJECTID,Type_of_Outage,Outage_Description,Start_Time,End_Time,Outage_AreasAffected',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    });

    const url =
      'https://services8.arcgis.com/Xtzo44ZyGkbH7Z7m/arcgis/rest/services/Outage_Area_Creator_Public_View/FeatureServer/0/query?' +
      params.toString();

    const data = await fetchNzJson<WaitakiArcGisResponse>(url, {
      origin: 'https://www.networkwaitaki.co.nz',
      timeoutMs: 18_000,
    });
    if (!data || data.error) {
      throw new Error(`Network Waitaki ArcGIS error: ${data?.error?.message ?? 'empty'}`);
    }

    const dedup = new Map<string, NormalizedOutage>();

    for (const feat of data.features ?? []) {
      const a = feat.attributes ?? {};
      const typeStr = cleanText(a.Type_of_Outage);
      if (typeStr && /draft/i.test(typeStr)) continue;

      const startTime = parseNzDateTime(a.Start_Time);
      const etr = parseNzDateTime(a.End_Time);
      if (etr && Date.parse(etr) < nowMs) continue;

      const outageType: OutageType = /unplanned/i.test(typeStr ?? '') ? 'unplanned' : 'planned';
      const area = cleanText(a.Outage_AreasAffected ?? a.Outage_Description);
      const { location: geomLoc, polygon } = extractNzGeometry(feat.geometry);
      const locLookup = lookupNzLocalityGeo(
        `${a.Outage_AreasAffected ?? ''} ${a.Outage_Description ?? ''}`,
        { lat: -45.0975, lng: 170.9704 }
      );
      const location = geomLoc ?? locLookup.location;

      const sourceId = a.OBJECTID !== undefined ? String(a.OBJECTID) : stableHash(`${area}|${startTime}`);
      if (dedup.has(sourceId)) continue;

      const causeRaw = cleanText(a.Outage_Description);

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: locLookup.locality ?? 'Ōamaru',
        area,
        outage_type: outageType,
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: startTime,
        etr,
        source_updated_at: ingestedAt,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
