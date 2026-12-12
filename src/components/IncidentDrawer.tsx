import { Check, Code2, Copy, Crosshair, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { COUNTRY_NAMES, type NormalizedOutage } from '../types/outages.ts';

interface IncidentDrawerProps {
  outage: NormalizedOutage;
  onClose: () => void;
  onZoomTo: (outage: NormalizedOutage) => void;
}

function formatUtcTimestamp(iso: string | null): string {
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

export function IncidentDrawer({
  outage,
  onClose,
  onZoomTo,
}: IncidentDrawerProps) {
  const [showGeoJson, setShowGeoJson] = useState(false);
  const [copied, setCopied] = useState(false);

  const featureJson = useMemo(() => {
    const geometry = outage.polygon
      ? outage.polygon
      : outage.location
        ? {
            type: 'Point',
            coordinates: [outage.location.lng, outage.location.lat],
          }
        : null;
    const { polygon: _poly, ...properties } = outage;
    return JSON.stringify(
      {
        type: 'Feature',
        id: outage.id,
        geometry,
        properties,
      },
      null,
      2
    );
  }, [outage]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(featureJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const isPlanned = outage.outage_type === 'planned';
  const countryLabel = COUNTRY_NAMES[outage.country] ?? outage.country;
  const geomType = outage.polygon ? 'Polygon' : outage.location ? 'Point' : 'None';

  return (
    <aside className="absolute right-3 bottom-3 z-[500] w-[360px] max-w-[calc(100vw-24px)] rounded-lg border border-slate-800 bg-[#0F172A]/95 shadow-2xl backdrop-blur-md">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span
              className={`font-semibold uppercase tracking-wide ${
                isPlanned ? 'text-amber-400' : 'text-red-400'
              }`}
            >
              {isPlanned ? 'Planned' : 'Unplanned'}
            </span>
            <span className="text-slate-600">·</span>
            <span>{outage.region}</span>
            <span className="text-slate-600">·</span>
            <span>{geomType}</span>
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
          aria-label="Close incident inspector"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Key Metrics Row */}
      <div className="grid grid-cols-2 border-b border-slate-800">
        <div className="border-r border-slate-800 px-4 py-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Customers Out
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold text-slate-100 tabular-nums">
            {outage.customers_affected !== null
              ? `${outage.customers_affected_masked ? '< ' : ''}${outage.customers_affected.toLocaleString()}`
              : 'Not disclosed'}
          </div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Est. Restoration
          </div>
          <div className="mt-0.5 font-mono text-xs font-medium text-slate-200 tabular-nums">
            {formatUtcTimestamp(outage.etr)}
          </div>
        </div>
      </div>

      {/* Metadata Details */}
      <dl className="grid grid-cols-[104px_1fr] gap-y-2 px-4 py-3 text-xs">
        <dt className="text-slate-400">Cause</dt>
        <dd className="text-slate-200">
          {formatCause(outage.cause_category, outage.cause_raw)}
        </dd>

        <dt className="text-slate-400">Crew Status</dt>
        <dd className="text-slate-200">
          {outage.crew_status_raw ?? outage.crew_status.replace(/_/g, ' ')}
        </dd>

        <dt className="text-slate-400">Started</dt>
        <dd className="font-mono text-slate-200 tabular-nums">
          {formatUtcTimestamp(outage.start_time)}
        </dd>

        <dt className="text-slate-400">Coordinates</dt>
        <dd className="font-mono text-slate-300 tabular-nums">
          {outage.location
            ? `${outage.location.lat.toFixed(4)}, ${outage.location.lng.toFixed(4)}`
            : 'Unavailable'}
        </dd>

        <dt className="text-slate-400">Incident ID</dt>
        <dd className="truncate font-mono text-slate-300" title={outage.id}>
          {outage.source_outage_id}
        </dd>

        <dt className="text-slate-400">Source Feed</dt>
        <dd className="font-mono text-slate-400">{outage.source_platform}</dd>
      </dl>

      {/* GeoJSON Snippet Drawer */}
      {showGeoJson && (
        <div className="border-t border-slate-800 bg-[#090E1A] px-4 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-[11px] text-slate-400">
              RFC 7946 Feature
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-white"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy JSON
                </>
              )}
            </button>
          </div>
          <pre className="max-h-40 overflow-auto font-mono text-[11px] leading-relaxed text-slate-300">
            {featureJson}
          </pre>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5">
        <button
          type="button"
          onClick={() => onZoomTo(outage)}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800"
        >
          <Crosshair className="h-3.5 w-3.5" />
          Zoom to feature
        </button>

        <button
          type="button"
          onClick={() => setShowGeoJson((v) => !v)}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800/60 hover:text-slate-100"
        >
          <Code2 className="h-3.5 w-3.5" />
          {showGeoJson ? 'Hide GeoJSON' : 'Inspect GeoJSON'}
        </button>
      </div>
    </aside>
  );
}
