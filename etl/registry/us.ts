/**
 * United States Utility Registry (Major IOUs + Verified Spatial Co-ops, Munis & PUDs)
 *
 * Covers 98 live US electric utility feeds across major IOUs, public power districts,
 * and rural electric cooperatives (via Kubra, ArcGIS, DataCapable, iFactor,
 * NISC OutageMap, and Milsoft Web Outage Viewer), supplemented by ORNL ODIN
 * with strict EIA-ID + normalized-name deduplication.
 *
 * The entries live in regional modules under ./us/ (west, south, northeast, midwest).
 * This barrel reassembles them into the canonical order, so callers keep importing
 * from etl/registry/us.ts unchanged.
 */

import { OdinAdapter } from '../adapters/odin.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';
import { createMidwestAdapters, MIDWEST_COVERAGE } from './us/midwest.ts';
import { createNortheastAdapters, NORTHEAST_COVERAGE } from './us/northeast.ts';
import {
  createSouthCentralAdapters,
  createSouthSoutheastAdapters,
  createSouthTexasAdapters,
  SOUTH_COVERAGE,
} from './us/south.ts';
import { createWestAdapters, WEST_COVERAGE } from './us/west.ts';

export { MIDWEST_COVERAGE } from './us/midwest.ts';
export { NORTHEAST_COVERAGE } from './us/northeast.ts';
export { SOUTH_COVERAGE } from './us/south.ts';
export { WEST_COVERAGE } from './us/west.ts';

/** Canonical US_COVERAGE order (unchanged from the single-file registry). */
const US_COVERAGE_ORDER: readonly string[] = [
  'US-CA',
  'US-TX',
  'US-NY',
  'US-ME',
  'US-CT',
  'US-MA',
  'US-NH',
  'US-VT',
  'US-NJ',
  'US-PA',
  'US-RI',
  'US-GA',
  'US-VA',
  'US-NC',
  'US-SC',
  'US-TN',
  'US-OH',
  'US-MO',
  'US-KS',
  'US-NE',
  'US-MT',
  'US-SD',
  'US-ND',
  'US-MN',
  'US-AL',
  'US-MS',
  'US-LA',
  'US-AR',
  'US-OK',
  'US-KY',
  'US-WV',
  'US-MD',
  'US-DE',
  'US-DC',
  'US-IL',
  'US-IN',
  'US-WI',
  'US-IA',
  'US-FL',
  'US-WA',
  'US-OR',
  'US-ID',
  'US-CO',
  'US-WY',
  'US-UT',
  'US-NM',
  'US-NV',
  'US-AZ',
  'US-AK',
  'US-MI',
  'US-HI',
  'US-PR',
  'US-VI',
];

function assembleCoverage(): RegionCoverage[] {
  const byRegion = new Map<string, RegionCoverage>();
  for (const entry of [
    ...WEST_COVERAGE,
    ...SOUTH_COVERAGE,
    ...NORTHEAST_COVERAGE,
    ...MIDWEST_COVERAGE,
  ]) {
    if (byRegion.has(entry.region)) {
      throw new Error(`Duplicate US coverage region ${entry.region} in regional registry modules`);
    }
    byRegion.set(entry.region, entry);
  }
  const ordered = US_COVERAGE_ORDER.map((region) => {
    const entry = byRegion.get(region);
    if (!entry) {
      throw new Error(`US coverage region ${region} is missing from the regional registry modules`);
    }
    byRegion.delete(region);
    return entry;
  });
  if (byRegion.size > 0) {
    throw new Error(
      `US coverage regions not listed in US_COVERAGE_ORDER: ${Array.from(byRegion.keys()).join(', ')}`
    );
  }
  return ordered;
}

export const US_COVERAGE: RegionCoverage[] = assembleCoverage();

export function createUnitedStatesAdapters(): OutageAdapter[] {
  return [
    // --- West: California, Washington, Oregon, Idaho, Mountain West, Alaska, Hawaii & Caribbean ---
    ...createWestAdapters(),

    // --- South: Texas (IOUs, Munis & Electric Cooperatives) ---
    ...createSouthTexasAdapters(),

    // --- Northeast (IOUs & Co-ops) ---
    ...createNortheastAdapters(),

    // --- South: Southeast & Mid-Atlantic (IOUs & Co-ops) ---
    ...createSouthSoutheastAdapters(),

    // --- Midwest (IOUs & Co-ops) ---
    ...createMidwestAdapters(),

    // --- South: South Central (KY, LA, OK) ---
    ...createSouthCentralAdapters(),

    // --- National Non-Overlapping Supplement (ODIN / ORNL) ---
    new OdinAdapter(),
  ];
}
