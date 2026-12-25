/**
 * The United Illuminating Company (UI — Avangrid, Connecticut) Outage Adapter
 *
 * Official public 17-town server-rendered report (`UILTownRpt`):
 *   GET https://portal.uinet.com/outages/list/
 *   (embedded via iframe on https://www.uinet.com/outages/reportviewoutage/viewoutagelist)
 *
 * Covers ~353,805 customers across 17 shoreline/metro Connecticut municipalities
 * in New Haven County (11 towns) and Fairfield County (6 towns).
 */

import type {
  AdapterCountyArea,
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  NormalizedOutage,
  OutageAdapter,
} from '../types.ts';
import { fetchText } from '../utils/http.ts';
import { localDateTimeToIsoUtc } from '../utils/normalize.ts';

const UI_PORTAL_LIST_URL = 'https://portal.uinet.com/outages/list/';
const UI_WRAPPER_LIST_URL =
  'https://www.uinet.com/outages/reportviewoutage/viewoutagelist';
const UI_TZ = 'America/New_York';

interface UiTownMeta {
  displayName: string;
  county: 'New Haven County' | 'Fairfield County';
  location: GeoPoint;
}

const UI_TOWNS: Record<string, UiTownMeta> = {
  ANSONIA: {
    displayName: 'Ansonia',
    county: 'New Haven County',
    location: { lat: 41.3462, lng: -73.079 },
  },
  BRIDGEPORT: {
    displayName: 'Bridgeport',
    county: 'Fairfield County',
    location: { lat: 41.1792, lng: -73.1894 },
  },
  DERBY: {
    displayName: 'Derby',
    county: 'New Haven County',
    location: { lat: 41.3207, lng: -73.089 },
  },
  'EAST HAVEN': {
    displayName: 'East Haven',
    county: 'New Haven County',
    location: { lat: 41.2762, lng: -72.8684 },
  },
  EASTON: {
    displayName: 'Easton',
    county: 'Fairfield County',
    location: { lat: 41.2526, lng: -73.2979 },
  },
  FAIRFIELD: {
    displayName: 'Fairfield',
    county: 'Fairfield County',
    location: { lat: 41.1408, lng: -73.2613 },
  },
  HAMDEN: {
    displayName: 'Hamden',
    county: 'New Haven County',
    location: { lat: 41.3959, lng: -72.8968 },
  },
  MILFORD: {
    displayName: 'Milford',
    county: 'New Haven County',
    location: { lat: 41.2223, lng: -73.0565 },
  },
  'NEW HAVEN': {
    displayName: 'New Haven',
    county: 'New Haven County',
    location: { lat: 41.3083, lng: -72.9279 },
  },
  'NORTH BRANFORD': {
    displayName: 'North Branford',
    county: 'New Haven County',
    location: { lat: 41.327, lng: -72.7668 },
  },
  'NORTH HAVEN': {
    displayName: 'North Haven',
    county: 'New Haven County',
    location: { lat: 41.3909, lng: -72.8595 },
  },
  ORANGE: {
    displayName: 'Orange',
    county: 'New Haven County',
    location: { lat: 41.2784, lng: -73.0257 },
  },
  SHELTON: {
    displayName: 'Shelton',
    county: 'Fairfield County',
    location: { lat: 41.3165, lng: -73.0932 },
  },
  STRATFORD: {
    displayName: 'Stratford',
    county: 'Fairfield County',
    location: { lat: 41.1845, lng: -73.1332 },
  },
  TRUMBULL: {
    displayName: 'Trumbull',
    county: 'Fairfield County',
    location: { lat: 41.2429, lng: -73.2007 },
  },
  'WEST HAVEN': {
    displayName: 'West Haven',
    county: 'New Haven County',
    location: { lat: 41.2706, lng: -72.947 },
  },
  WOODBRIDGE: {
    displayName: 'Woodbridge',
    county: 'New Haven County',
    location: { lat: 41.3526, lng: -73.0084 },
  },
};

const COUNTY_CENTROIDS: Record<string, GeoPoint> = {
  'New Haven County': { lat: 41.348, lng: -72.931 },
  'Fairfield County': { lat: 41.225, lng: -73.208 },
};

interface ParsedUiRow {
  townUpper: string;
  customersServed: number;
  numEvents: number;
  customersOut: number;
}

interface PositionedCell {
  top: number;
  left: number;
  text: string;
}

function parseIntClean(s: string | undefined): number {
  if (!s) return 0;
  const n = Number(s.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

function parseUiTimestamp(text: string): string | null {
  // Matches "12/25/2026 1:11:36 PM"
  const m = text.match(
    /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)/i
  );
  if (!m) return null;
  const [, mo, d, y, hRaw, min, sec = '00', ampm] = m;
  let h = Number(hRaw);
  if (ampm.toUpperCase() === 'PM' && h < 12) h += 12;
  if (ampm.toUpperCase() === 'AM' && h === 12) h = 0;
  return localDateTimeToIsoUtc(
    `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')} ${String(h).padStart(2, '0')}:${min}:${sec}`,
    UI_TZ
  );
}

/**
 * Parses UILTownRpt's absolutely-positioned Ventyx HTML spans by grouping
 * cells with matching `top` coordinates (within 0.05in) and sorting by `left`:
 *   col 0 (left ~0.01in): Town name or "Totals"
 *   col 1 (left ~1.46in): Customers Served
 *   col 2 (left ~2.45in): Number of Events
 *   col 3 (left ~3.45in): Customers Out
 *   col 4 (left ~4.45in): Percent Out
 */
function parseUiPositionedHtml(html: string): {
  rows: ParsedUiRow[];
  totalServed: number | null;
  totalEvents: number | null;
  totalOut: number | null;
  updatedAt: string | null;
} {
  const cells: PositionedCell[] = [];
  const spanRe =
    /<span[^>]*style="[^"]*top:([0-9.]+)in;left:([0-9.]+)in[^"]*"[^>]*>\s*(?:<nobr>)?([^<]*?)(?:<\/nobr>)?\s*<\/span>/gi;

  for (const m of html.matchAll(spanRe)) {
    const text = m[3].replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').trim();
    if (!text) continue;
    cells.push({ top: Number(m[1]), left: Number(m[2]), text });
  }

  cells.sort((a, b) => a.top - b.top || a.left - b.left);

  const grouped: Array<{ top: number; cells: PositionedCell[] }> = [];
  for (const cell of cells) {
    const last = grouped[grouped.length - 1];
    if (last && Math.abs(last.top - cell.top) < 0.05) {
      last.cells.push(cell);
    } else {
      grouped.push({ top: cell.top, cells: [cell] });
    }
  }

  const rows: ParsedUiRow[] = [];
  const seenTowns = new Set<string>();
  let totalServed: number | null = null;
  let totalEvents: number | null = null;
  let totalOut: number | null = null;
  let updatedAt: string | null = null;

  for (const row of grouped) {
    row.cells.sort((a, b) => a.left - b.left);
    const joined = row.cells.map((c) => c.text).join(' ');
    if (!updatedAt) {
      const ts = parseUiTimestamp(joined);
      if (ts) updatedAt = ts;
    }

    if (row.cells.length < 4) continue;
    const labelUpper = row.cells[0].text.toUpperCase();

    if (labelUpper === 'TOTALS' || labelUpper === 'TOTAL') {
      totalServed = parseIntClean(row.cells[1]?.text);
      totalEvents = parseIntClean(row.cells[2]?.text);
      totalOut = parseIntClean(row.cells[3]?.text);
      continue;
    }

    if (!UI_TOWNS[labelUpper] || seenTowns.has(labelUpper)) continue;
    seenTowns.add(labelUpper);

    const customersServed = parseIntClean(row.cells[1]?.text);
    const numEvents = parseIntClean(row.cells[2]?.text);
    const customersOut = parseIntClean(row.cells[3]?.text);

    rows.push({
      townUpper: labelUpper,
      customersServed,
      numEvents: customersOut > 0 && numEvents === 0 ? 1 : numEvents,
      customersOut,
    });
  }

  return { rows, totalServed, totalEvents, totalOut, updatedAt };
}

export class UnitedIlluminatingAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata = {
    utility_id: 'us-ct-ui',
    utility_name: 'The United Illuminating Company',
    country: 'US',
    region: 'US-CT',
    source_platform: 'uinet-townrpt-html',
    bbox: [41.1, -73.37, 41.46, -72.71],
  };

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    let html = await fetchText(UI_PORTAL_LIST_URL, {
      timeoutMs: 15_000,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    }).catch(() => null);

    // Fallback to wrapper page + iframe discovery if portal URL ever shifts
    if (!html || !/ANSONIA/i.test(html)) {
      const wrapper = await fetchText(UI_WRAPPER_LIST_URL, { timeoutMs: 15_000 });
      const iframeSrc = wrapper?.match(
        /<iframe[^>]+src=["']([^"']*(?:outages\/list|UILTownRpt)[^"']*)["']/i
      )?.[1];
      if (iframeSrc) {
        const resolved = new URL(iframeSrc, UI_WRAPPER_LIST_URL).toString();
        html = await fetchText(resolved, { timeoutMs: 15_000 });
      }
    }

    if (!html) {
      throw new Error('United Illuminating outage list returned empty response');
    }

    const parsed = parseUiPositionedHtml(html);
    if (parsed.rows.length === 0) {
      throw new Error('United Illuminating UILTownRpt contained no parseable town rows');
    }

    const updatedAt = parsed.updatedAt ?? ingestedAt;
    const outages: NormalizedOutage[] = [];
    const byCounty = new Map<
      string,
      { served: number; out: number; events: number }
    >();

    for (const row of parsed.rows) {
      const meta = UI_TOWNS[row.townUpper];
      if (!meta) continue;

      const cStats = byCounty.get(meta.county) ?? { served: 0, out: 0, events: 0 };
      cStats.served += row.customersServed;
      cStats.out += row.customersOut;
      cStats.events += row.numEvents;
      byCounty.set(meta.county, cStats);

      if (row.customersOut > 0) {
        const slug = row.townUpper.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        outages.push({
          id: `${this.meta.utility_id}:${slug}`,
          source_outage_id: slug,
          utility_id: this.meta.utility_id,
          utility_name: this.meta.utility_name,
          source_platform: this.meta.source_platform,
          country: 'US',
          region: 'US-CT',
          municipality: meta.displayName,
          area:
            row.numEvents > 1
              ? `${meta.county} (${row.numEvents} active events)`
              : meta.county,
          outage_type: 'unplanned',
          customers_affected: row.customersOut,
          customers_affected_masked: false,
          cause_category: 'under_investigation',
          cause_raw: null,
          crew_status: 'unknown',
          crew_status_raw: null,
          start_time: null,
          etr: null,
          source_updated_at: updatedAt,
          ingested_at: ingestedAt,
          location: meta.location,
          polygon: null,
          metadata: {
            num_events: row.numEvents,
            town_customers_served: row.customersServed,
          },
        });
      }
    }

    const countyAreas: AdapterCountyArea[] = Array.from(byCounty.entries()).map(
      ([countyName, s]) => ({
        country: 'US',
        region: 'US-CT',
        name: countyName,
        area_type: 'county',
        outages_count: s.events,
        customers_affected: s.out,
        customers_served: s.served,
        location: COUNTY_CENTROIDS[countyName] ?? null,
        bbox: null,
        polygon: null,
      })
    );

    const sumServed =
      parsed.totalServed ?? parsed.rows.reduce((acc, r) => acc + r.customersServed, 0);
    const sumOut =
      parsed.totalOut ?? parsed.rows.reduce((acc, r) => acc + r.customersOut, 0);
    const sumEvents =
      parsed.totalEvents ?? parsed.rows.reduce((acc, r) => acc + r.numEvents, 0);

    return {
      source_updated_at: updatedAt,
      customers_served: sumServed > 0 ? sumServed : 353_805,
      customers_affected_reported: sumOut,
      outages_reported: sumEvents || outages.length,
      outages,
      county_areas: countyAreas,
    };
  }
}
