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

export type DashboardMode = 'admin' | 'utility';
export type OutageTypeFilter = 'all' | 'unplanned' | 'planned';
export type MapTheme = 'dark' | 'light';

export interface MapLayerVisibility {
  adminNumbers: boolean;
  incidents: boolean;
}

export interface CountrySummary {
  country: string;
  country_name: string;
  outages_count: number;
  customers_affected: number;
  customers_served: number | null;
  percent_out: number | null;
  regions_count: number;
  utilities_count: number;
  location: { lat: number; lng: number };
  bounds: [[number, number], [number, number]];
}

export interface UtilityMapPoint {
  utility: UtilityBreakdownRow;
  location: { lat: number; lng: number };
}

export const GLOBAL_BOUNDS: [[number, number], [number, number]] = [
  [-40, -135],
  [60, 155],
];

export const COUNTRY_NAMES: Record<string, string> = {
  CA: 'Canada',
  US: 'United States',
  GB: 'United Kingdom',
  IE: 'Ireland',
  DE: 'Germany',
  FI: 'Finland',
  NL: 'Netherlands',
  PL: 'Poland',
  RO: 'Romania',
  AU: 'Australia',
  NZ: 'New Zealand',
  BR: 'Brazil',
  AR: 'Argentina',
  JP: 'Japan',
};

export const COUNTRY_GEO: Record<
  string,
  { center: { lat: number; lng: number }; bounds: [[number, number], [number, number]] }
> = {
  US: {
    center: { lat: 39.5, lng: -98.35 },
    bounds: [
      [24.5, -125.0],
      [49.5, -66.5],
    ],
  },
  CA: {
    center: { lat: 56.13, lng: -106.35 },
    bounds: [
      [41.5, -135.0],
      [60.5, -52.0],
    ],
  },
  GB: {
    center: { lat: 54.8, lng: -3.2 },
    bounds: [
      [49.8, -8.3],
      [60.9, 2.2],
    ],
  },
  IE: {
    center: { lat: 53.35, lng: -7.9 },
    bounds: [
      [51.3, -10.8],
      [55.5, -5.8],
    ],
  },
  DE: {
    center: { lat: 51.1657, lng: 10.4515 },
    bounds: [
      [47.2, 5.8],
      [55.1, 15.1],
    ],
  },
  FI: {
    center: { lat: 64.9, lng: 25.7 },
    bounds: [
      [59.5, 19.0],
      [70.2, 31.6],
    ],
  },
  NL: {
    center: { lat: 52.3, lng: 5.3 },
    bounds: [
      [50.7, 3.2],
      [53.6, 7.3],
    ],
  },
  PL: {
    center: { lat: 52.0, lng: 19.3 },
    bounds: [
      [49.0, 14.0],
      [54.9, 24.3],
    ],
  },
  RO: {
    center: { lat: 45.9, lng: 25.0 },
    bounds: [
      [43.6, 20.2],
      [48.3, 29.8],
    ],
  },
  AU: {
    center: { lat: -27.5, lng: 134.5 },
    bounds: [
      [-44.0, 112.5],
      [-9.0, 154.0],
    ],
  },
  NZ: {
    center: { lat: -41.2, lng: 174.0 },
    bounds: [
      [-47.0, 166.0],
      [-34.0, 179.0],
    ],
  },
  BR: {
    center: { lat: -14.235, lng: -51.925 },
    bounds: [
      [-33.75, -73.99],
      [5.27, -34.79],
    ],
  },
  AR: {
    center: { lat: -34.72, lng: -58.38 },
    bounds: [
      [-35.25, -58.9],
      [-34.5, -57.85],
    ],
  },
  JP: {
    center: { lat: 36.2, lng: 137.5 },
    bounds: [
      [30.5, 129.0],
      [45.6, 146.0],
    ],
  },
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
