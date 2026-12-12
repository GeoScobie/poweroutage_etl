import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Layers,
  Search,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  COUNTRY_NAMES,
  formatPercentOut,
  type ConsolidatedFeed,
  type CountyAreaSummary,
  type GeometryFilter,
  type NormalizedOutage,
  type OutageTypeFilter,
  type RegionSummary,
  type UtilityBreakdownRow,
} from '../types/outages.ts';

export type SidebarTab = 'regions' | 'utilities' | 'incidents';
type UtilitySortKey =
  | 'customers_out'
  | 'customers_tracked'
  | 'percent_out'
  | 'outages_count'
  | 'utility_name';
type IncidentSortKey = 'customers_out' | 'utility_name' | 'newest';
type SortDirection = 'asc' | 'desc';

interface ScopeSummary {
  label: string;
  sublabel: string;
  customersOut: number;
  customersTracked: number | null;
  percentOut: number | null;
  outagesCount: number;
  utilitiesCount: number;
  isFiltered: boolean;
}

interface SidebarProps {
  feed: ConsolidatedFeed | null;
  scopeSummary: ScopeSummary;
  onResetScope: () => void;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  filteredRegions: RegionSummary[];
  filteredCounties: CountyAreaSummary[];
  filteredUtilities: UtilityBreakdownRow[];
  filteredOutages: NormalizedOutage[];
  selectedRegion: string | null;
  selectedCounty: CountyAreaSummary | null;
  selectedUtilityId: string | null;
  selectedOutage: NormalizedOutage | null;
  onSelectRegion: (regionCode: string | null) => void;
  onSelectCounty: (county: CountyAreaSummary) => void;
  onSelectUtility: (utility: UtilityBreakdownRow | null) => void;
  onSelectOutage: (outage: NormalizedOutage, zoom: boolean) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  typeFilter: OutageTypeFilter;
  onTypeFilterChange: (t: OutageTypeFilter) => void;
  geometryFilter: GeometryFilter;
  onGeometryFilterChange: (g: GeometryFilter) => void;
  activeCountry: string | null;
  onSelectCountry: (country: string | null) => void;
}

export function Sidebar({
  feed,
  scopeSummary,
  onResetScope,
  activeTab,
  onTabChange,
  filteredRegions,
  filteredCounties,
  filteredUtilities,
  filteredOutages,
  selectedRegion,
  selectedCounty,
  selectedUtilityId,
  selectedOutage,
  onSelectRegion,
  onSelectCounty,
  onSelectUtility,
  onSelectOutage,
  searchQuery,
  onSearchChange,
  typeFilter,
  onTypeFilterChange,
  geometryFilter,
  onGeometryFilterChange,
  activeCountry,
  onSelectCountry,
}: SidebarProps) {
  const [expandedRegions, setExpandedRegions] = useState<Set<string>>(
    () => new Set(['US-CA', 'US-TX'])
  );
  const [showZeroOutCounties, setShowZeroOutCounties] = useState(false);
  const [utilitySort, setUtilitySort] = useState<UtilitySortKey>('customers_out');
  const [utilitySortDir, setUtilitySortDir] = useState<SortDirection>('desc');
  const [incidentSort, setIncidentSort] = useState<IncidentSortKey>('customers_out');
  const [incidentSortDir, setIncidentSortDir] = useState<SortDirection>('desc');
  const [visibleLimit, setVisibleLimit] = useState(120);

  const countryBreakdown = useMemo(() => {
    if (!feed) return [];
    const counts = new Map<string, { outages: number; customers: number }>();
    for (const r of feed.by_region) {
      const entry = counts.get(r.country) ?? { outages: 0, customers: 0 };
      entry.outages += r.outages_count;
      entry.customers += r.customers_affected;
      counts.set(r.country, entry);
    }
    return Array.from(counts.entries())
      .map(([code, data]) => ({ code, ...data }))
      .sort((a, b) => b.customers - a.customers);
  }, [feed]);

  const countiesByRegion = useMemo(() => {
    const map = new Map<string, CountyAreaSummary[]>();
    for (const c of filteredCounties) {
      const list = map.get(c.region) ?? [];
      list.push(c);
      map.set(c.region, list);
    }
    return map;
  }, [filteredCounties]);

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

  const toggleExpandRegion = (regionCode: string) => {
    setExpandedRegions((prev) => {
      const next = new Set(prev);
      if (next.has(regionCode)) next.delete(regionCode);
      else next.add(regionCode);
      return next;
    });
  };

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-r border-slate-800 bg-[#0B1120]">
      {/* Authoritative Scope KPI Hero (Customers Out / Customers Tracked) */}
      <div className="border-b border-slate-800 bg-[#0F172A]/80 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-100">
              {scopeSummary.label}
            </div>
            <div className="truncate text-[11px] text-slate-400">
              {scopeSummary.sublabel}
            </div>
          </div>
          {scopeSummary.isFiltered && (
            <button
              type="button"
              onClick={onResetScope}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-white"
            >
              <X className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-800/90 pt-3">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Customers Out
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-red-400 tabular-nums">
              {scopeSummary.customersOut.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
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

      {/* 3-Tab Drilldown Switcher */}
      <div className="grid grid-cols-3 border-b border-slate-800 text-xs font-medium">
        <button
          type="button"
          onClick={() => onTabChange('regions')}
          className={`whitespace-nowrap border-b-2 py-2.5 transition-colors ${
            activeTab === 'regions'
              ? 'border-sky-400 bg-slate-900/60 text-slate-100'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          States ({filteredRegions.length})
        </button>
        <button
          type="button"
          onClick={() => onTabChange('utilities')}
          className={`whitespace-nowrap border-b-2 py-2.5 transition-colors ${
            activeTab === 'utilities'
              ? 'border-sky-400 bg-slate-900/60 text-slate-100'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          By Utility ({filteredUtilities.length})
        </button>
        <button
          type="button"
          onClick={() => onTabChange('incidents')}
          className={`whitespace-nowrap border-b-2 py-2.5 transition-colors ${
            activeTab === 'incidents'
              ? 'border-sky-400 bg-slate-900/60 text-slate-100'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Incidents ({filteredOutages.length})
        </button>
      </div>

      {/* Shared Search + Country Filter Bar */}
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
              activeTab === 'regions'
                ? 'Search state, province, or county...'
                : activeTab === 'utilities'
                  ? 'Search utility or state...'
                  : 'Search utility, city, cause, ID...'
            }
            className="w-full rounded-md border border-slate-800 bg-[#0F172A] py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>

        {/* Country Filter Row */}
        {countryBreakdown.length > 0 && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => onSelectCountry(null)}
              className={`rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
                activeCountry === null
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              ALL
            </button>
            {countryBreakdown.map((c) => (
              <button
                key={c.code}
                type="button"
                onClick={() =>
                  onSelectCountry(activeCountry === c.code ? null : c.code)
                }
                title={`${COUNTRY_NAMES[c.code] ?? c.code}: ${c.customers.toLocaleString()} out`}
                className={`rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                  activeCountry === c.code
                    ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                    : 'border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {c.code} {c.customers >= 1000 ? `${(c.customers / 1000).toFixed(1)}k` : c.customers}
              </button>
            ))}
          </div>
        )}

        {/* Tab-specific secondary toolbar */}
        {activeTab === 'regions' && (
          <div className="flex items-center justify-between pt-0.5 text-[11px] text-slate-400">
            <span>Click a state to apply on map</span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={showZeroOutCounties}
                onChange={(e) => setShowZeroOutCounties(e.target.checked)}
                className="h-3 w-3 rounded border-slate-700 bg-slate-900 accent-sky-500"
              />
              <span>Show 0-out counties</span>
            </label>
          </div>
        )}

        {activeTab === 'utilities' && (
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

        {activeTab === 'incidents' && (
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

              <button
                type="button"
                onClick={() =>
                  onGeometryFilterChange(
                    geometryFilter === 'all' ? 'polygon' : 'all'
                  )
                }
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  geometryFilter === 'polygon'
                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-300'
                    : 'border-slate-800 bg-[#0F172A] text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="h-3 w-3" />
                Polygons
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="shrink-0 text-slate-400">Sort</span>
              <div className="inline-flex rounded border border-slate-800 bg-[#0F172A] p-0.5">
                {(
                  [
                    ['customers_out', 'Customers Out'],
                    ['utility_name', 'Company'],
                    ['newest', 'Start Time'],
                  ] as const
                ).map(([key, label]) => {
                  const isActive = incidentSort === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleIncidentSortClick(key)}
                      className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-colors ${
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

      {/* TAB 1: STATES & COUNTIES */}
      {activeTab === 'regions' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {filteredRegions.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No states or counties match the current filter.
            </div>
          ) : (
            filteredRegions.map((reg) => {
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
                searchQuery.trim().length > 0;
              const barPct = Math.min(100, (reg.percent_out ?? 0) * 20);

              return (
                <div key={reg.region}>
                  <div
                    className={`flex items-start gap-1.5 px-3 py-2.5 transition-colors ${
                      isSelected ? 'bg-sky-500/10' : 'hover:bg-slate-900/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpandRegion(reg.region)}
                      className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      aria-label={`Toggle counties for ${reg.region_name}`}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectRegion(isSelected ? null : reg.region);
                        setExpandedRegions((prev) => new Set(prev).add(reg.region));
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="min-w-0 truncate">
                          <span className="text-xs font-semibold text-slate-100">
                            {reg.region_name}
                          </span>
                          <span className="ml-1.5 font-mono text-[10px] text-slate-500">
                            {reg.region}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-semibold text-red-400 tabular-nums">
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

                      {/* Subtle 2px severity indicator bar */}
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
                            className={`flex w-full items-center justify-between gap-2 py-2 pr-3.5 pl-9 text-left transition-colors ${
                              isCountySelected
                                ? 'bg-sky-500/15'
                                : 'hover:bg-slate-900/70'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs text-slate-200">
                                {county.name}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                                {county.customers_served !== null ? (
                                  <span>
                                    {county.customers_served.toLocaleString()} tracked
                                  </span>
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
                        <div className="py-1.5 pr-3.5 pl-9 font-mono text-[10px] text-slate-500">
                          +{visibleCounties.length - 60} more localities (use search to filter)
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: OUTAGES BY UTILITY */}
      {activeTab === 'utilities' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {sortedUtilities.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              No utilities match the current filter.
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
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {u.status === 'ok' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                      )}
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {u.utility_name}
                      </span>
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

                  {u.error && (
                    <p className="mt-1 text-[11px] text-red-400">{u.error}</p>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: INDIVIDUAL INCIDENTS */}
      {activeTab === 'incidents' && (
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
                    isSelected ? 'bg-sky-500/10' : 'hover:bg-slate-900/80'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {outage.utility_name}
                    </span>
                    <span className="shrink-0 font-mono text-xs font-semibold text-slate-200 tabular-nums">
                      {outage.customers_affected !== null
                        ? `${outage.customers_affected_masked ? '<' : ''}${outage.customers_affected.toLocaleString()}`
                        : '—'}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="truncate">
                      {[outage.municipality, outage.area]
                        .filter(Boolean)
                        .join(' · ') || outage.region}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-500">
                      {outage.polygon ? 'POLY' : 'PT'}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span
                      className={
                        isPlanned ? 'text-amber-400/90' : 'text-red-400/90'
                      }
                    >
                      {isPlanned ? 'Planned' : 'Unplanned'}
                    </span>
                    <span>·</span>
                    <span className="font-mono">{outage.region}</span>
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
