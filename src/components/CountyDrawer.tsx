import { Crosshair, X } from 'lucide-react';
import {
  COUNTRY_NAMES,
  formatPercentOut,
  type CountyAreaSummary,
} from '../types/outages.ts';

interface CountyDrawerProps {
  county: CountyAreaSummary;
  onClose: () => void;
  onZoomTo: (county: CountyAreaSummary) => void;
}

export function CountyDrawer({ county, onClose, onZoomTo }: CountyDrawerProps) {
  const countryLabel = COUNTRY_NAMES[county.country] ?? county.country;

  return (
    <aside className="absolute right-3 bottom-3 z-[500] w-[340px] max-w-[calc(100vw-24px)] rounded-lg border border-slate-800 bg-[#0F172A]/95 shadow-2xl backdrop-blur-md">
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span className="font-semibold uppercase tracking-wide text-sky-400">
              {county.area_type === 'county' ? 'County Rollup' : 'Locality Rollup'}
            </span>
            <span className="text-slate-600">·</span>
            <span className="font-mono">{county.region}</span>
          </div>
          <h3 className="mt-1 truncate text-sm font-semibold text-slate-100">
            {county.name}
          </h3>
          <p className="mt-0.5 truncate text-xs text-slate-400">{countryLabel}</p>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          aria-label="Close county summary"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Customers Out / Customers Tracked Hero */}
      <div className="grid grid-cols-2 border-b border-slate-800">
        <div className="border-r border-slate-800 px-4 py-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Customers Out
          </div>
          <div className="mt-0.5 font-mono text-xl font-semibold text-red-400 tabular-nums">
            {county.customers_affected.toLocaleString()}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Customers Tracked
          </div>
          <div className="mt-0.5 font-mono text-xl font-semibold text-slate-100 tabular-nums">
            {county.customers_served !== null
              ? county.customers_served.toLocaleString()
              : '—'}
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-[112px_1fr] gap-y-2 px-4 py-3 text-xs">
        <dt className="text-slate-400">Percent Out</dt>
        <dd className="font-mono text-slate-200 tabular-nums">
          {formatPercentOut(county.percent_out)}
        </dd>

        <dt className="text-slate-400">Active Outages</dt>
        <dd className="font-mono text-slate-200 tabular-nums">
          {county.outages_count.toLocaleString()}
        </dd>

        <dt className="text-slate-400">Utilities</dt>
        <dd className="text-slate-200">
          {county.utilities.length > 0 ? county.utilities.join(', ') : '—'}
        </dd>
      </dl>

      <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2.5">
        <button
          type="button"
          onClick={() => onZoomTo(county)}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800"
        >
          <Crosshair className="h-3.5 w-3.5" />
          Zoom to {county.area_type}
        </button>
        {county.polygon && (
          <span className="font-mono text-[11px] text-amber-400">
            Boundary polygon loaded
          </span>
        )}
      </div>
    </aside>
  );
}
