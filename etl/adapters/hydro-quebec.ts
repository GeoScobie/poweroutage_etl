/**
 * Hydro-Québec Adapter (Quebec, Canada)
 *
 * Protocol:
 * 1. GET https://pannes.hydroquebec.com/pannes/donnees/v3_0/bisversion.json -> "YYYYMMDDHHmmss"
 * 2. GET https://pannes.hydroquebec.com/pannes/donnees/v3_0/bismarkers{version}.json
 *
 * Each tuple in `pannes`:
 * [0] customersAffected (number)
 * [1] startTime local America/Toronto ("YYYY-MM-DD HH:mm:ss")
 * [2] etr local America/Toronto ("YYYY-MM-DD HH:mm:ss" or "")
 * [3] type ("P" = unplanned outage / panne, "I" = planned interruption)
 * [4] coordinates JSON string "[lng, lat]"
 * [5] crewStatusCode ("N"=no crew, "A"=assigned, "L"=on site / working, "R"=restoring)
 * [6] causeGroupCode ("1".."7" or "")
 * [7] causeSubCode ("11".."79" or "")
 * [8] municipalityCode (string)
 * [9] messageCode (string)
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  CrewStatusCategory,
  GeoPoint,
  NormalizedCauseCategory,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchJson } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  stableHash,
} from '../utils/normalize.ts';

const HQ_BASE = 'https://pannes.hydroquebec.com/pannes/donnees/v3_0';
const HQ_TZ = 'America/Toronto';

interface HydroQuebecMarkers {
  messages?: Record<string, string>;
  pannes?: Array<Array<string | number>>;
}

const HQ_CAUSE_MAP: Record<string, { label: string; category: NormalizedCauseCategory }> = {
  '1': { label: 'Equipment failure', category: 'equipment' },
  '2': { label: 'Weather conditions', category: 'weather' },
  '3': { label: 'External accident / third-party damage', category: 'vehicle' },
  '4': { label: 'Vegetation / tree contact', category: 'vegetation' },
  '5': { label: 'Equipment / system incident', category: 'equipment' },
  '6': { label: 'Planned maintenance / work', category: 'planned_maintenance' },
  '7': { label: 'Wildlife / animal contact', category: 'wildlife' },
};

const HQ_SUBCAUSE_LABELS: Record<string, string> = {
  '11': 'Equipment failure',
  '12': 'Underground equipment failure',
  '21': 'High winds',
  '22': 'Freezing rain / ice',
  '23': 'Lightning',
  '24': 'Heavy snow',
  '31': 'Vehicle collision with pole/equipment',
  '32': 'Third-party excavation / construction damage',
  '33': 'Emergency services / public safety request',
  '41': 'Tree or branch contact with power lines',
  '51': 'Equipment failure on distribution network',
  '52': 'Equipment failure on transmission network',
  '54': 'Transformer or protective device failure',
  '61': 'Planned service maintenance',
  '62': 'Planned network upgrade / construction',
  '63': 'Planned equipment replacement',
  '71': 'Animal / bird contact',
};

const HQ_CREW_STATUS: Record<string, { raw: string; category: CrewStatusCategory }> = {
  N: { raw: 'No crew assigned yet', category: 'unassigned' },
  A: { raw: 'Crew assigned', category: 'assigned' },
  L: { raw: 'Crew on site', category: 'on_site' },
  R: { raw: 'Restoring power', category: 'restoring' },
};

function parseHqVersionToIso(version: string): string | null {
  const m = version.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return localDateTimeToIsoUtc(`${y}-${mo}-${d} ${h}:${mi}:${s}`, HQ_TZ);
}

export class HydroQuebecAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'ca-qc-hydroquebec',
    utility_name: 'Hydro-Québec',
    country: 'CA',
    region: 'CA-QC',
    source_platform: 'hydroquebec-bis-v3',
    bbox: [44.99, -79.76, 62.58, -57.1],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    let version: string | null = null;
    let data: HydroQuebecMarkers | null = null;

    // Hydro-Québec occasionally publishes bisversion.json a few seconds before
    // bismarkers{version}.json finishes propagating across their CDN.
    for (let attempt = 0; attempt < 2; attempt++) {
      version = await fetchJson<string>(`${HQ_BASE}/bisversion.json`);
      if (!version || typeof version !== 'string') {
        throw new Error('Hydro-Québec bisversion.json returned invalid version');
      }
      data = await fetchJson<HydroQuebecMarkers>(
        `${HQ_BASE}/bismarkers${version}.json`,
        { allow404: attempt === 0 }
      );
      if (data) break;
      await new Promise((r) => setTimeout(r, 1500));
    }

    if (!version || !data) {
      throw new Error('Hydro-Québec markers unavailable after retry');
    }

    const sourceUpdatedAt = parseHqVersionToIso(version);

    const rows = Array.isArray(data?.pannes) ? data.pannes : [];
    const outages: NormalizedOutage[] = [];

    for (const row of rows) {
      const customersAffected =
        typeof row[0] === 'number' ? row[0] : Number(row[0]) || 0;
      const startTime = localDateTimeToIsoUtc(String(row[1] ?? ''), HQ_TZ);
      const etr = localDateTimeToIsoUtc(String(row[2] ?? ''), HQ_TZ);
      const typeCode = String(row[3] ?? '').trim().toUpperCase();
      const coordRaw = String(row[4] ?? '');
      const crewCode = String(row[5] ?? '').trim().toUpperCase();
      const causeGroup = String(row[6] ?? '').trim();
      const causeSub = String(row[7] ?? '').trim();
      const municipalityCode = cleanText(String(row[8] ?? ''));
      const messageCode = cleanText(String(row[9] ?? ''));

      let location: GeoPoint | null = null;
      try {
        const parsed = JSON.parse(coordRaw);
        if (
          Array.isArray(parsed) &&
          parsed.length >= 2 &&
          Number.isFinite(parsed[0]) &&
          Number.isFinite(parsed[1])
        ) {
          location = {
            lng: Number(parsed[0].toFixed(6)),
            lat: Number(parsed[1].toFixed(6)),
          };
        }
      } catch {
        location = null;
      }

      // In Hydro-Québec BIS v3: "I" = Interruption planifiée (planned), "P" = Panne (unplanned)
      const outageType: OutageType =
        typeCode === 'I' ? 'planned' : typeCode === 'P' ? 'unplanned' : 'unknown';

      const causeGroupInfo = HQ_CAUSE_MAP[causeGroup];
      const subCauseLabel = HQ_SUBCAUSE_LABELS[causeSub];
      const causeRaw =
        subCauseLabel ??
        causeGroupInfo?.label ??
        (outageType === 'planned' ? 'Planned interruption' : null);
      const causeCategory: NormalizedCauseCategory =
        outageType === 'planned'
          ? 'planned_maintenance'
          : causeGroupInfo?.category ?? 'under_investigation';

      const crewInfo = HQ_CREW_STATUS[crewCode];
      const sourceOutageId = stableHash(
        [
          municipalityCode ?? '',
          startTime ?? '',
          location ? `${location.lat.toFixed(5)},${location.lng.toFixed(5)}` : '',
          typeCode,
        ].join('|')
      );

      outages.push({
        id: `${this.meta.utility_id}:${sourceOutageId}`,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: this.meta.region,
        municipality: null,
        area: municipalityCode ? `Municipality code ${municipalityCode}` : null,
        outage_type: outageType,
        customers_affected: customersAffected,
        customers_affected_masked: false,
        cause_category: causeCategory,
        cause_raw: causeRaw,
        crew_status: crewInfo?.category ?? 'unknown',
        crew_status_raw: crewInfo?.raw ?? (crewCode || null),
        start_time: startTime,
        etr,
        source_updated_at: sourceUpdatedAt,
        ingested_at: ingestedAt,
        location,
        polygon: null,
        metadata: {
          hq_version: version,
          hq_type_code: typeCode,
          hq_cause_code: causeGroup || null,
          hq_subcause_code: causeSub || null,
          hq_municipality_code: municipalityCode,
          hq_message_code: messageCode,
        },
      });
    }

    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: sourceUpdatedAt,
      customers_served: null,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
