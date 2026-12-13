import {
  Building2,
  Globe2,
  Hash,
  MapPin,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  RotateCcw,
  Sun,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CountyDrawer } from './components/CountyDrawer.tsx';
import { IncidentDrawer } from './components/IncidentDrawer.tsx';
import { OutageMap, type ActiveAdminLevel } from './components/OutageMap.tsx';
import {
  Sidebar,
  type ScopeSummary,
  type SidebarSubView,
} from './components/Sidebar.tsx';
import {
  COUNTRY_GEO,
  COUNTRY_NAMES,
  GLOBAL_BOUNDS,
  type ConsolidatedFeed,
  type CountrySummary,
  type CountyAreaSummary,
  type DashboardMode,
  type MapLayerVisibility,
  type MapTheme,
  type NormalizedOutage,
  type OutageTypeFilter,
  type UtilityBreakdownRow,
  type UtilityMapPoint,
} from './types/outages.ts';

function formatUpdatedTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function computeBoundsFromPoints(
  points: Array<{ lat: number; lng: number }>,
  padDeg = 0.6
): [[number, number], [number, number]] | null {
  if (points.length === 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const pt of points) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lng < minLng) minLng = pt.lng;
    if (pt.lng > maxLng) maxLng = pt.lng;
  }
  const latPad = Math.max(
    0.25,
    (maxLat - minLat) * 0.14,
    maxLat === minLat ? padDeg : 0
  );
  const lngPad = Math.max(
    0.25,
    (maxLng - minLng) * 0.14,
    maxLng === minLng ? padDeg : 0
  );
  return [
    [minLat - latPad, minLng - lngPad],
    [maxLat + latPad, maxLng + lngPad],
  ];
}

const ADMIN_LEVEL_LABEL: Record<ActiveAdminLevel, string> = {
  country: 'Countries',
  region: 'States & Sub-regions',
  county: 'Counties & Localities',
};

export default function App() {
  const [feed, setFeed] = useState<ConsolidatedFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [dashboardMode, setDashboardMode] = useState<DashboardMode>('admin');
  const [sidebarSubView, setSidebarSubView] =
    useState<SidebarSubView>('primary');
  const [activeAdminLevel, setActiveAdminLevel] =
    useState<ActiveAdminLevel>('country');

  const [viewportBounds, setViewportBounds] =
    useState<[[number, number], [number, number]]>(GLOBAL_BOUNDS);
  const [viewportTrigger, setViewportTrigger] = useState(0);

  const [activeCountry, setActiveCountry] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [selectedCounty, setSelectedCounty] =
    useState<CountyAreaSummary | null>(null);
  const [selectedUtilityId, setSelectedUtilityId] = useState<string | null>(
    null
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<OutageTypeFilter>('all');
  const [mapTheme, setMapTheme] = useState<MapTheme>('dark');
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [layers, setLayers] = useState<MapLayerVisibility>({
    adminNumbers: true,
    incidents: true,
  });

  const [selectedOutage, setSelectedOutage] = useState<NormalizedOutage | null>(
    null
  );
  const [focusOutage, setFocusOutage] = useState<NormalizedOutage | null>(null);
  const [focusTrigger, setFocusTrigger] = useState(0);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/outages');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ConsolidatedFeed;
      setFeed(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load outage data'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed]);

  const flyToBounds = useCallback(
    (bounds: [[number, number], [number, number]]) => {
      setViewportBounds(bounds);
      setViewportTrigger((n) => n + 1);
    },
    []
  );

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch('/api/refresh', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ConsolidatedFeed;
      setFeed(data);
      setSelectedOutage(null);
      setSelectedCounty(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to refresh outage data'
      );
    } finally {
      setRefreshing(false);
    }
  };

  const handleModeChange = (mode: DashboardMode) => {
    setDashboardMode(mode);
    setSidebarSubView('primary');
    if (mode === 'admin') {
      setSelectedUtilityId(null);
    } else {
      setSelectedCounty(null);
    }
  };

  const handleResetScope = useCallback(() => {
    setActiveCountry(null);
    setSelectedRegion(null);
    setSelectedCounty(null);
    setSelectedUtilityId(null);
    setSelectedOutage(null);
    flyToBounds(GLOBAL_BOUNDS);
  }, [flyToBounds]);

  // Aggregate country-level totals with centroids & bounds for zoomed-out admin view
  const countrySummaries = useMemo<CountrySummary[]>(() => {
    if (!feed) return [];
    const byCountry = new Map<
      string,
      {
        outages: number;
        customers: number;
        served: number;
        hasServed: boolean;
        regions: number;
        latSum: number;
        lngSum: number;
        geoCount: number;
      }
    >();

    for (const r of feed.by_region) {
      const entry = byCountry.get(r.country) ?? {
        outages: 0,
        customers: 0,
        served: 0,
        hasServed: false,
        regions: 0,
        latSum: 0,
        lngSum: 0,
        geoCount: 0,
      };
      entry.outages += r.outages_count;
      entry.customers += r.customers_affected;
      if (r.customers_served !== null) {
        entry.served += r.customers_served;
        entry.hasServed = true;
      }
      entry.regions += 1;
      if (r.location) {
        entry.latSum += r.location.lat;
        entry.lngSum += r.location.lng;
        entry.geoCount += 1;
      }
      byCountry.set(r.country, entry);
    }

    const utilCountByCountry = new Map<string, number>();
    for (const u of feed.by_utility ?? []) {
      utilCountByCountry.set(
        u.country,
        (utilCountByCountry.get(u.country) ?? 0) + 1
      );
    }

    return Array.from(byCountry.entries())
      .map(([code, data]) => {
        const geo = COUNTRY_GEO[code];
        const fallbackCenter =
          data.geoCount > 0
            ? {
                lat: data.latSum / data.geoCount,
                lng: data.lngSum / data.geoCount,
              }
            : { lat: 20, lng: 0 };
        const center = geo?.center ?? fallbackCenter;
        const bounds: [[number, number], [number, number]] = geo?.bounds ?? [
          [center.lat - 6, center.lng - 8],
          [center.lat + 6, center.lng + 8],
        ];
        const served = data.hasServed ? data.served : null;
        return {
          country: code,
          country_name: COUNTRY_NAMES[code] ?? code,
          outages_count: data.outages,
          customers_affected: data.customers,
          customers_served: served,
          percent_out:
            served && served > 0
              ? Number(((data.customers / served) * 100).toFixed(4))
              : null,
          regions_count: data.regions,
          utilities_count: utilCountByCountry.get(code) ?? 0,
          location: center,
          bounds,
        };
      })
      .sort((a, b) => b.customers_affected - a.customers_affected);
  }, [feed]);

  const handleSelectCountry = useCallback(
    (country: string | null) => {
      setActiveCountry(country);
      setSelectedRegion(null);
      setSelectedCounty(null);
      setSelectedUtilityId(null);
      setSelectedOutage(null);

      if (!country) {
        flyToBounds(GLOBAL_BOUNDS);
        return;
      }

      const geo = COUNTRY_GEO[country];
      if (geo) {
        flyToBounds(geo.bounds);
        return;
      }

      const summary = countrySummaries.find((c) => c.country === country);
      if (summary) {
        flyToBounds(summary.bounds);
      }
    },
    [countrySummaries, flyToBounds]
  );

  const handleSelectRegion = useCallback(
    (regionCode: string | null) => {
      setSelectedRegion(regionCode);
      setSelectedCounty(null);
      setSelectedUtilityId(null);
      setSelectedOutage(null);

      if (!regionCode || !feed) {
        if (activeCountry && COUNTRY_GEO[activeCountry]) {
          flyToBounds(COUNTRY_GEO[activeCountry].bounds);
        } else {
          flyToBounds(GLOBAL_BOUNDS);
        }
        return;
      }

      const reg = feed.by_region.find((r) => r.region === regionCode);
      if (reg) {
        setActiveCountry(reg.country);
      }

      const regionPts: Array<{ lat: number; lng: number }> = [];
      for (const o of feed.outages) {
        if (o.region === regionCode && o.location) regionPts.push(o.location);
      }
      for (const c of feed.by_county ?? []) {
        if (c.region === regionCode && c.location && c.customers_affected > 0) {
          regionPts.push(c.location);
        }
      }

      const computed = computeBoundsFromPoints(regionPts, 1.4);
      if (computed) {
        flyToBounds(computed);
      } else if (reg?.location) {
        flyToBounds([
          [reg.location.lat - 2.2, reg.location.lng - 2.8],
          [reg.location.lat + 2.2, reg.location.lng + 2.8],
        ]);
      }
    },
    [feed, activeCountry, flyToBounds]
  );

  const zoomToCounty = useCallback(
    (county: CountyAreaSummary) => {
      if (county.bbox) {
        const [minLat, minLng, maxLat, maxLng] = county.bbox;
        flyToBounds([
          [minLat, minLng],
          [maxLat, maxLng],
        ]);
        return;
      }
      if (county.polygon?.coordinates?.[0]?.length) {
        const pts = county.polygon.coordinates[0].map(([lng, lat]) => ({
          lat,
          lng,
        }));
        const b = computeBoundsFromPoints(pts, 0.25);
        if (b) {
          flyToBounds(b);
          return;
        }
      }
      if (county.location) {
        flyToBounds([
          [county.location.lat - 0.35, county.location.lng - 0.45],
          [county.location.lat + 0.35, county.location.lng + 0.45],
        ]);
      }
    },
    [flyToBounds]
  );

  const handleSelectCounty = useCallback(
    (county: CountyAreaSummary) => {
      setSelectedCounty(county);
      setSelectedRegion(county.region);
      setActiveCountry(county.country);
      setSelectedUtilityId(null);
      setSelectedOutage(null);
      zoomToCounty(county);
    },
    [zoomToCounty]
  );

  const handleSelectUtility = useCallback(
    (utility: UtilityBreakdownRow | null) => {
      setSelectedUtilityId(utility ? utility.utility_id : null);
      setSelectedCounty(null);
      setSelectedOutage(null);

      if (!utility || !feed) {
        if (activeCountry && COUNTRY_GEO[activeCountry]) {
          flyToBounds(COUNTRY_GEO[activeCountry].bounds);
        } else {
          flyToBounds(GLOBAL_BOUNDS);
        }
        return;
      }

      setActiveCountry(utility.country);
      setSelectedRegion(utility.region);
      const pts = feed.outages
        .filter((o) => o.utility_id === utility.utility_id && o.location)
        .map((o) => o.location!);
      const computed = computeBoundsFromPoints(pts, 1.2);
      if (computed) {
        flyToBounds(computed);
      } else {
        const reg = feed.by_region.find((r) => r.region === utility.region);
        if (reg?.location) {
          flyToBounds([
            [reg.location.lat - 2, reg.location.lng - 2.5],
            [reg.location.lat + 2, reg.location.lng + 2.5],
          ]);
        }
      }
    },
    [feed, activeCountry, flyToBounds]
  );

  const handleSelectOutage = useCallback(
    (outage: NormalizedOutage | null, zoom = false) => {
      setSelectedOutage(outage);
      if (outage) {
        setSelectedCounty(null);
      }
      if (outage && zoom) {
        setFocusOutage(outage);
        setFocusTrigger((n) => n + 1);
      }
    },
    []
  );

  const filteredRegions = useMemo(() => {
    if (!feed) return [];
    const q = searchQuery.trim().toLowerCase();
    const counties = feed.by_county ?? [];

    return feed.by_region.filter((r) => {
      if (activeCountry && r.country !== activeCountry) return false;
      if (!q) return true;
      if (
        r.region_name.toLowerCase().includes(q) ||
        r.region.toLowerCase().includes(q) ||
        (COUNTRY_NAMES[r.country] ?? '').toLowerCase().includes(q)
      ) {
        return true;
      }
      return counties.some(
        (c) => c.region === r.region && c.name.toLowerCase().includes(q)
      );
    });
  }, [feed, activeCountry, searchQuery]);

  const filteredCounties = useMemo(() => {
    if (!feed?.by_county) return [];
    const q = searchQuery.trim().toLowerCase();
    return feed.by_county.filter((c) => {
      if (activeCountry && c.country !== activeCountry) return false;
      if (selectedRegion && c.region !== selectedRegion) return false;
      if (q && dashboardMode === 'admin' && sidebarSubView === 'primary') {
        const regionMatch = feed.by_region.some(
          (r) =>
            r.region === c.region &&
            (r.region_name.toLowerCase().includes(q) ||
              r.region.toLowerCase().includes(q))
        );
        if (!regionMatch && !c.name.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [feed, activeCountry, selectedRegion, searchQuery, dashboardMode, sidebarSubView]);

  const filteredUtilities = useMemo(() => {
    const list = feed?.by_utility ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((u) => {
      if (activeCountry && u.country !== activeCountry) return false;
      if (selectedRegion && u.region !== selectedRegion) return false;
      if (q) {
        const hay = `${u.utility_name} ${u.region} ${u.region_name} ${u.country} ${
          COUNTRY_NAMES[u.country] ?? ''
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [feed, activeCountry, selectedRegion, searchQuery]);

  // Compute geographic marker centroid for each utility in By Utility map mode
  const utilityMapPoints = useMemo<UtilityMapPoint[]>(() => {
    if (!feed) return [];
    const outageCoords = new Map<
      string,
      { latSum: number; lngSum: number; weight: number }
    >();
    for (const o of feed.outages) {
      if (!o.location) continue;
      const w = Math.max(1, o.customers_affected ?? 1);
      const cur = outageCoords.get(o.utility_id) ?? {
        latSum: 0,
        lngSum: 0,
        weight: 0,
      };
      cur.latSum += o.location.lat * w;
      cur.lngSum += o.location.lng * w;
      cur.weight += w;
      outageCoords.set(o.utility_id, cur);
    }

    const regionLocMap = new Map<string, { lat: number; lng: number }>();
    for (const r of feed.by_region) {
      if (r.location) regionLocMap.set(r.region, r.location);
    }

    const pts: UtilityMapPoint[] = [];
    for (const u of filteredUtilities) {
      const weighted = outageCoords.get(u.utility_id);
      const loc = weighted
        ? {
            lat: weighted.latSum / weighted.weight,
            lng: weighted.lngSum / weighted.weight,
          }
        : regionLocMap.get(u.region);
      if (loc) {
        pts.push({ utility: u, location: loc });
      }
    }
    return pts.sort((a, b) => b.utility.customers_out - a.utility.customers_out);
  }, [feed, filteredUtilities]);

  const filteredOutages = useMemo(() => {
    if (!feed) return [];
    const q = searchQuery.trim().toLowerCase();

    return feed.outages.filter((o) => {
      if (!o.location && !o.polygon) return false;
      if (activeCountry && o.country !== activeCountry) return false;
      if (selectedRegion && o.region !== selectedRegion) return false;
      if (selectedUtilityId && o.utility_id !== selectedUtilityId) return false;
      if (typeFilter !== 'all' && o.outage_type !== typeFilter) return false;

      if (q && sidebarSubView === 'incidents') {
        const hay = [
          o.utility_name,
          o.municipality,
          o.area,
          o.region,
          o.country,
          COUNTRY_NAMES[o.country],
          o.cause_raw,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    feed,
    activeCountry,
    selectedRegion,
    selectedUtilityId,
    typeFilter,
    searchQuery,
    sidebarSubView,
  ]);

  const scopeSummary = useMemo<ScopeSummary>(() => {
    if (!feed) {
      return {
        label: 'Worldwide Outages',
        sublabel: 'Loading live utility reports…',
        flagCountry: null,
        flagRegion: null,
        customersOut: 0,
        customersTracked: null,
        percentOut: null,
        outagesCount: 0,
        utilitiesCount: 0,
        isFiltered: false,
      };
    }

    if (selectedCounty) {
      return {
        label: selectedCounty.name,
        sublabel: `${COUNTRY_NAMES[selectedCounty.country] ?? selectedCounty.country} · ${
          selectedCounty.utilities.join(', ') || selectedCounty.region
        }`,
        flagCountry: selectedCounty.country,
        flagRegion: selectedCounty.region,
        customersOut: selectedCounty.customers_affected,
        customersTracked: selectedCounty.customers_served,
        percentOut: selectedCounty.percent_out,
        outagesCount: selectedCounty.outages_count,
        utilitiesCount: selectedCounty.utilities.length,
        isFiltered: true,
      };
    }

    if (selectedUtilityId) {
      const util = (feed.by_utility ?? []).find(
        (u) => u.utility_id === selectedUtilityId
      );
      if (util) {
        return {
          label: util.utility_name,
          sublabel: `${util.region_name} · ${
            COUNTRY_NAMES[util.country] ?? util.country
          }`,
          flagCountry: util.country,
          flagRegion: util.region,
          customersOut: util.customers_out,
          customersTracked: util.customers_tracked,
          percentOut: util.percent_out,
          outagesCount: util.outages_count,
          utilitiesCount: 1,
          isFiltered: true,
        };
      }
    }

    if (selectedRegion) {
      const reg = feed.by_region.find((r) => r.region === selectedRegion);
      if (reg) {
        const regUtils = (feed.by_utility ?? []).filter(
          (u) => u.region === selectedRegion
        );
        return {
          label: reg.region_name,
          sublabel: `${COUNTRY_NAMES[reg.country] ?? reg.country} · ${reg.counties_count} tracked areas`,
          flagCountry: reg.country,
          flagRegion: reg.region,
          customersOut: reg.customers_affected,
          customersTracked: reg.customers_served,
          percentOut: reg.percent_out,
          outagesCount: reg.outages_count,
          utilitiesCount: regUtils.length || reg.utilities_succeeded,
          isFiltered: true,
        };
      }
    }

    if (activeCountry) {
      const countrySum = countrySummaries.find(
        (c) => c.country === activeCountry
      );
      if (countrySum) {
        return {
          label: countrySum.country_name,
          sublabel: `${countrySum.regions_count} ${
            countrySum.regions_count === 1 ? 'region' : 'states & regions'
          } · ${countrySum.utilities_count} utilities`,
          flagCountry: countrySum.country,
          flagRegion: null,
          customersOut: countrySum.customers_affected,
          customersTracked: countrySum.customers_served,
          percentOut: countrySum.percent_out,
          outagesCount: countrySum.outages_count,
          utilitiesCount: countrySum.utilities_count,
          isFiltered: true,
        };
      }
    }

    const totalOut = feed.by_region.reduce(
      (sum, r) => sum + r.customers_affected,
      0
    );
    const totalTracked = feed.by_region.reduce(
      (sum, r) => sum + (r.customers_served ?? 0),
      0
    );
    const totalOutages = feed.by_region.reduce(
      (sum, r) => sum + r.outages_count,
      0
    );
    return {
      label: 'Worldwide Summary',
      sublabel: `${countrySummaries.length} countries · ${feed.by_region.length} states & regions`,
      flagCountry: null,
      flagRegion: null,
      customersOut: totalOut,
      customersTracked: totalTracked > 0 ? totalTracked : null,
      percentOut:
        totalTracked > 0
          ? Number(((totalOut / totalTracked) * 100).toFixed(4))
          : null,
      outagesCount: totalOutages,
      utilitiesCount: (feed.by_utility ?? []).length,
      isFiltered: false,
    };
  }, [
    feed,
    selectedCounty,
    selectedUtilityId,
    selectedRegion,
    activeCountry,
    countrySummaries,
  ]);

  const handleZoomLevelChange = useCallback((level: ActiveAdminLevel) => {
    setActiveAdminLevel(level);
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090E1A] text-slate-100">
      {/* Top Header Bar: 3-Zone Contract */}
      <header className="flex h-[54px] shrink-0 items-center justify-between gap-6 border-b border-slate-800 bg-[#0F172A] px-4">
        {/* Zone 1: Brand Wordmark */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={handleResetScope}
            className="flex items-center gap-2 whitespace-nowrap text-left transition-opacity hover:opacity-90"
          >
            <Zap className="h-4 w-4 text-amber-400" />
            <span className="text-[15px] font-bold tracking-tight text-slate-100">
              poweroutagemap<span className="text-sky-400">.live</span>
            </span>
          </button>
        </div>

        {/* Zone 2: Dashboard Mode Switcher (By Admin Area | By Utility) */}
        <nav
          className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090E1A] p-1"
          aria-label="Dashboard view mode"
        >
          <button
            type="button"
            onClick={() => handleModeChange('admin')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              dashboardMode === 'admin'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Globe2 className="h-3.5 w-3.5" />
            By Admin Area
          </button>

          <button
            type="button"
            onClick={() => handleModeChange('utility')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              dashboardMode === 'utility'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            By Utility
          </button>
        </nav>

        {/* Zone 3: Timestamp + Theme + Primary Refresh Action */}
        <div className="flex items-center gap-2.5 shrink-0">
          {feed && (
            <span className="hidden font-mono text-[11px] text-slate-400 tabular-nums lg:inline">
              Updated {formatUpdatedTime(feed.generated_at)}
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              setMapTheme((t) => (t === 'dark' ? 'light' : 'dark'))
            }
            className="rounded-md border border-slate-800 bg-[#0B1120] p-1.5 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100"
            title={
              mapTheme === 'dark'
                ? 'Switch to light map'
                : 'Switch to dark map'
            }
            aria-label="Toggle map basemap theme"
          >
            {mapTheme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <Sidebar
            dashboardMode={dashboardMode}
            subView={sidebarSubView}
            onSubViewChange={setSidebarSubView}
            scopeSummary={scopeSummary}
            onResetScope={handleResetScope}
            countries={countrySummaries}
            filteredRegions={filteredRegions}
            filteredCounties={filteredCounties}
            filteredUtilities={filteredUtilities}
            filteredOutages={filteredOutages}
            activeCountry={activeCountry}
            selectedRegion={selectedRegion}
            selectedCounty={selectedCounty}
            selectedUtilityId={selectedUtilityId}
            selectedOutage={selectedOutage}
            onSelectCountry={handleSelectCountry}
            onSelectRegion={handleSelectRegion}
            onSelectCounty={handleSelectCounty}
            onSelectUtility={handleSelectUtility}
            onSelectOutage={(o, zoom) => handleSelectOutage(o, zoom)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            typeFilter={typeFilter}
            onTypeFilterChange={setTypeFilter}
          />
        )}

        {/* Map Canvas Container */}
        <main className="relative min-w-0 flex-1 bg-[#090E1A]">
          <OutageMap
            dashboardMode={dashboardMode}
            outages={filteredOutages}
            countries={countrySummaries}
            regions={filteredRegions}
            counties={filteredCounties}
            utilityPoints={utilityMapPoints}
            layers={layers}
            selectedOutage={selectedOutage}
            selectedCountry={activeCountry}
            selectedRegion={selectedRegion}
            selectedCounty={selectedCounty}
            selectedUtilityId={selectedUtilityId}
            onSelectOutage={(o) => handleSelectOutage(o, false)}
            onSelectCountry={(country) => {
              handleSelectCountry(country);
              setDashboardMode('admin');
              setSidebarSubView('primary');
            }}
            onSelectRegion={(code) => {
              handleSelectRegion(code);
              setDashboardMode('admin');
              setSidebarSubView('primary');
            }}
            onSelectCounty={(county) => {
              handleSelectCounty(county);
              setDashboardMode('admin');
              setSidebarSubView('primary');
            }}
            onSelectUtility={(utility) => {
              handleSelectUtility(utility);
              setDashboardMode('utility');
              setSidebarSubView('primary');
            }}
            onZoomLevelChange={handleZoomLevelChange}
            viewportBounds={viewportBounds}
            viewportTrigger={viewportTrigger}
            focusOutage={focusOutage}
            focusTrigger={focusTrigger}
            theme={mapTheme}
          />

          {/* Top-Right Floating Map Controls */}
          <div className="absolute top-3 right-3 z-[450] flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#0F172A]/92 p-1 shadow-xl backdrop-blur-md">
            {dashboardMode === 'admin' && layers.adminNumbers && (
              <span className="hidden border-r border-slate-800 pr-2.5 pl-2 text-[11px] text-slate-400 sm:inline">
                Showing:{' '}
                <strong className="font-medium text-slate-200">
                  {ADMIN_LEVEL_LABEL[activeAdminLevel]}
                </strong>
              </span>
            )}

            <button
              type="button"
              onClick={() =>
                setLayers((l) => ({ ...l, adminNumbers: !l.adminNumbers }))
              }
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                layers.adminNumbers
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <Hash className="h-3.5 w-3.5" />
              {dashboardMode === 'admin' ? 'Area Counts' : 'Utility Counts'}
            </button>

            <button
              type="button"
              onClick={() =>
                setLayers((l) => ({ ...l, incidents: !l.incidents }))
              }
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                layers.incidents
                  ? 'bg-red-500/20 text-red-300'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <MapPin className="h-3.5 w-3.5" />
              Outage Pins
            </button>

            {scopeSummary.isFiltered && (
              <button
                type="button"
                onClick={handleResetScope}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded border-l border-slate-800 pl-2.5 pr-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:text-white"
                title="Reset to world view"
              >
                <RotateCcw className="h-3 w-3" />
                World
              </button>
            )}
          </div>

          {/* Loading or Error Banner */}
          {loading && (
            <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center bg-[#090E1A]/60 backdrop-blur-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0F172A] px-4 py-3 text-xs font-medium text-slate-200 shadow-xl">
                Loading live outage map…
              </div>
            </div>
          )}

          {error && (
            <div className="absolute top-14 left-1/2 z-[500] -translate-x-1/2 rounded-md border border-red-500/40 bg-[#0F172A]/95 px-3.5 py-2 text-xs text-red-300 shadow-lg">
              {error}
            </div>
          )}

          {/* Bottom-Left Compact Legend */}
          <div className="pointer-events-none absolute bottom-3 left-3 z-[450] flex items-center gap-4 rounded-md border border-slate-800 bg-[#0F172A]/90 px-3 py-2 text-[11px] text-slate-300 backdrop-blur-sm">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-red-300 bg-red-500" />
              Unplanned
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-amber-200 bg-amber-500" />
              Planned
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-3.5 border border-dashed border-amber-400 bg-amber-500/20" />
              Affected area
            </span>
            <span className="hidden font-mono text-slate-400 tabular-nums sm:inline">
              {filteredOutages.length.toLocaleString()} active outages
            </span>
          </div>

          {/* Selected Incident or Area Detail Drawer */}
          {selectedOutage ? (
            <IncidentDrawer
              outage={selectedOutage}
              onClose={() => setSelectedOutage(null)}
              onZoomTo={(o) => {
                setFocusOutage(o);
                setFocusTrigger((n) => n + 1);
              }}
            />
          ) : selectedCounty ? (
            <CountyDrawer
              county={selectedCounty}
              onClose={() => setSelectedCounty(null)}
              onZoomTo={zoomToCounty}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
