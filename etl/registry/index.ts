/**
 * Global Utility Registry
 *
 * Add new country modules here as the feed expands globally
 * (e.g. createUnitedStatesAdapters(), createUkAdapters(), createAustraliaAdapters()).
 */

import type { OutageAdapter, RegionCoverage } from '../types.ts';
import { CANADA_COVERAGE, createCanadaAdapters } from './canada.ts';
import {
  createInternationalAdapters,
  getInternationalCoverage,
} from './international.ts';
import { createUnitedStatesAdapters, US_COVERAGE } from './us.ts';

export interface RegistryFilter {
  countries?: string[];
  regions?: string[];
  utilities?: string[];
}

export function getAllAdapters(): OutageAdapter[] {
  return [
    ...createCanadaAdapters(),
    ...createUnitedStatesAdapters(),
    ...createInternationalAdapters(),
  ];
}

export function getRegionCoverage(filter: RegistryFilter = {}): RegionCoverage[] {
  const all: RegionCoverage[] = [
    ...CANADA_COVERAGE,
    ...US_COVERAGE,
    ...getInternationalCoverage(),
  ];
  const countrySet = filter.countries?.length
    ? new Set(filter.countries.map((c) => c.trim().toUpperCase()))
    : null;
  const regionSet = filter.regions?.length
    ? new Set(filter.regions.map((r) => r.trim().toUpperCase()))
    : null;

  return all.filter((entry) => {
    if (countrySet && !countrySet.has(entry.country.toUpperCase())) return false;
    if (regionSet && !regionSet.has(entry.region.toUpperCase())) return false;
    return true;
  });
}

export function selectAdapters(filter: RegistryFilter = {}): OutageAdapter[] {
  const all = getAllAdapters();

  const countrySet = filter.countries?.length
    ? new Set(filter.countries.map((c) => c.trim().toUpperCase()))
    : null;
  const regionSet = filter.regions?.length
    ? new Set(filter.regions.map((r) => r.trim().toUpperCase()))
    : null;
  const utilitySet = filter.utilities?.length
    ? new Set(filter.utilities.map((u) => u.trim().toLowerCase()))
    : null;

  return all.filter((adapter) => {
    const { country, region, utility_id } = adapter.meta;
    if (countrySet && !countrySet.has(country.toUpperCase())) return false;
    const servesDc = utility_id === 'us-md-pepco' && regionSet?.has('US-DC');
    if (regionSet && !regionSet.has(region.toUpperCase()) && !servesDc) return false;
    if (utilitySet && !utilitySet.has(utility_id.toLowerCase())) return false;
    return true;
  });
}
