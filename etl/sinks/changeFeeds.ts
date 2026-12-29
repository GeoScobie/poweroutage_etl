/**
 * Change feeds (companion to history.ts).
 *
 * Runs right after outages-changes.json is updated and writes, every cycle:
 *   changes-24h.json          changes from the last 24 h, newest first (same schema as outages-changes.json)
 *   changes-1h-rollup.json    same shape as changes-24h-rollup.json, window_hours = 1
 *   changes-24h-rollup.json   { generated_at, by_region, by_county } with newly_out / restored / net
 *   changes-7d-rollup.json    per UTC day and region { date, region, newly_out, restored, net }, newest day first,
 *                             plus county totals over the 7 days
 *   feed.xml                  RSS 2.0 of the latest 100 changes
 *   changes-archive/YYYY-MM-DD.json   one file per UTC day, kept 14 days
 *
 * Source of truth: a persisted log at <outDir>/.state/change-log.json. outages-changes.json is a
 * 250-entry ring buffer that can be too small to cover 24 h or 7 days, so new events are appended
 * to this log every cycle and entries older than 14 days are pruned. On first use the log is
 * seeded from the existing outages-changes.json.
 *
 * Math (from the event's `delta`, customers out):
 *   newly_out = delta when delta > 0, else 0
 *   restored  = -delta when delta < 0, else 0
 *   net       = newly_out - restored (= delta)
 * Only region-level events feed by_region and only county-level events feed by_county, so
 * region totals are not double counted by their counties. County ids are only unique within a
 * region, so counties are keyed by region + id.
 *
 * Best-effort: errors are logged and never thrown.
 */

import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { GRIDFEED_HOME_PATH, GRIDFEED_SITE_URL, gridFeedEventUrl } from './gridFeedLinks.ts';
import type { ConsolidatedFeed } from '../types.ts';
import { ChangeUtilityTracker } from './changeUtilities.ts';

export interface ChangeEventLike {
  ts: string;
  type: string;
  level: 'county' | 'region' | string;
  id: string;
  name: string;
  region?: string;
  country?: string;
  delta: number;
  message: string;
  /** utility_id values associated with this area when the event occurred. */
  utility_ids?: string[];
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RETAIN_DAYS = 14;
const RSS_ITEMS = 100;

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, filePath);
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function isEvent(e: unknown): e is ChangeEventLike {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  return typeof o.ts === 'string' && Number.isFinite(Date.parse(o.ts)) && typeof o.delta === 'number';
}

/** Newest first; ties keep a stable order. */
function newestFirst(a: ChangeEventLike, b: ChangeEventLike): number {
  return Date.parse(b.ts) - Date.parse(a.ts);
}

function eventKey(e: ChangeEventLike): string {
  return [e.ts, e.level, e.id, e.region ?? '', e.country ?? '', e.delta].join('|');
}

async function loadLog(outDir: string): Promise<ChangeEventLike[] | null> {
  const raw = await readJson<unknown>(path.join(outDir, '.state', 'change-log.json'));
  return Array.isArray(raw) ? raw.filter(isEvent) : null;
}

interface Totals {
  newly_out: number;
  restored: number;
  net: number;
}

function addDelta(t: Totals, delta: number): void {
  if (delta > 0) t.newly_out += delta;
  else if (delta < 0) t.restored += -delta;
  t.net = t.newly_out - t.restored;
}

function zero(): Totals {
  return { newly_out: 0, restored: 0, net: 0 };
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // strip characters that are not allowed in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function buildRss(events: ChangeEventLike[], generatedAt: string, baseUrl?: string): string {
  // Item links point at the hub's Grid Feed pages: /grid-feed/outages/{country-slug}/{region-slug},
  // falling back to the country page (see gridFeedLinks.ts). baseUrl is kept for callers/tests only.
  const base = baseUrl || GRIDFEED_SITE_URL + GRIDFEED_HOME_PATH;
  const items = events.slice(0, RSS_ITEMS).map((e) => {
    const link = baseUrl ? baseUrl + encodeURIComponent(e.id || e.region || '') : gridFeedEventUrl(e);
    const guid = createHash('sha1').update(eventKey(e)).digest('hex');
    return [
      '    <item>',
      '      <title>' + escapeXml(e.message) + '</title>',
      '      <link>' + escapeXml(link) + '</link>',
      '      <description>' + escapeXml(e.message + ' (delta: ' + e.delta + ')') + '</description>',
      '      <pubDate>' + new Date(e.ts).toUTCString() + '</pubDate>',
      '      <guid isPermaLink="false">' + guid + '</guid>',
      '    </item>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    '    <title>Power Outage Changes</title>',
    '    <link>' + escapeXml(base) + '</link>',
    '    <description>Latest significant power outage changes by region and county</description>',
    '    <lastBuildDate>' + new Date(generatedAt).toUTCString() + '</lastBuildDate>',
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

export function buildChangeRollup(
  log: ChangeEventLike[],
  now: Date,
  windowHours: number,
  tracker: ChangeUtilityTracker | null = null
) {
  const from = now.getTime() - windowHours * HOUR_MS;
  const events = log.filter((e) => Date.parse(e.ts) >= from);
  const regions = new Map<string, Totals & { region: string; country?: string }>();
  const counties = new Map<string, Totals & { id: string; name: string; region?: string; country?: string }>();
  for (const e of events) {
    if (e.level === 'region') {
      const key = (e.country ?? '') + '|' + e.id;
      let r = regions.get(key);
      if (!r) {
        r = { region: e.id, ...(e.country ? { country: e.country } : {}), ...zero() };
        regions.set(key, r);
      }
      addDelta(r, e.delta);
    } else if (e.level === 'county') {
      const key = (e.country ?? '') + '|' + (e.region ?? '') + '|' + e.id;
      let c = counties.get(key);
      if (!c) {
        c = {
          id: e.id,
          name: e.name,
          ...(e.region ? { region: e.region } : {}),
          ...(e.country ? { country: e.country } : {}),
          ...zero(),
        };
        counties.set(key, c);
      }
      addDelta(c, e.delta);
    }
  }
  const byAbsNet = (a: Totals, b: Totals) => Math.abs(b.net) - Math.abs(a.net);
  return {
    generated_at: now.toISOString(),
    window_hours: windowHours,
    by_region: [...regions.values()].sort(byAbsNet),
    by_county: [...counties.values()].sort(byAbsNet),
    ...(tracker ? { by_utility: tracker.rollup(windowHours * HOUR_MS), ...tracker.metadata() } : {}),
  };
}

export interface ChangeFeedsResult {
  logged: number;
  last24h: number;
}

export async function writeChangeFeeds(
  outDir: string,
  newEvents: ChangeEventLike[],
  now: Date = new Date(),
  feed?: ConsolidatedFeed
): Promise<ChangeFeedsResult> {
  const logPath = path.join(outDir, '.state', 'change-log.json');
  let log = await loadLog(outDir);
  if (log === null) {
    // First use: seed from the existing ring buffer
    const ring = await readJson<unknown>(path.join(outDir, 'outages-changes.json'));
    log = Array.isArray(ring) ? ring.filter(isEvent) : [];
  }

  const nowMs = now.getTime();
  let tracker: ChangeUtilityTracker | null = null;
  if (feed) {
    try {
      tracker = await ChangeUtilityTracker.update(outDir, feed, now);
    } catch (err) {
      console.error('[changes] utility attribution failed:', err instanceof Error ? err.message : err);
    }
  }
  const added = new Set<ChangeEventLike>();
  const seen = new Set(log.map(eventKey));
  for (const e of newEvents) {
    if (!isEvent(e)) continue;
    const k = eventKey(e);
    if (!seen.has(k)) {
      const attributed = tracker ? tracker.enrich(e, true) : e;
      log.push(attributed);
      added.add(attributed);
      seen.add(k);
    }
  }
  if (tracker) {
    log = log.map((e) => (added.has(e) ? e : tracker!.enrich(e, false)));
  }
  const retainFrom = nowMs - RETAIN_DAYS * DAY_MS;
  log = log.filter((e) => Date.parse(e.ts) >= retainFrom).sort(newestFirst);
  await atomicWrite(logPath, JSON.stringify(log));

  const generated_at = now.toISOString();

  // changes-24h.json
  const last24 = log.filter((e) => Date.parse(e.ts) >= nowMs - DAY_MS);
  await atomicWrite(path.join(outDir, 'changes-24h.json'), JSON.stringify(last24));

  // changes-24h-rollup.json and changes-1h-rollup.json share the same builder and utility tracker.
  await atomicWrite(
    path.join(outDir, 'changes-24h-rollup.json'),
    JSON.stringify(buildChangeRollup(log, now, 24, tracker))
  );
  await atomicWrite(
    path.join(outDir, 'changes-1h-rollup.json'),
    JSON.stringify(buildChangeRollup(log, now, 1, tracker))
  );

  // changes-7d-rollup.json
  const byAbsNet = (a: Totals, b: Totals) => Math.abs(b.net) - Math.abs(a.net);
  const from7 = nowMs - 7 * DAY_MS;
  const last7 = log.filter((e) => Date.parse(e.ts) >= from7);
  const dayRegion = new Map<string, Totals & { date: string; region: string; country?: string }>();
  const county7 = new Map<string, Totals & { id: string; name: string; region?: string; country?: string }>();
  for (const e of last7) {
    if (e.level === 'region') {
      const date = new Date(e.ts).toISOString().slice(0, 10);
      const key = date + '|' + (e.country ?? '') + '|' + e.id;
      let r = dayRegion.get(key);
      if (!r) {
        r = { date, region: e.id, ...(e.country ? { country: e.country } : {}), ...zero() };
        dayRegion.set(key, r);
      }
      addDelta(r, e.delta);
    } else if (e.level === 'county') {
      const key = (e.country ?? '') + '|' + (e.region ?? '') + '|' + e.id;
      let c = county7.get(key);
      if (!c) {
        c = {
          id: e.id,
          name: e.name,
          ...(e.region ? { region: e.region } : {}),
          ...(e.country ? { country: e.country } : {}),
          ...zero(),
        };
        county7.set(key, c);
      }
      addDelta(c, e.delta);
    }
  }
  const byDay = [...dayRegion.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || a.region.localeCompare(b.region)
  );
  await atomicWrite(
    path.join(outDir, 'changes-7d-rollup.json'),
    JSON.stringify({
      generated_at,
      window_days: 7,
      by_day_region: byDay,
      by_county: [...county7.values()].sort(byAbsNet),
      ...(tracker ? { by_utility: tracker.rollup(7 * DAY_MS), ...tracker.metadata() } : {}),
    })
  );

  // feed.xml
  await atomicWrite(path.join(outDir, 'feed.xml'), buildRss(log, generated_at));

  // changes-archive/YYYY-MM-DD.json: rewrite each day that has retained events, prune older files
  const archiveDir = path.join(outDir, 'changes-archive');
  await mkdir(archiveDir, { recursive: true });
  const byDayEvents = new Map<string, ChangeEventLike[]>();
  for (const e of log) {
    const d = new Date(e.ts).toISOString().slice(0, 10);
    const list = byDayEvents.get(d) ?? [];
    list.push(e);
    byDayEvents.set(d, list);
  }
  for (const [d, list] of byDayEvents) {
    await atomicWrite(path.join(archiveDir, d + '.json'), JSON.stringify(list));
  }
  const oldestKept = new Date(retainFrom).toISOString().slice(0, 10);
  for (const f of await readdir(archiveDir)) {
    const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
    if (m && m[1] < oldestKept) {
      await unlink(path.join(archiveDir, f)).catch(() => undefined);
    }
  }

  if (tracker) {
    try {
      await tracker.save();
    } catch (err) {
      console.error('[changes] could not save utility attribution state:', err instanceof Error ? err.message : err);
    }
  }

  return { logged: log.length, last24h: last24.length };
}
