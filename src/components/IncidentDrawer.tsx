import { Crosshair, X } from 'lucide-react';
import { COUNTRY_NAMES, type NormalizedOutage } from '../types/outages.ts';
import { CountryFlag } from '../utils/flags.tsx';

interface IncidentDrawerProps {
  outage: NormalizedOutage;
  onClose: () => void;
  onZoomTo: (outage: NormalizedOutage) => void;
}

function formatLocalTimestamp(iso: string | null): string {
  if (!iso) return 'Not reported';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCause(category: string, raw: string | null): string {
  if (raw) return raw;
  return category
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function formatCrewStatus(raw: string | null, category: string): string {
  if (raw) return raw;
  if (category === 'unknown') return 'Not reported';
  return category
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function IncidentDrawer({
  outage,
  onClose,
  onZoomTo,
}: IncidentDrawerProps) {
  const isPlanned = outage.outage_type === 'planned';
  const countryLabel = COUNTRY_NAMES[outage.country] ?? outage.country;

  return (
    <aside className="absolute right-3 bottom-3 z-[500] w-[350px] max-w-[calc(100vw-24px)] rounded-lg border border-slate-800 bg-[#0F172A]/95 shadow-2xl backdrop-blur-md">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <CountryFlag country={outage.country} region={outage.region} size="xs" />
            <span
              className={`font-semibold ${
                isPlanned ? 'text-amber-400' : 'text-red-400'
              }`}
            >
              {isPlanned ? 'Planned Maintenance' : 'Unplanned Outage'}
            </span>
          </div>
          <h3 className="mt-1 truncate text-sm font-semibold text-slate-100">
            {outage.utility_name}
          </h3>
          <p className="mt-0.5 truncate text-xs text-slate-400">
            {[outage.municipality, outage.area, countryLabel]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          aria-label="Close outage details"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Key Metrics Row */}
      <div className="grid grid-cols-2 border-b border-slate-800">
        <div className="border-r border-slate-800 px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-400">
            Customers Out
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold text-red-400 tabular-nums">
            {outage.customers_affected !== null
              ? `${outage.customers_affected_masked ? '< ' : ''}${outage.customers_affected.toLocaleString()}`
              : 'Not disclosed'}
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] font-medium text-slate-400">
            Est. Restoration
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium text-slate-200 tabular-nums">
            {formatLocalTimestamp(outage.etr)}
          </div>
        </div>
      </div>

      {/* Details */}
      <dl className="grid grid-cols-[100px_1fr] gap-y-2 px-4 py-3 text-xs">
        <dt className="text-slate-400">Cause</dt>
        <dd className="text-slate-200">
          {formatCause(outage.cause_category, outage.cause_raw)}
        </dd>

        <dt className="text-slate-400">Crew Status</dt>
        <dd className="text-slate-200">
          {formatCrewStatus(outage.crew_status_raw, outage.crew_status)}
        </dd>

        <dt className="text-slate-400">Reported</dt>
        <dd className="font-mono text-slate-200 tabular-nums">
          {formatLocalTimestamp(outage.start_time)}
        </dd>

        <dt className="text-slate-400">Updated</dt>
        <dd className="font-mono text-slate-300 tabular-nums">
          {formatLocalTimestamp(outage.source_updated_at)}
        </dd>
      </dl>

      {/* Footer Action */}
      <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5">
        <button
          type="button"
          onClick={() => onZoomTo(outage)}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800"
        >
          <Crosshair className="h-3.5 w-3.5" />
          Zoom to outage
        </button>

        <span className="font-mono text-[11px] text-slate-500">
          {outage.region}
        </span>
      </div>
    </aside>
  );
}
