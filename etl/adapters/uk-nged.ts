/**
 * UK National Grid Electricity Distribution (formerly WPD) Open Data CSV Adapter
 *
 * Covers West Midlands, East Midlands, South West England, and South Wales (~8M customers).
 * Endpoint: https://connecteddata.nationalgrid.co.uk/dataset/.../download/power_outage_ext.csv
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import {
  cleanText,
  localDateTimeToIsoUtc,
  normalizeCause,
  normalizeCrewStatus,
  stableHash,
} from '../utils/normalize.ts';

const NGED_CSV_URL =
  'https://connecteddata.nationalgrid.co.uk/dataset/d6672e1e-c684-4cea-bb78-c7e5248b62a2/resource/292f788f-4339-455b-8cc0-153e14509d4d/download/power_outage_ext.csv';

const NGED_RESOURCE_STATUS: Record<string, string> = {
  ONS: 'Crew on site',
  ENR: 'Crew en route',
  DIS: 'Crew dispatched',
  ASS: 'Crew assigned',
  UNR: 'Awaiting crew assignment',
};

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

export class UkNgedAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'uk-nged',
    utility_name: 'National Grid Electricity Distribution (UK)',
    country: 'GB',
    region: 'GB-ENG',
    source_platform: 'nged-opendata-csv',
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const csvText = (await fetchText(NGED_CSV_URL)) ?? '';
    const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      return {
        source_updated_at: ingestedAt,
        customers_served: 8_000_000,
        customers_affected_reported: 0,
        outages_reported: 0,
        outages: [],
      };
    }

    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    const idx = (name: string) => headers.indexOf(name);

    const iUpload = idx('Upload Date');
    const iRegion = idx('Region');
    const iId = idx('Incident ID');
    const iConfirmed = idx('Confirmed Off');
    const iPredicted = idx('Predicted Off');
    const iStatus = idx('Status');
    const iPlanned = idx('Planned');
    const iCategory = idx('Category');
    const iResource = idx('Resource Status');
    const iStart = idx('Start Time');
    const iEtr = idx('ETR');
    const iLat = idx('Location Latitude');
    const iLng = idx('Location Longitude');
    const iPostcodes = idx('Postcodes');

    const dedup = new Map<string, NormalizedOutage>();
    let latestUpdatedIso: string | null = null;

    for (let r = 1; r < lines.length; r++) {
      const cols = parseCsvLine(lines[r]);
      const statusRaw = iStatus >= 0 ? cleanText(cols[iStatus]) : null;
      if (statusRaw && /restored|closed|complete/i.test(statusRaw)) continue;

      const rawId = iId >= 0 ? cleanText(cols[iId]) : null;
      const sourceOutageId = rawId ?? stableHash(lines[r]);
      const id = `${this.meta.utility_id}:${sourceOutageId}`;
      if (dedup.has(id)) continue;

      const confirmed = iConfirmed >= 0 ? Number(cols[iConfirmed]) : 0;
      const predicted = iPredicted >= 0 ? Number(cols[iPredicted]) : 0;
      const customers =
        (Number.isFinite(confirmed) ? confirmed : 0) +
        (Number.isFinite(predicted) ? predicted : 0);

      const lat = iLat >= 0 ? Number(cols[iLat]) : NaN;
      const lng = iLng >= 0 ? Number(cols[iLng]) : NaN;
      const location =
        Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)
          ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
          : null;

      const plannedRaw = iPlanned >= 0 ? cleanText(cols[iPlanned]) : null;
      const outageType: OutageType =
        plannedRaw && /^(true|yes|1|planned)$/i.test(plannedRaw) ? 'planned' : 'unplanned';

      const regionName = iRegion >= 0 ? cleanText(cols[iRegion]) : null;
      const isoRegion = regionName && /wales/i.test(regionName) ? 'GB-WLS' : 'GB-ENG';

      const causeRaw = iCategory >= 0 ? cleanText(cols[iCategory]) : null;
      const resCode = iResource >= 0 ? cleanText(cols[iResource]) : null;
      const crewRaw =
        (resCode && NGED_RESOURCE_STATUS[resCode.toUpperCase()]) ??
        statusRaw ??
        resCode;

      const uploadIso = iUpload >= 0 ? localDateTimeToIsoUtc(cols[iUpload], 'Europe/London') : null;
      if (uploadIso && (!latestUpdatedIso || uploadIso > latestUpdatedIso)) {
        latestUpdatedIso = uploadIso;
      }

      dedup.set(id, {
        id,
        source_outage_id: sourceOutageId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: this.meta.country,
        region: isoRegion,
        municipality: regionName,
        area: iPostcodes >= 0 ? cleanText(cols[iPostcodes]) : null,
        outage_type: outageType,
        customers_affected: customers,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: normalizeCrewStatus(crewRaw),
        crew_status_raw: crewRaw,
        start_time: iStart >= 0 ? localDateTimeToIsoUtc(cols[iStart], 'Europe/London') : null,
        etr: iEtr >= 0 ? localDateTimeToIsoUtc(cols[iEtr], 'Europe/London') : null,
        source_updated_at: uploadIso,
        ingested_at: ingestedAt,
        location,
        polygon: null,
      });
    }

    const outages = Array.from(dedup.values());
    const totalCust = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);

    return {
      source_updated_at: latestUpdatedIso ?? ingestedAt,
      customers_served: 8_000_000,
      customers_affected_reported: totalCust,
      outages_reported: outages.length,
      outages,
    };
  }
}
