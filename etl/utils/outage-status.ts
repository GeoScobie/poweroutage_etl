/**
 * Pipeline-wide outage status normalization.
 *
 * One field-driven step applied to every utility's normalized outage records
 * (fresh adapter extraction, ODIN fallback candidates, and carried-forward
 * snapshots) before planned filtering, totals, county/region summaries,
 * change detection, history, feeds and PMTiles.
 *
 * Rules (conservative):
 *  1. Drop records whose crew_status_raw is a terminal status label
 *     (cancelled/canceled, completed, restored, resolved, closed, and verified
 *     non-English equivalents). Narrative sentences are never matched, and
 *     "partially restored" / "restoring" stay active.
 *  2. Planned records with a reliable (explicit-offset ISO) start_time in the
 *     future are excluded from active totals and counted as upcoming.
 *  3. Planned records with a reliable scheduled end in the past are excluded
 *     unless the status/type says in progress, delayed or active. Only explicit
 *     planned-end metadata (planned_end / ausnet_planned_end) counts as a
 *     reliable end; a generic ETR is an estimate and may slip.
 *  4. Records classified planned whose status says emergency repair / unplanned
 *     are reclassified as unplanned.
 * Records lacking the relevant fields are never dropped or reclassified.
 */

import type { NormalizedOutage, OutageType } from '../types.ts';
import { normalizeCause } from './normalize.ts';

export type StatusExclusionReason =
  | 'cancelled'
  | 'completed'
  | 'future_planned'
  | 'ended_planned';

export interface StatusDecision {
  outage: NormalizedOutage | null;
  reason?: StatusExclusionReason;
}

export interface StatusNormalizationStats {
  cancelled: number;
  completed: number;
  future_planned: number;
  ended_planned: number;
  reclassified_unplanned: number;
  upcoming_planned_outages: number;
  upcoming_planned_customers: number;
}

export function emptyStatusStats(): StatusNormalizationStats {
  return {
    cancelled: 0,
    completed: 0,
    future_planned: 0,
    ended_planned: 0,
    reclassified_unplanned: 0,
    upcoming_planned_outages: 0,
    upcoming_planned_customers: 0,
  };
}

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const statusKey = (v: unknown): string =>
  text(v).toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '');

/**
 * Terminal status labels, matched against the WHOLE normalized status only.
 * Non-English entries are limited to languages/values present in adapter code
 * or live data (Spanish E-Redes "Finalizado"/"Cerrado", German SWM "Erledigt",
 * Portuguese Useall "encerrado/concluído/fechado/normalizado").
 */
const CANCELLED_LABELS = new Set([
  'cancelled', 'canceled', 'cancellation',
]);
const COMPLETED_LABELS = new Set([
  'completed', 'complete', 'restored', 'resolved', 'closed',
  'power restored', 'service restored', 'supply restored', 'restoration complete',
  'restoration completed',
  // Spanish / Portuguese
  'finalizado', 'cerrado',
  // Portuguese (br-useall-energyview filters these prefixes at source)
  'concluido', 'concluído', 'encerrado', 'fechado', 'normalizado',
  // German (de-swm-munich drops ERLEDIGT at source)
  'erledigt',
]);

/**
 * "Closed" is not terminal for Orion NZ planned jobs: Orion marks scheduled
 * (often future) planned work with State='CLOSED' (see nz-edb.ts). Those rows
 * are still subject to the future-start / expired-end rules.
 */
function closedIsNonTerminal(outage: NormalizedOutage, label: string): boolean {
  return (
    label === 'closed' &&
    outage.source_platform === 'nz-orion' &&
    outage.outage_type === 'planned'
  );
}

export function terminalStatusReason(
  outage: NormalizedOutage
): 'cancelled' | 'completed' | null {
  const label = statusKey(outage.crew_status_raw);
  if (label) {
    if (CANCELLED_LABELS.has(label) || /^(?:planned[\s-]*)?cancel+ed$/.test(label)) {
      return 'cancelled';
    }
    if (COMPLETED_LABELS.has(label) && !closedIsNonTerminal(outage, label)) {
      return 'completed';
    }
  }
  // AusNet encodes cancellation in its incident type ("Planned-CANCELLED").
  const ausnetType = text(outage.metadata?.ausnet_type);
  if (ausnetType && /cancel/i.test(ausnetType)) return 'cancelled';
  return null;
}

const ONGOING_STATUS =
  /\b(?:in[\s-]?progress|inprogress|delayed|active|en cours|in bearbeitung|ongoing|underway)\b/i;

function stillOngoing(outage: NormalizedOutage): boolean {
  if (ONGOING_STATUS.test(text(outage.crew_status_raw))) return true;
  if (/delayed/i.test(text(outage.metadata?.ausnet_type))) return true;
  return false;
}

const EMERGENCY_STATUS = /^(?:emergency(?:\s+repair)?|emergency\s+repairs)$/i;

function reclassifyType(outage: NormalizedOutage): OutageType {
  if (outage.outage_type !== 'planned') return outage.outage_type;
  const status = statusKey(outage.crew_status_raw);
  if (status && (EMERGENCY_STATUS.test(status) || /\bun[\s-]?planned\b/i.test(status))) {
    return 'unplanned';
  }
  const ausnetType = text(outage.metadata?.ausnet_type);
  if (ausnetType) {
    if (/\bun[\s-]?planned\b/i.test(ausnetType)) return 'unplanned';
    if (/\b(?:planned|scheduled)\b/i.test(ausnetType)) return 'planned';
  }
  if (status === 'pre-arranged' && outage.metadata && 'ausnet_type' in outage.metadata) {
    return 'planned';
  }
  return outage.outage_type;
}

/** Epoch ms for an ISO timestamp that carries an explicit zone (Z or ±hh:mm); otherwise null. */
export function reliableEpoch(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(v)) {
    return null;
  }
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function plannedEndEpoch(outage: NormalizedOutage): number | null {
  const md = outage.metadata;
  if (!md) {
    // Legacy AusNet cache rows (pre PR #72) carry no metadata; PR #72 used etr.
    return outage.utility_id === 'au-ausnet' ? reliableEpoch(outage.etr) : null;
  }
  if ('planned_end' in md) return reliableEpoch(md.planned_end);
  if ('ausnet_planned_end' in md) return reliableEpoch(md.ausnet_planned_end);
  return null;
}

/** Decide inclusion/classification for one normalized record. Idempotent. */
export function evaluateOutageStatus(
  outage: NormalizedOutage,
  now: number = Date.now()
): StatusDecision {
  const terminal = terminalStatusReason(outage);
  if (terminal) return { outage: null, reason: terminal };

  const type = reclassifyType(outage);
  const current: NormalizedOutage =
    type === outage.outage_type
      ? outage
      : {
          ...outage,
          outage_type: type,
          cause_category: normalizeCause(outage.cause_raw, type),
        };

  if (type === 'planned') {
    const start = reliableEpoch(current.start_time);
    if (start !== null && start > now) return { outage: null, reason: 'future_planned' };
    const end = plannedEndEpoch(current);
    if (end !== null && end <= now && !stillOngoing(current)) {
      return { outage: null, reason: 'ended_planned' };
    }
  }
  return { outage: current };
}

export interface NormalizedOutageList {
  outages: NormalizedOutage[];
  stats: StatusNormalizationStats;
}

export function normalizeOutageStatuses(
  rows: NormalizedOutage[],
  now: number = Date.now()
): NormalizedOutageList {
  const outages: NormalizedOutage[] = [];
  const stats = emptyStatusStats();
  for (const row of rows) {
    const decision = evaluateOutageStatus(row, now);
    if (!decision.outage) {
      const reason = decision.reason ?? 'completed';
      stats[reason] += 1;
      if (reason === 'future_planned') {
        stats.upcoming_planned_outages += 1;
        stats.upcoming_planned_customers += row.customers_affected ?? 0;
      }
      continue;
    }
    if (decision.outage.outage_type !== row.outage_type) stats.reclassified_unplanned += 1;
    outages.push(decision.outage);
  }
  return { outages, stats };
}

export function statusStatsChanged(stats: StatusNormalizationStats): boolean {
  return (
    stats.cancelled + stats.completed + stats.future_planned + stats.ended_planned +
      stats.reclassified_unplanned >
    0
  );
}
