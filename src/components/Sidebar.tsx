import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Search,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  COUNTRY_NAMES,
  formatCompactNumber,
  formatPercentOut,
  type CountrySummary,
  type CountyAreaSummary,
  type DashboardMode,
  type NormalizedOutage,
  type OutageTypeFilter,
  type RegionSummary,
  type UtilityBreakdownRow,
} from '../types/outages.ts';
import { CountryFlag } from '../utils/flags.tsx';

export type SidebarSubView = 'primary' | 'incidents';
type UtilitySortKey =
  | 'customers_out'
  | 'customers_tracked'
  | 'percent_out'
  | 'outages_count'
  | 'utility_name';
type IncidentSortKey = 'customers_out' | 'utility_name' | 'newest';
type SortDirection = 'asc' | 'desc';

export interface ScopeSummary {
  label: string;
  sublabel: string;
  flagCountry: string | null;
  flagRegion: string | null;
  customersOut: number;
  customersTracked: number | null;
  percentOut: number | null;
  outagesCount: number;
  utilitiesCount: number;
  isFiltered: boolean;
}

interface SidebarProps {
  dashboardMode: DashboardMode;
  subView: SidebarSubView;
  onSubViewChange: (view: SidebarSubView) => void;
  scopeSummary: ScopeSummary;
  onResetScope: () => void;
  countries: CountrySummary[];
  filteredRegions: RegionSummary[];
  filteredCounties: CountyAreaSummary[];
  filteredUtilities: UtilityBreakdownRow[];
  filteredOutages: NormalizedOutage[];
  activeCountry: string | null;
  selectedRegion: string | null;
  selectedCounty: CountyAreaSummary | null;
  selectedUtilityId: string | null;
  selectedOutage: NormalizedOutage | null;
  onSelectCountry: (country: string | null) => void;
  onSelectRegion: (regionCode: string | null) => void;
  onSelectCounty: (county: CountyAreaSummary) => void;
  onSelectUtility: (utility: UtilityBreakdownRow | null) => void;
  onSelectOutage: (outage: NormalizedOutage, zoom: boolean) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  typeFilter: OutageTypeFilter;
  onTypeFilterChange: (t: OutageTypeFilter) => void;
}

export function Sidebar({
  dashboardMode,
  subView,
  onSubViewChange,
  scopeSummary,
  onResetScope,
  countries,
  filteredRegions,
  filteredCounties,
  filteredUtilities,
  filteredOutages,
  activeCountry,
  selectedRegion,
  selectedCounty,
  selectedUtilityId,
  selectedOutage,
  onSelectCountry,
  onSelectRegion,
  onSelectCounty,
  onSelectUtility,
  onSelectOutage,
  searchQuery,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
}: SidebarProps) {
  const [expandedCountries, setExpandedCountries] = useState<Set<string>>(
    () => new Set(['US', 'CA'])
  );
  const [expandedRegions, setExpandedRegions] = useState<Set<string>>(
    () => new Set()
  );
  const [showZeroOutCounties, setShowZeroOutCounties] = useState(false);
  const [utilitySort, setUtilitySort] = useState<UtilitySortKey>('customers_out');
  const [utilitySortDir, setUtilitySortDir] = useState<SortDirection>('desc');
  const [incidentSort, setIncidentSort] = useState<IncidentSortKey>('customers_out');
  const [incidentSortDir, setIncidentSortDir] = useState<SortDirection>('desc');
  const [visibleLimit, setVisibleLimit] = useState(120);

  const regionsByCountry = useMemo(() => {
    const map = new Map<string, RegionSummary[]>();
    for (const r of filteredRegions) {
      const list = map.get(r.country) ?? [];
      list.push(r);
      map.set(r.country, list);
    }
    return map;
  }, [filteredRegions]);

  const countiesByRegion = useMemo(() => {
    const map = new Map<string, CountyAreaSummary[]>();
    for (const c of filteredCounties) {
      const list = map.get(c.region) ?? [];
      list.push(c);
      map.set(c.region, list);
    }
    return map;
  }, [filteredCounties]);

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return countries.filter((c) => {
      if (activeCountry && c.country !== activeCountry) return false;
      if (!q) return true;
      if (
        c.country_name.toLowerCase().includes(q) ||
        c.country.toLowerCase().includes(q)
      ) {
        return true;
      }
      return (regionsByCountry.get(c.country)?.length ?? 0) > 0;
    });
  }, [countries, activeCountry, searchQuery, regionsByCountry]);

  const handleUtilitySortClick = (key: UtilitySortKey) => {
    if (utilitySort === key) {
      setUtilitySortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setUtilitySort(key);
      setUtilitySortDir(key === 'utility_name' ? 'asc' : 'desc');
    }
  };

  const handleIncidentSortClick = (key: IncidentSortKey) => {
    if (incidentSort === key) {
      setIncidentSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setIncidentSort(key);
      setIncidentSortDir(key === 'utility_name' ? 'asc' : 'desc');
    }
    setVisibleLimit(120);
  };

  const sortedUtilities = useMemo(() => {
    const copy = [...filteredUtilities];
    const dir = utilitySortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      if (utilitySort === 'utility_name') {
        const cmp = a.utility_name.localeCompare(b.utility_name, undefined, {
          sensitivity: 'base',
        });
        return cmp !== 0 ? cmp * dir : b.customers_out - a.customers_out;
      }
      if (utilitySort === 'customers_tracked') {
        return ((a.customers_tracked ?? -1) - (b.customers_tracked ?? -1)) * dir;
      }
      if (utilitySort === 'percent_out') {
        return ((a.percent_out ?? -1) - (b.percent_out ?? -1)) * dir;
      }
      if (utilitySort === 'outages_count') {
        const cmp = (a.outages_count - b.outages_count) * dir;
        return cmp !== 0 ? cmp : (a.customers_out - b.customers_out) * dir;
      }
      const cmp = (a.customers_out - b.customers_out) * dir;
      return cmp !== 0 ? cmp : (a.outages_count - b.outages_count) * dir;
    });
    return copy;
  }, [filteredUtilities, utilitySort, utilitySortDir]);

  const sortedOutages = useMemo(() => {
    const copy = [...filteredOutages];
    const dir = incidentSortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      if (incidentSort === 'utility_name') {
        const cmp = a.utility_name.localeCompare(b.utility_name, undefined, {
          sensitivity: 'base',
        });
        return cmp !== 0
          ? cmp * dir
          : (b.customers_affected ?? -1) - (a.customers_affected ?? -1);
      }
      if (incidentSort === 'newest') {
        const ta = a.start_time ? Date.parse(a.start_time) : 0;
        const tb = b.start_time ? Date.parse(b.start_time) : 0;
        const cmp = ((Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0)) * dir;
        return cmp !== 0
          ? cmp
          : (b.customers_affected ?? -1) - (a.customers_affected ?? -1);
      }
      return ((a.customers_affected ?? -1) - (b.customers_affected ?? -1)) * dir;
    });
    return copy;
  }, [filteredOutages, incidentSort, incidentSortDir]);

  const visibleOutages = useMemo(
    () => sortedOutages.slice(0, visibleLimit),
    [sortedOutages, visibleLimit]
  );

  const toggleExpandCountry = (code: string) => {
    setExpandedCountries((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const toggleExpandRegion = (regionCode: string) => {
    setExpandedRegions((prev) => {
      const next = new Set(prev);
      if (next.has(regionCode)) next.delete(regionCode);
      else next.add(regionCode);
      return next;
    });
  };

  const renderRegionRow = (reg: RegionSummary, indented: boolean) => {
    const allRegionCounties = countiesByRegion.get(reg.region) ?? [];
    const visibleCounties = showZeroOutCounties
      ? allRegionCounties
      : allRegionCounties.filter(
          (c) => c.customers_affected > 0 || c.outages_count > 0
        );
    const isSelected = selectedRegion === reg.region;
    const isExpanded =
      expandedRegions.has(reg.region) ||
      isSelected ||
      (searchQuery.trim().length > 0 && visibleCounties.length > 0);
    const barPct = Math.min(100, (reg.percent_out ?? 0) * 20);

    return (
      <div key={reg.region}>
        <div
          className={`flex items-start gap-1.5 py-2.5 pr-3.5 transition-colors ${
            indented ? 'pl-6' : 'pl-3'
          } ${isSelected ? 'bg-sky-500/12' : 'hover:bg-slate-900/70'}`}
        >
          {visibleCounties.length > 0 ? (
            <button
              type="button"
              onClick={() => toggleExpandRegion(reg.region)}
              className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              aria-label={`Toggle localities for ${reg.region_name}`}
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <span className="mt-0.5 inline-block h-4 w-4 shrink-0" />
          )}

          <button
            type="button"
            onClick={() => {
              onSelectRegion(isSelected ? null : reg.region);
              setExpandedRegions((prev) => new Set(prev).add(reg.region));
            }}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <CountryFlag country={reg.country} region={reg.region} size="xs" />
                <span className="truncate text-xs font-semibold text-slate-100">
                  {reg.region_name}
                </span>
              </div>
              <span
                className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                  reg.customers_affected > 0 ? 'text-red-400' : 'text-slate-500'
                }`}
              >
                {reg.customers_affected.toLocaleString()}
              </span>
            </div>

            <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
              <span>
                {reg.customers_served !== null
                  ? `${reg.customers_served.toLocaleString()} tracked`
                  : 'Tracked N/A'}
              </span>
              <span>
                {formatPercentOut(reg.percent_out)} · {reg.outages_count} out
              </span>
            </div>

            <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full ${
                  (reg.percent_out ?? 0) >= 1
                    ? 'bg-red-500'
                    : (reg.percent_out ?? 0) >= 0.2
                      ? 'bg-amber-400'
                      : 'bg-sky-400/80'
                }`}
                style={{
                  width: `${reg.customers_affected > 0 ? Math.max(2, barPct) : 0}%`,
                }}
              />
            </div>
          </button>
        </div>

        {/* Nested County / Municipality Breakdown */}
        {isExpanded && visibleCounties.length > 0 && (
          <div className="border-t border-slate-800/50 bg-[#080D18] divide-y divide-slate-800/40">
            {visibleCounties.slice(0, 60).map((county) => {
              const isCountySelected = selectedCounty?.id === county.id;
              return (
                <button
                  key={county.id}
                  type="button"
                  onClick={() => onSelectCounty(county)}
                  className={`flex w-full items-center justify-between gap-2 py-2 pr-3.5 text-left transition-colors ${
                    indented ? 'pl-12' : 'pl-9'
                  } ${isCountySelected ? 'bg-sky-500/15' : 'hover:bg-slate-900/70'}`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs text-slate-200">
                      {county.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                      {county.customers_served !== null ? (
                        <span>{county.customers_served.toLocaleString()} tracked</span>
                      ) : (
                        <span>{county.utilities[0] ?? county.area_type}</span>
                      )}
                      {county.percent_out !== null && county.customers_affected > 0 && (
                        <>
                          <span>·</span>
                          <span>{formatPercentOut(county.percent_out)}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono tabular-nums">
                    <div
                      className={`text-xs font-semibold ${
                        county.customers_affected > 0
                          ? 'text-slate-100'
                          : 'text-slate-500'
                      }`}
                    >
                      {county.customers_affected.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {county.outages_count} out
                    </div>
                  </div>
                </button>
              );
            })}
            {visibleCounties.length > 60 && (
              <div className="py-1.5 pr-3.5 pl-12 font-mono text-[10px] text-slate-500">
                +{visibleCounties.length - 60} more localities (use search to filter)
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="flex h-full w-[372px] shrink-0 flex-col border-r border-slate-800 bg-[#0B1120]">
      {/* Scope KPI Hero (Customers Out / Customers Tracked) */}
      <div className="border-b border-slate-800 bg-[#0F172A]/80 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {scopeSummary.flagCountry && (
              <CountryFlag
                country={scopeSummary.flagCountry}
                region={scopeSummary.flagRegion}
                size="md"
              />
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-100">
                {scopeSummary.label}
              </div>
              <div className="truncate text-[11px] text-slate-400">
                {scopeSummary.sublabel}
              </div>
            </div>
          </div>
          {scopeSummary.isFiltered && (
            <button
              type="button"
              onClick={onResetScope}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-white"
            >
              <X className="h-3 w-3" />
              World
            </button>
          )}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-800/90 pt-3">
          <div>
            <div className="text-[11px] font-medium text-slate-400">
              Customers Out
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-red-400 tabular-nums">
              {scopeSummary.customersOut.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-400">
              Customers Tracked
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {scopeSummary.customersTracked !== null
                ? scopeSummary.customersTracked.toLocaleString()
                : '—'}
            </div>
          </div>
        </div>

        <div className="mt-2.5 flex items-center gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
          <span>
            Outage Rate:{' '}
            <strong className="font-semibold text-slate-200">
              {formatPercentOut(scopeSummary.percentOut)}
            </strong>
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-semibold text-slate-200">
              {scopeSummary.outagesCount.toLocaleString()}
            </strong>{' '}
            outages
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-semibold text-slate-200">
              {scopeSummary.utilitiesCount}
            </strong>{' '}
            utilities
          </span>
        </div>
      </div>

      {/* Mode-Aligned 2-Tab Sub-Navigation */}
      <div className="grid grid-cols-2 border-b border-slate-800 text-xs font-medium">
        <button
          type="button"
          onClick={() => onSubViewChange('primary')}
          className={`whitespace-nowrap border-b-2 py-2.5 transition-colors ${
            subView === 'primary'
              ? 'border-sky-400 bg-slate-900/60 text-slate-100'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          {dashboardMode === 'admin'
            ? activeCountry
              ? `Sub-regions (${filteredRegions.length})`
              : `Countries & Regions (${countries.length})`
            : `Utilities (${filteredUtilities.length})`}
        </button>
        <button
          type="button"
          onClick={() => onSubViewChange('incidents')}
          className={`whitespace-nowrap border-b-2 py-2.5 transition-colors ${
            subView === 'incidents'
              ? 'border-sky-400 bg-slate-900/60 text-slate-100'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Live Outages ({filteredOutages.length})
        </button>
      </div>

      {/* Search + Flagged Country Filter Bar */}
      <div className="space-y-2 border-b border-slate-800 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              onSearchChange(e.target.value);
              setVisibleLimit(120);
            }}
            placeholder={
              subView === 'incidents'
                ? 'Search utility, city, cause...'
                : dashboardMode === 'admin'
                  ? 'Search country, state, or county...'
                  : 'Search utility company or region...'
            }
            className="w-full rounded-md border border-slate-800 bg-[#0F172A] py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>

        {/* Flagged Country Filter Row */}
        {countries.length > 0 && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => onSelectCountry(null)}
              className={`whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                activeCountry === null
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                  : 'border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              All
            </button>
            {countries.map((c) => (
              <button
                key={c.country}
                type="button"
                onClick={() =>
                  onSelectCountry(activeCountry === c.country ? null : c.country)
                }
                title={`${c.country_name}: ${c.customers_affected.toLocaleString()} out`}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                  activeCountry === c.country
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                    : 'border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <CountryFlag country={c.country} size="xs" />
                <span>{c.country}</span>
                <span className="text-slate-400">
                  {formatCompactNumber(c.customers_affected)}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Context Toolbar */}
        {subView === 'primary' && dashboardMode === 'admin' && (
          <div className="flex items-center justify-between pt-0.5 text-[11px] text-slate-400">
            <span>Select a country or state to zoom</span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={showZeroOutCounties}
                onChange={(e) => setShowZeroOutCounties(e.target.checked)}
                className="h-3 w-3 rounded border-slate-700 bg-slate-900 accent-sky-500"
              />
              <span>Show 0-out areas</span>
            </label>
          </div>
        )}

        {subView === 'primary' && dashboardMode === 'utility' && (
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
            <span className="shrink-0 text-slate-400">Sort</span>
            <div className="inline-flex rounded border border-slate-800 bg-[#0F172A] p-0.5">
              {(
                [
                  ['customers_out', 'Out'],
                  ['utility_name', 'Company'],
                  ['customers_tracked', 'Tracked'],
                  ['percent_out', '% Out'],
                  ['outages_count', 'Count'],
                ] as const
              ).map(([key, label]) => {
                const isActive = utilitySort === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleUtilitySortClick(key)}
                    className={`whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-colors ${
                      isActive
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                    {isActive ? (utilitySortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {subView === 'incidents' && (
          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-md border border-slate-800 bg-[#0F172A] p-0.5 text-[11px]">
                {(['all', 'unplanned', 'planned'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onTypeFilterChange(mode)}
                    className={`whitespace-nowrap rounded px-2 py-0.5 font-medium capitalize transition-colors ${
                      typeFilter === mode
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>

              <div className="inline-flex rounded border border-slate-800 bg-[#0F172A] p-0.5 text-[11px]">
                {(
                  [
                    ['customers_out', 'Out'],
                    ['utility_name', 'Company'],
                    ['newest', 'Recent'],
                  ] as const
                ).map(([key, label]) => {
                  const isActive = incidentSort === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleIncidentSortClick(key)}
                      className={`whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-colors ${
                        isActive
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                      {isActive ? (incidentSortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* VIEW 1A: BY ADMIN AREA (Country -> State/Sub-region -> County/Municipality) */}
      {subView === 'primary' && dashboardMode === 'admin' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {activeCountry ? (
            filteredRegions.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500">
                No regions match your search.
              </div>
            ) : (
              filteredRegions.map((reg) => renderRegionRow(reg, false))
            )
          ) : filteredCountries.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No countries or regions match your search.
            </div>
          ) : (
            filteredCountries.map((c) => {
              const childRegions = regionsByCountry.get(c.country) ?? [];
              const isCountryExpanded =
                expandedCountries.has(c.country) ||
                searchQuery.trim().length > 0;
              const barPct = Math.min(100, (c.percent_out ?? 0) * 20);

              return (
                <div key={c.country}>
                  <div className="flex items-start gap-1.5 bg-[#0D1526]/65 px-3 py-2.5 transition-colors hover:bg-slate-900/80">
                    <button
                      type="button"
                      onClick={() => toggleExpandCountry(c.country)}
                      className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      aria-label={`Toggle regions for ${c.country_name}`}
                    >
                      {isCountryExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectCountry(c.country)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <CountryFlag country={c.country} size="sm" />
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {c.country_name}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                            c.customers_affected > 0
                              ? 'text-red-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {c.customers_affected.toLocaleString()}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                        <span>
                          {c.customers_served !== null
                            ? `${c.customers_served.toLocaleString()} tracked`
                            : 'Tracked N/A'}
                        </span>
                        <span>
                          {formatPercentOut(c.percent_out)} · {c.regions_count}{' '}
                          {c.regions_count === 1 ? 'region' : 'regions'}
                        </span>
                      </div>

                      <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full ${
                            (c.percent_out ?? 0) >= 1
                              ? 'bg-red-500'
                              : (c.percent_out ?? 0) >= 0.2
                                ? 'bg-amber-400'
                                : 'bg-sky-400/80'
                          }`}
                          style={{
                            width: `${c.customers_affected > 0 ? Math.max(2, barPct) : 0}%`,
                          }}
                        />
                      </div>
                    </button>
                  </div>

                  {isCountryExpanded && childRegions.length > 0 && (
                    <div className="border-t border-slate-800/60 bg-[#0A101E] divide-y divide-slate-800/50">
                      {childRegions.map((reg) => renderRegionRow(reg, true))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* VIEW 1B: BY UTILITY */}
      {subView === 'primary' && dashboardMode === 'utility' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {sortedUtilities.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No utilities match your search.
            </div>
          ) : (
            sortedUtilities.map((u) => {
              const isSelected = selectedUtilityId === u.utility_id;
              return (
                <button
                  key={u.utility_id}
                  type="button"
                  onClick={() => onSelectUtility(isSelected ? null : u)}
                  className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                    isSelected ? 'bg-sky-500/12' : 'hover:bg-slate-900/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <CountryFlag country={u.country} region={u.region} size="xs" />
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {u.utility_name}
                      </span>
                      {u.status !== 'ok' && (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                    </div>
                    <span
                      className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                        u.customers_out > 0 ? 'text-red-400' : 'text-slate-500'
                      }`}
                    >
                      {u.customers_out.toLocaleString()}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                    <span className="truncate">
                      {u.region_name} ·{' '}
                      {u.customers_tracked !== null
                        ? `${u.customers_tracked.toLocaleString()} tracked`
                        : 'Tracked N/A'}
                    </span>
                    <span className="shrink-0">
                      {formatPercentOut(u.percent_out)} · {u.outages_count} out
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* VIEW 2: LIVE OUTAGES */}
      {subView === 'incidents' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {visibleOutages.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No outages match the current filters.
            </div>
          ) : (
            visibleOutages.map((outage) => {
              const isSelected = selectedOutage?.id === outage.id;
              const isPlanned = outage.outage_type === 'planned';
              return (
                <button
                  key={outage.id}
                  type="button"
                  onClick={() => onSelectOutage(outage, true)}
                  className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                    isSelected ? 'bg-sky-500/12' : 'hover:bg-slate-900/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <CountryFlag
                        country={outage.country}
                        region={outage.region}
                        size="xs"
                      />
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {outage.utility_name}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-semibold text-red-400 tabular-nums">
                      {outage.customers_affected !== null
                        ? `${outage.customers_affected_masked ? '<' : ''}${outage.customers_affected.toLocaleString()}`
                        : '—'}
                    </span>
                  </div>

                  <div className="mt-1 truncate text-[11px] text-slate-400">
                    {[
                      outage.municipality,
                      outage.area,
                      COUNTRY_NAMES[outage.country] ?? outage.country,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>

                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span
                      className={
                        isPlanned ? 'text-amber-400/90' : 'text-red-400/90'
                      }
                    >
                      {isPlanned ? 'Planned' : 'Unplanned'}
                    </span>
                    {outage.cause_raw && (
                      <>
                        <span>·</span>
                        <span className="truncate">{outage.cause_raw}</span>
                      </>
                    )}
                  </div>
                </button>
              );
            })
          )}

          {filteredOutages.length > visibleLimit && (
            <div className="p-3 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 150)}
                className="rounded-md border border-slate-800 bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
              >
                Load more ({filteredOutages.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
