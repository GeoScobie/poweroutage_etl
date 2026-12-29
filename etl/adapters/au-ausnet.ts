import type { NormalizedOutage, UtilitySnapshot } from '../types.ts';
import { normalizeCause, toIsoUtc } from '../utils/normalize.ts';

const melbourne = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Australia/Melbourne',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function wallClock(ms: number): number {
  const p = Object.fromEntries(
    melbourne.formatToParts(new Date(ms)).map((part) => [part.type, part.value])
  );
  return Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second)
  );
}

function validIso(ms: number): string | null {
  return Number.isFinite(ms) && ms >= Date.UTC(2000, 0, 1)
    ? new Date(ms).toISOString()
    : null;
}

/** Parse AusNet timestamps; values without an explicit offset are Melbourne local time. */
export function parseAusNetTime(value: unknown): string | null {
  if (typeof value === 'number') return validIso(Date.parse(toIsoUtc(value) ?? ''));
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  const m = text.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(AM|PM)?\s*(Australia\/Melbourne|Z|[+-]\d{2}:?\d{2})?$/i
  );
  if (!m) return null;

  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  let hour = Number(m[4]);
  const minute = Number(m[5]), second = Number(m[6] ?? 0);
  const millis = Number((m[7] ?? '').slice(0, 3).padEnd(3, '0') || 0);
  const meridiem = m[8]?.toUpperCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'PM' ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59 || year < 2000) return null;
  const local = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const check = new Date(local);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) return null;

  const zone = m[9];
  if (zone && zone.toLowerCase() !== 'australia/melbourne') {
    if (zone.toUpperCase() === 'Z') return validIso(local);
    const digits = zone.slice(1).replace(':', '');
    const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
    return validIso(local - (zone[0] === '-' ? -1 : 1) * minutes * 60000);
  }

  // Test offsets on both sides of a DST transition. For an ambiguous autumn
  // time choose the first occurrence; spring-gap times move forward.
  const dayMs = 86400000;
  const offsets = [...new Set(
    [local - dayMs, local, local + dayMs].map((t) => {
      const whole = Math.floor(t / 1000) * 1000;
      return wallClock(whole) - whole;
    })
  )];
  const candidates = offsets.map((offset) => local - offset).sort((a, b) => a - b);
  for (const candidate of candidates) {
    if (wallClock(candidate) === local - millis) return validIso(candidate);
  }
  const before = offsets[0];
  return validIso(local - before);
}

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const statusKey = (v: unknown): string => text(v).toLowerCase().replace(/\s+/g, ' ');

export type AusNetExclusionReason = 'cancelled' | 'completed' | 'future_planned' | 'ended_planned';

export interface AusNetDecision {
  outage: NormalizedOutage | null;
  reason?: AusNetExclusionReason;
}

function normalizedTime(value: string | null): string | null {
  if (!value) return null;
  return parseAusNetTime(value);
}

/** Idempotent normalization shared by live extraction and snapshot replay. */
export function evaluateAusNetOutage(outage: NormalizedOutage, now: number = Date.now()): AusNetDecision {
  const status = statusKey(outage.crew_status_raw);
  const rawType = text(outage.metadata?.ausnet_type);
  const drop = (reason: AusNetExclusionReason): AusNetDecision => ({ outage: null, reason });

  if (status === 'cancelled' || status === 'canceled' || /cancel/i.test(rawType)) {
    return drop('cancelled');
  }
  if (status === 'completed') return drop('completed');

  let type = outage.outage_type;
  if (status === 'emergency repair' || /\bun[\s-]?planned\b/i.test(rawType)) {
    type = 'unplanned';
  } else if (/\b(planned|scheduled)\b/i.test(rawType) || status === 'pre-arranged') {
    type = 'planned';
  }

  const start = normalizedTime(outage.start_time);
  const plannedEnd =
    outage.metadata && 'ausnet_planned_end' in outage.metadata
      ? normalizedTime(
          typeof outage.metadata.ausnet_planned_end === 'string'
            ? outage.metadata.ausnet_planned_end
            : null
        )
      : normalizedTime(outage.etr);

  if (type === 'planned') {
    if (start && Date.parse(start) > now) return drop('future_planned');
    const stillOngoing = status === 'in progress' || /delayed/i.test(rawType);
    if (plannedEnd && Date.parse(plannedEnd) <= now && !stillOngoing) {
      return drop('ended_planned');
    }
  }

  return {
    outage: {
      ...outage,
      outage_type: type,
      cause_category:
        type !== outage.outage_type ? normalizeCause(outage.cause_raw, type) : outage.cause_category,
      start_time: start,
    },
  };
}

export function evaluateAusNetFeature(
  outage: NormalizedOutage,
  props: Record<string, unknown>,
  now: number = Date.now()
): AusNetDecision {
  const rawType = text(props.type);
  const status = statusKey(props.incidentStatus);
  const emergency =
    status === 'emergency repair' || /\bun[\s-]?planned\b/i.test(rawType);
  const planned =
    !emergency &&
    (/\b(planned|scheduled)\b/i.test(rawType) ||
      status === 'pre-arranged' ||
      (!rawType && outage.outage_type === 'planned'));

  const plannedStart = parseAusNetTime(props.plannedStartTime);
  const unplannedStart = parseAusNetTime(props.unplannedStartTime);
  const plannedEnd = parseAusNetTime(props.plannedEndTime);
  const start =
    (planned || /cancel/i.test(rawType)
      ? plannedStart ?? unplannedStart
      : unplannedStart ?? plannedStart) ?? parseAusNetTime(props.incidentCreated);

  const prepared: NormalizedOutage = {
    ...outage,
    crew_status_raw: text(props.incidentStatus) || null,
    start_time: start,
    etr: parseAusNetTime(props.latestEstimatedTimeToRestoratio) ?? (planned ? plannedEnd : null),
    source_updated_at:
      parseAusNetTime(props.statusLastUpdated) ??
      parseAusNetTime(props.incidentLastUpdated),
    metadata: {
      ...outage.metadata,
      ausnet_type: rawType || null,
      ausnet_planned_end: plannedEnd,
    },
  };
  const decision = evaluateAusNetOutage(prepared, now);
  return decision;
}

export function normalizeAusNetFeature(
  outage: NormalizedOutage,
  props: Record<string, unknown>,
  now: number = Date.now()
): NormalizedOutage | null {
  return evaluateAusNetFeature(outage, props, now).outage;
}

export function normalizeAusNetSnapshot<T extends UtilitySnapshot>(
  snapshot: T,
  now: number = Date.now(),
  includePlanned = true
): T {
  const outages: NormalizedOutage[] = [];
  for (const row of snapshot.outages) {
    const decision = evaluateAusNetOutage(row, now);
    if (decision.outage && (includePlanned || decision.outage.outage_type !== 'planned')) {
      outages.push(decision.outage);
    }
  }
  const customers = outages.reduce((sum, o) => sum + (o.customers_affected ?? 0), 0);
  return {
    ...snapshot,
    outages,
    records_extracted: outages.length,
    customers_affected_extracted: customers,
    customers_affected_reported: customers,
    outages_reported: outages.length,
  };
}
