import {
  Download,
  Hash,
  Layers,
  MapPin,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Sun,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CountyDrawer } from './components/CountyDrawer.tsx';
import { IncidentDrawer } from './components/IncidentDrawer.tsx';
import { OutageMap } from './components/OutageMap.tsx';
import { Sidebar, type SidebarTab } from './components/Sidebar.tsx';
import {
  COUNTRY_NAMES,
  REGION_PRESETS,
  type ConsolidatedFeed,
  type CountyAreaSummary,
  type GeometryFilter,
  type MapLayerVisibility,
  type MapTheme,
  type NormalizedOutage,
  type OutageTypeFilter,
  type RegionPreset,
  type UtilityBreakdownRow,
} from './types/outages.ts';

function formatRelativeTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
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
  const latPad = Math.max(0.25, (maxLat - minLat) * 0.12, maxLat === minLat ? padDeg : 0);
  const lngPad = Math.max(0.25, (maxLng - minLng) * 0.12, maxLng === minLng ? padDeg : 0);
  return [
    [minLat - latPad, minLng - lngPad],
    [maxLat + latPad, maxLng + lngPad],
  ];
}

export default function App() {
  const [feed, setFeed] = useState<ConsolidatedFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activePreset, setActivePreset] = useState<RegionPreset>(
    REGION_PRESETS[0]
  );
  const [viewportBounds, setViewportBounds] = useState<
    [[number, number], [number, number]]
  >(REGION_PRESETS[0].bounds);
  const [viewportTrigger, setViewportTrigger] = useState(0);

  const [activeCountry, setActiveCountry] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [selectedCounty, setSelectedCounty] =
    useState<CountyAreaSummary | null>(null);
  const [selectedUtilityId, setSelectedUtilityId] = useState<string | null>(
    null
  );

  const [activeTab, setActiveTab] = useState<SidebarTab>('regions');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<OutageTypeFilter>('all');
  const [geometryFilter, setGeometryFilter] = useState<GeometryFilter>('all');
  const [mapTheme, setMapTheme] = useState<MapTheme>('dark');
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [layers, setLayers] = useState<MapLayerVisibility>({
    incidents: true,
    stateNumbers: true,
    countyNumbers: false,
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
        err instanceof Error ? err.message : 'Unable to load outage feed'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed]);

  const flyToBounds = useCallback((bounds: [[number, number], [number, number]]) => {
    setViewportBounds(bounds);
    setViewportTrigger((n) => n + 1);
  }, []);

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
        err instanceof Error ? err.message : 'Failed to refresh live ETL feed'
      );
    } finally {
      setRefreshing(false);
    }
  };

  const handleResetScope = () => {
    setSelectedRegion(null);
    setSelectedCounty(null);
    setSelectedUtilityId(null);
    setSelectedOutage(null);
    setActiveCountry(null);
    setActivePreset(REGION_PRESETS[0]);
    setLayers((l) => ({ ...l, stateNumbers: true, countyNumbers: false }));
    flyToBounds(REGION_PRESETS[0].bounds);
  };

  const handlePresetClick = (preset: RegionPreset) => {
    setActivePreset(preset);
    setActiveCountry(
      preset.countries && preset.countries.length === 1
        ? preset.countries[0]
        : null
    );
    setSelectedRegion(null);
    setSelectedCounty(null);
    setSelectedUtilityId(null);
    setSelectedOutage(null);
    flyToBounds(preset.bounds);
  };

  const handleCountryClick = (country: string | null) => {
    setActiveCountry(country);
    setSelectedRegion(null);
    setSelectedCounty(null);
    setSelectedUtilityId(null);
    setSelectedOutage(null);

    if (country) {
      const matched = REGION_PRESETS.find(
        (p) => p.countries?.length === 1 && p.countries[0] === country
      );
      if (matched) {
        setActivePreset(matched);
        flyToBounds(matched.bounds);
        return;
      }
      if (['GB', 'IE', 'NL', 'PL'].includes(country)) {
        const eu = REGION_PRESETS.find((p) => p.id === 'eu');
        if (eu) {
          setActivePreset(eu);
          flyToBounds(eu.bounds);
          return;
        }
      }
      if (country === 'BR') {
        const sa = REGION_PRESETS.find((p) => p.id === 'sa');
        if (sa) setActivePreset(sa);
        flyToBounds([
          [-23.2, -51.5],
          [-14.0, -39.5],
        ]);
        return;
      }
      if (country === 'AR') {
        const sa = REGION_PRESETS.find((p) => p.id === 'sa');
        if (sa) setActivePreset(sa);
        flyToBounds([
          [-35.25, -58.9],
          [-34.5, -57.85],
        ]);
        return;
      }
    }
    setActivePreset(REGION_PRESETS[0]);
    flyToBounds(REGION_PRESETS[0].bounds);
  };

  const handleSelectRegion = useCallback(
    (regionCode: string | null) => {
      setSelectedRegion(regionCode);
      setSelectedCounty(null);
      setSelectedUtilityId(null);
      setSelectedOutage(null);

      if (!regionCode || !feed) {
        flyToBounds(activePreset.bounds);
        return;
      }

      // Automatically turn on County Numbers when drilling into a specific State/Province
      setLayers((l) => ({ ...l, countyNumbers: true }));

      const regionPts: Array<{ lat: number; lng: number }> = [];
      for (const o of feed.outages) {
        if (o.region === regionCode && o.location) regionPts.push(o.location);
      }
      for (const c of feed.by_county ?? []) {
        if (c.region === regionCode && c.location && c.customers_affected > 0) {
          regionPts.push(c.location);
        }
      }

      const computed = computeBoundsFromPoints(regionPts, 1.8);
      if (computed) {
        flyToBounds(computed);
      } else {
        const reg = feed.by_region.find((r) => r.region === regionCode);
        if (reg?.location) {
          flyToBounds([
            [reg.location.lat - 2.5, reg.location.lng - 3],
            [reg.location.lat + 2.5, reg.location.lng + 3],
          ]);
        }
      }
    },
    [feed, activePreset.bounds, flyToBounds]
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
      setSelectedUtilityId(null);
      setSelectedOutage(null);
      setLayers((l) => ({ ...l, countyNumbers: true }));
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
        flyToBounds(activePreset.bounds);
        return;
      }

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
    [feed, activePreset.bounds, flyToBounds]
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

  const countryPredicate = useCallback(
    (country: string) => {
      if (activeCountry) return country === activeCountry;
      if (activePreset.countries) return activePreset.countries.includes(country);
      return true;
    },
    [activeCountry, activePreset]
  );

  const filteredRegions = useMemo(() => {
    if (!feed) return [];
    const q = searchQuery.trim().toLowerCase();
    const counties = feed.by_county ?? [];

    return feed.by_region.filter((r) => {
      if (!countryPredicate(r.country)) return false;
      if (!q) return true;
      if (
        r.region_name.toLowerCase().includes(q) ||
        r.region.toLowerCase().includes(q)
      ) {
        return true;
      }
      // Also match if any county in this region matches the search
      return counties.some(
        (c) => c.region === r.region && c.name.toLowerCase().includes(q)
      );
    });
  }, [feed, countryPredicate, searchQuery]);

  const filteredCounties = useMemo(() => {
    if (!feed?.by_county) return [];
    const q = searchQuery.trim().toLowerCase();
    return feed.by_county.filter((c) => {
      if (!countryPredicate(c.country)) return false;
      if (selectedRegion && c.region !== selectedRegion) return false;
      if (q && activeTab === 'regions') {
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
  }, [feed, countryPredicate, selectedRegion, searchQuery, activeTab]);

  const filteredUtilities = useMemo(() => {
    const list = feed?.by_utility ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((u) => {
      if (!countryPredicate(u.country)) return false;
      if (selectedRegion && u.region !== selectedRegion) return false;
      if (q) {
        const hay = `${u.utility_name} ${u.region} ${u.region_name} ${u.country}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [feed, countryPredicate, selectedRegion, searchQuery]);

  const filteredOutages = useMemo(() => {
    if (!feed) return [];
    const q = searchQuery.trim().toLowerCase();

    return feed.outages.filter((o) => {
      if (!o.location && !o.polygon) return false;
      if (!countryPredicate(o.country)) return false;
      if (selectedRegion && o.region !== selectedRegion) return false;
      if (selectedUtilityId && o.utility_id !== selectedUtilityId) return false;
      if (typeFilter !== 'all' && o.outage_type !== typeFilter) return false;
      if (geometryFilter === 'polygon' && !o.polygon) return false;

      if (q && activeTab === 'incidents') {
        const hay = [
          o.utility_name,
          o.municipality,
          o.area,
          o.region,
          o.country,
          o.cause_raw,
          o.source_outage_id,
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
    countryPredicate,
    selectedRegion,
    selectedUtilityId,
    typeFilter,
    geometryFilter,
    searchQuery,
    activeTab,
  ]);

  // Dynamic authoritative Hero KPI summary (Customers Out / Customers Tracked)
  const scopeSummary = useMemo(() => {
    if (!feed) {
      return {
        label: 'Global Outage Feed',
        sublabel: 'Loading live utility data…',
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
        sublabel: `${selectedCounty.region} · ${
          selectedCounty.utilities.join(', ') || 'County Rollup'
        }`,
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
          sublabel: `${util.region_name} (${util.region})`,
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
          sublabel: `${reg.region} · ${reg.counties_count} tracked localities`,
          customersOut: reg.customers_affected,
          customersTracked: reg.customers_served,
          percentOut: reg.percent_out,
          outagesCount: reg.outages_count,
          utilitiesCount: regUtils.length || reg.utilities_succeeded,
          isFiltered: true,
        };
      }
    }

    // Country or Region Preset scope
    const scopedRegions = feed.by_region.filter((r) => countryPredicate(r.country));
    const scopedUtils = (feed.by_utility ?? []).filter((u) =>
      countryPredicate(u.country)
    );
    const customersOut = scopedRegions.reduce(
      (sum, r) => sum + r.customers_affected,
      0
    );
    const customersTracked = scopedRegions.reduce(
      (sum, r) => sum + (r.customers_served ?? 0),
      0
    );
    const outagesCount = scopedRegions.reduce(
      (sum, r) => sum + r.outages_count,
      0
    );
    const percentOut =
      customersTracked > 0
        ? Number(((customersOut / customersTracked) * 100).toFixed(4))
        : null;

    const isFiltered = Boolean(activeCountry || activePreset.countries);
    const label = activeCountry
      ? COUNTRY_NAMES[activeCountry] ?? activeCountry
      : activePreset.label === 'Global'
        ? 'Global Grid Summary'
        : activePreset.label;

    return {
      label,
      sublabel: `${scopedRegions.length} states/regions · ${scopedUtils.length} utilities`,
      customersOut,
      customersTracked: customersTracked > 0 ? customersTracked : null,
      percentOut,
      outagesCount,
      utilitiesCount: scopedUtils.length,
      isFiltered,
    };
  }, [
    feed,
    selectedCounty,
    selectedUtilityId,
    selectedRegion,
    countryPredicate,
    activeCountry,
    activePreset,
  ]);

  const geoJsonDownloadHref = useMemo(() => {
    const params = new URLSearchParams();
    if (selectedUtilityId) {
      params.set('utility', selectedUtilityId);
    } else if (selectedRegion) {
      params.set('region', selectedRegion);
    } else if (activeCountry) {
      params.set('country', activeCountry);
    } else if (activePreset.countries) {
      params.set('country', activePreset.countries.join(','));
    }
    if (typeFilter !== 'all') {
      params.set('type', typeFilter);
    }
    const qs = params.toString();
    return `/api/outages.geojson${qs ? `?${qs}` : ''}`;
  }, [selectedUtilityId, selectedRegion, activeCountry, activePreset, typeFilter]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090E1A] text-slate-100">
      {/* Top Header Bar */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-slate-800 bg-[#0F172A] px-3.5">
        <div className="flex items-center gap-2.5">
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

          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-400" />
            <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-slate-100">
              Global Outage GeoJSON
            </span>
          </div>

          {feed && (
            <span className="hidden font-mono text-[11px] text-slate-400 xl:inline">
              · {feed.totals.utilities_succeeded} feeds · Updated{' '}
              {formatRelativeTime(feed.generated_at)}
            </span>
          )}
        </div>

        {/* Center: Region Quick-Jump Tabs */}
        <nav
          className="hidden items-center gap-1 md:flex"
          aria-label="Region presets"
        >
          {REGION_PRESETS.map((preset) => {
            const isActive =
              activePreset.id === preset.id &&
              !activeCountry &&
              !selectedRegion;
            const isSingleCountryMatch =
              activeCountry !== null &&
              !selectedRegion &&
              preset.countries?.length === 1 &&
              preset.countries[0] === activeCountry;
            const highlighted = isActive || isSingleCountryMatch;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePresetClick(preset)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  highlighted
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </nav>

        {/* Right: Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setMapTheme((t) => (t === 'dark' ? 'light' : 'dark'))
            }
            className="rounded-md border border-slate-800 bg-[#0B1120] p-1.5 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100"
            title={
              mapTheme === 'dark'
                ? 'Switch to Light basemap'
                : 'Switch to Dark basemap'
            }
            aria-label="Toggle map basemap theme"
          >
            {mapTheme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>

          <a
            href={geoJsonDownloadHref}
            download="power-outages-global.geojson"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            GeoJSON
          </a>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            {refreshing ? 'Extracting…' : 'Refresh Live'}
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <Sidebar
            feed={feed}
            scopeSummary={scopeSummary}
            onResetScope={handleResetScope}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            filteredRegions={filteredRegions}
            filteredCounties={filteredCounties}
            filteredUtilities={filteredUtilities}
            filteredOutages={filteredOutages}
            selectedRegion={selectedRegion}
            selectedCounty={selectedCounty}
            selectedUtilityId={selectedUtilityId}
            selectedOutage={selectedOutage}
            onSelectRegion={handleSelectRegion}
            onSelectCounty={handleSelectCounty}
            onSelectUtility={handleSelectUtility}
            onSelectOutage={(o, zoom) => handleSelectOutage(o, zoom)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            typeFilter={typeFilter}
            onTypeFilterChange={setTypeFilter}
            geometryFilter={geometryFilter}
            onGeometryFilterChange={setGeometryFilter}
            activeCountry={activeCountry}
            onSelectCountry={handleCountryClick}
          />
        )}

        {/* Map Canvas Container */}
        <main className="relative min-w-0 flex-1 bg-[#090E1A]">
          <OutageMap
            outages={filteredOutages}
            regions={filteredRegions}
            counties={filteredCounties}
            layers={layers}
            selectedOutage={selectedOutage}
            selectedRegion={selectedRegion}
            selectedCounty={selectedCounty}
            onSelectOutage={(o) => handleSelectOutage(o, false)}
            onSelectRegion={(code) => {
              handleSelectRegion(code);
              setActiveTab('regions');
            }}
            onSelectCounty={(county) => {
              handleSelectCounty(county);
              setActiveTab('regions');
            }}
            viewportBounds={viewportBounds}
            viewportTrigger={viewportTrigger}
            focusOutage={focusOutage}
            focusTrigger={focusTrigger}
            theme={mapTheme}
          />

          {/* Top-Right Floating Map Layer Overlay Bar (Apply State & County Numbers) */}
          <div className="absolute top-3 right-3 z-[450] flex items-center gap-1 rounded-md border border-slate-800 bg-[#0F172A]/92 p-1 shadow-xl backdrop-blur-md">
            <button
              type="button"
              onClick={() =>
                setLayers((l) => ({ ...l, stateNumbers: !l.stateNumbers }))
              }
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                layers.stateNumbers
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <Hash className="h-3.5 w-3.5" />
              State Numbers
            </button>

            <button
              type="button"
              onClick={() =>
                setLayers((l) => ({ ...l, countyNumbers: !l.countyNumbers }))
              }
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                layers.countyNumbers
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              County Numbers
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
              Incidents
            </button>
          </div>

          {/* Loading or Error Banner */}
          {loading && (
            <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center bg-[#090E1A]/60 backdrop-blur-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0F172A] px-4 py-3 text-xs font-medium text-slate-200 shadow-xl">
                Loading global GeoJSON outage feed…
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
              County Area
            </span>
            <span className="hidden font-mono text-slate-400 tabular-nums sm:inline">
              {filteredOutages.length.toLocaleString()} incidents
            </span>
          </div>

          {/* Selected Incident or County Inspector Drawer */}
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
