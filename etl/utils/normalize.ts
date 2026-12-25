/**
 * Normalization helpers for timestamps, cause taxonomies, crew statuses,
 * and deterministic outage IDs.
 */

import { createHash } from 'node:crypto';
import type {
  CrewStatusCategory,
  NormalizedCauseCategory,
  OutageType,
} from '../types.ts';

export function stableHash(input: string, length = 12): string {
  return createHash('sha256').update(input).digest('hex').slice(0, length);
}

/**
 * Parses epoch milliseconds, epoch seconds, or ISO/date strings into ISO-8601 UTC.
 * Returns null for empty, sentinel, or unparseable timestamps.
 */
export function toIsoUtc(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Detect seconds vs milliseconds
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^(pending|tbd|unknown|none|n\/a|assessing|etr-)/i.test(trimmed)) {
      return null;
    }
    // Handle European DD/MM/YYYY HH:mm (e.g. Romania Rețele Electrice)
    const euMatch = trimmed.match(
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
    );
    if (euMatch) {
      const [, dd, mm, yyyy, hh = '0', mi = '0', ss = '0'] = euMatch;
      const d = new Date(
        Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss))
      );
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  return null;
}

/**
 * Parses a local timestamp string from a known IANA timezone (e.g. "2026-12-11 08:34:15" in America/Toronto)
 * into an ISO-8601 UTC string using Intl.DateTimeFormat (no external dependencies).
 */
export function localDateTimeToIsoUtc(
  localStr: string | null | undefined,
  timeZone: string
): string | null {
  if (!localStr || !localStr.trim()) return null;
  const m = localStr
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3})\d*)?$/);
  if (!m) return toIsoUtc(localStr);

  const [, y, mo, d, h, mi, s = '00', msRaw = '0'] = m;
  const ms = Number(msRaw.padEnd(3, '0'));
  const approxUtc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    ms
  );

  // Determine timezone offset at approxUtc via Intl
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(approxUtc)).map((p) => [p.type, p.value])
  );
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour === '24' ? '00' : parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  const offsetMs = asIfUtc - approxUtc;
  return new Date(approxUtc - offsetMs).toISOString();
}

/**
 * Normalizes arbitrary utility cause descriptions (English & French) into a standard global taxonomy.
 */
export function normalizeCause(
  raw: string | null | undefined,
  outageType: OutageType = 'unknown'
): NormalizedCauseCategory {
  if (outageType === 'planned') return 'planned_maintenance';
  if (!raw || !raw.trim()) return 'unknown';

  const s = raw.toLowerCase();

  if (
    /planned|scheduled|maintenance|upgrade|improvement|planifi|travaux|entretien/.test(
      s
    )
  ) {
    return 'planned_maintenance';
  }
  if (
    /investigat|assess|unknown|being determined|determining|undetermined|à déterminer|en cours d'évaluation/.test(
      s
    )
  ) {
    return 'under_investigation';
  }
  if (
    /wind|storm|lightning|snow|ice|weather|flood|rain|freezing|météo|vent|verglas|neige|foudre|orage/.test(
      s
    )
  ) {
    return 'weather';
  }
  if (/tree|branch|vegetation|limb|arbre|branche|végétation/.test(s)) {
    return 'vegetation';
  }
  if (
    /animal|bird|squirrel|wildlife|beaver|raptor|animal|oiseau|écureuil|faune/.test(
      s
    )
  ) {
    return 'wildlife';
  }
  if (
    /vehicle|car|motor|accident|pole hit|collision|véhicule|accident/.test(s)
  ) {
    return 'vehicle';
  }
  if (
    /equipment|transformer|cable|wire|line|pole|substation|fuse|breaker|switch|underground|appareil|équipement|matériel|bris/.test(
      s
    )
  ) {
    return 'equipment';
  }
  if (/transmission|supply|generation|overload|loss of supply|réseau/.test(s)) {
    return 'grid_supply';
  }
  if (/fire|emergency|police|safety|public|sécurité|incendie/.test(s)) {
    return 'public_safety';
  }

  return 'other';
}

/**
 * Normalizes utility crew dispatch descriptions into a uniform status enum.
 */
export function normalizeCrewStatus(
  raw: string | null | undefined
): CrewStatusCategory {
  if (!raw || !raw.trim()) return 'unknown';
  const s = raw.toLowerCase();

  if (
    /no crew|unassigned|not yet|will be dispatched|reported|new|aucune équipe|non assigné/.test(
      s
    )
  ) {
    return 'unassigned';
  }
  if (/restor|repair|energiz|rétablissement/.test(s)) {
    return 'restoring';
  }
  if (
    /on site|on-site|arrived|working|in progress|assessing|site assessed|sur place|au travail/.test(
      s
    )
  ) {
    return 'on_site';
  }
  if (/en route|en-route|on the way|traveling|en chemin|en route/.test(s)) {
    return 'en_route';
  }
  if (/assigned|dispatched|despatched|assigné|dépêché/.test(s)) {
    return 'assigned';
  }

  return 'unknown';
}

export function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Extracts English (or fallback) localized text from Kubra/iFactor multilingual objects.
 */
export function extractLocalizedText(value: unknown): string | null {
  if (typeof value === 'string') return cleanText(value);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const preferred =
      obj['EN-US'] ??
      obj['en-US'] ??
      obj['EN-CA'] ??
      obj['en-CA'] ??
      obj['en'] ??
      obj['fr-CA'] ??
      obj['FR-CA'] ??
      obj['orig'];
    if (typeof preferred === 'string') return cleanText(preferred);
  }
  return null;
}
