import type {
  ConsolidatedFeed,
  CountyAreaSummary,
  NormalizedOutage,
  RegionCoverage,
  RegionSummary,
  UtilityBreakdownRow,
  UtilitySnapshot,
} from '../../etl/types.ts';

export type {
  ConsolidatedFeed,
  CountyAreaSummary,
  NormalizedOutage,
  RegionCoverage,
  RegionSummary,
  UtilityBreakdownRow,
  UtilitySnapshot,
};

export type OutageTypeFilter = 'all' | 'unplanned' | 'planned';
export type GeometryFilter = 'all' | 'polygon';
export type MapTheme = 'dark' | 'light';

export interface MapLayerVisibility {
  incidents: boolean;
  stateNumbers: boolean;
  countyNumbers: boolean;
}

export interface RegionPreset {
  id: string;
  label: string;
  countries: string[] | null;
  bounds: [[number, number], [number, number]];
}

export const REGION_PRESETS: RegionPreset[] = [
  {
    id: 'global',
    label: 'Global',
    countries: null,
    bounds: [
      [-42, -135],
      [62, 158],
    ],
  },
  {
    id: 'na',
    label: 'North America',
    countries: ['CA', 'US'],
    bounds: [
      [24, -132],
      [58, -55],
    ],
  },
  {
    id: 'ca',
    label: 'Canada',
    countries: ['CA'],
    bounds: [
      [41.5, -135],
      [60, -52],
    ],
  },
  {
    id: 'us',
    label: 'United States',
    countries: ['US'],
    bounds: [
      [24.5, -125],
      [49.5, -66.5],
    ],
  },
  {
    id: 'eu',
    label: 'Europe',
    countries: ['GB', 'IE', 'NL', 'PL'],
    bounds: [
      [49, -11],
      [56.5, 24.5],
    ],
  },
  {
    id: 'au',
    label: 'Australia',
    countries: ['AU'],
    bounds: [
      [-39.5, 112.5],
      [-23, 155],
    ],
  },
  {
    id: 'sa',
    label: 'South America',
    countries: ['BR', 'AR'],
    bounds: [
      [-36.5, -62],
      [-13.5, -39],
    ],
  },
];

export const COUNTRY_NAMES: Record<string, string> = {
  CA: 'Canada',
  US: 'United States',
  GB: 'United Kingdom',
  IE: 'Ireland',
  NL: 'Netherlands',
  PL: 'Poland',
  AU: 'Australia',
  NZ: 'New Zealand',
  BR: 'Brazil',
  AR: 'Argentina',
};

export function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

export function formatPercentOut(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  if (pct === 0) return '0%';
  if (pct < 0.01) return '<0.01%';
  if (pct < 1) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(1)}%`;
}
