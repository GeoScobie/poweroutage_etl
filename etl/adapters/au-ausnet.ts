import type { NormalizedOutage } from '../types.ts';
import { toIsoUtc } from '../utils/normalize.ts';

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

/**
 * AusNet-specific field preparation only. Fills normalized Melbourne-parsed
 * start_time / etr / source_updated_at and keeps the raw incident type and
 * planned end in metadata (ausnet_type, ausnet_planned_end). Inclusion and
 * planned/unplanned classification are decided pipeline-wide by
 * etl/utils/outage-status.ts.
 */
export function prepareAusNetFeature(
  outage: NormalizedOutage,
  props: Record<string, unknown>
): NormalizedOutage {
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

  return {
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
}

/** ArcGIS transformOutage hook: prepares fields and never excludes rows. */
export function normalizeAusNetFeature(
  outage: NormalizedOutage,
  props: Record<string, unknown>,
  _now: number = Date.now()
): NormalizedOutage | null {
  return prepareAusNetFeature(outage, props);
}
