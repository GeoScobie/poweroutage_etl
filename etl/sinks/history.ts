/**
 * History Sink — Phase 2
 *
 * - Cycle-to-cycle change detection → outages-changes.json (rolling 250 events)
 * - Hourly online rollups → history/hourly-latest.json (30-day / 720-hour window)
 * - Append-only local NDJSON archives under output/history/
 *
 * Pure TypeScript, additive, best-effort (never fails the main cycle).
 */

import { mkdir, readFile, writeFile, rename, appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, CountyAreaSummary, RegionSummary } from '../types.ts';
import { writeChangeFeeds } from './changeFeeds.ts';

const CHANGES_MAX = 250;
const HOURLY_WINDOW_HOURS = 720; // 30 days
const COUNTY_DELTA_THRESHOLD = 25;
const REGION_DELTA_THRESHOLD = 50;

interface ChangeEvent {
  ts: string;
  type: 'new' | 'restored' | 'delta';
  level: 'county' | 'region';
  id: string;
  name: string;
  region?: string;
  country?: string;
  delta: number;
  message: string;
}

interface HourlyEntry {
  hour: string; // ISO hour start, e.g. 2026-12-14T17:00:00.000Z
  totals: ConsolidatedFeed['totals'];
  by_country: Record<string, { customers_affected: number; outages_count: number }>;
  by_region: Array<{ country: string; region: string; region_name: string; customers_affected: number; outages_count: number }>;
}

interface PrevSnapshot {
  generated_at: string;
  totals: ConsolidatedFeed['totals'];
  /** Tracked utility IDs present in this snapshot; used to suppress synthetic spikes on initial utility onboarding. */
  utility_ids?: string[];
  by_county: Array<Pick<CountyAreaSummary, 'id' | 'name' | 'region' | 'country' | 'customers_affected'>>;
  by_region: Array<Pick<RegionSummary, 'country' | 'region' | 'region_name' | 'customers_affected'>>;
}

async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true });
}

async function atomicWrite(filePath: string, content: string) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, filePath);
}

async function loadJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function makeSnapshot(feed: ConsolidatedFeed): PrevSnapshot {
  return {
    generated_at: feed.generated_at,
    totals: feed.totals,
    utility_ids: (feed.by_utility || []).map((u) => u.utility_id),
    by_county: (feed.by_county || []).map((c) => ({
      id: c.id,
      name: c.name,
      region: c.region,
      country: c.country,
      customers_affected: c.customers_affected,
    })),
    by_region: (feed.by_region || []).map((r) => ({
      country: r.country,
      region: r.region,
      region_name: r.region_name,
      customers_affected: r.customers_affected,
    })),
  };
}

function detectChanges(
  prev: PrevSnapshot | null,
  curr: PrevSnapshot,
  feed?: ConsolidatedFeed,
): ChangeEvent[] {
  if (!prev) return [];
  const events: ChangeEvent[] = [];
  const now = new Date().toISOString();

  // Seed guard: suppress synthetic "new customers out" spikes from brand-new utility_ids on their first cycle.
  const newUtilityIds = new Set<string>();
  if (Array.isArray(prev.utility_ids) && Array.isArray(curr.utility_ids)) {
    const prevSet = new Set(prev.utility_ids);
    for (const uid of curr.utility_ids) {
      if (!prevSet.has(uid)) newUtilityIds.add(uid);
    }
  }
  const newUtilityCustByRegion = new Map<string, number>();
  const newUtilityRegionsWithOutages = new Set<string>();
  if (newUtilityIds.size > 0 && feed) {
    for (const u of feed.by_utility || []) {
      if (!newUtilityIds.has(u.utility_id)) continue;
      if (u.customers_out > 0) {
        newUtilityCustByRegion.set(
          u.region,
          (newUtilityCustByRegion.get(u.region) ?? 0) + u.customers_out,
        );
        newUtilityRegionsWithOutages.add(u.region);
      }
    }
  }

  // County diffs
  const prevCounty = new Map(prev.by_county.map((c) => [c.id, c.customers_affected]));
  for (const c of curr.by_county) {
    const old = prevCounty.get(c.id) ?? 0;
    const delta = c.customers_affected - old;
    // Skip synthetic positive spikes in regions onboarding a brand-new utility with active outages
    if (delta > 0 && c.region && newUtilityRegionsWithOutages.has(c.region)) continue;
    if (Math.abs(delta) >= COUNTY_DELTA_THRESHOLD) {
      const verb = delta > 0 ? 'new customers out' : 'customers restored';
      events.push({
        ts: now,
        type: delta > 0 ? 'new' : 'restored',
        level: 'county',
        id: c.id,
        name: c.name,
        region: c.region,
        country: c.country,
        delta,
        message: `${Math.abs(delta).toLocaleString()} ${verb} in ${c.name}, ${c.region || c.country}`,
      });
    }
  }

  // Region diffs
  const prevRegion = new Map(prev.by_region.map((r) => [r.region, r.customers_affected]));
  for (const r of curr.by_region) {
    const old = prevRegion.get(r.region) ?? 0;
    let delta = r.customers_affected - old;
    if (delta > 0) {
      const onboardingCust = newUtilityCustByRegion.get(r.region) ?? 0;
      if (onboardingCust > 0) delta = Math.max(0, delta - onboardingCust);
    }
    if (Math.abs(delta) >= REGION_DELTA_THRESHOLD) {
      const verb = delta > 0 ? 'new customers out' : 'customers restored';
      events.push({
        ts: now,
        type: delta > 0 ? 'new' : 'restored',
        level: 'region',
        id: r.region,
        name: r.region_name,
        country: r.country,
        delta,
        message: `${Math.abs(delta).toLocaleString()} ${verb} in ${r.region_name}, ${r.country}`,
      });
    }
  }

  // Sort by absolute impact
  events.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return events;
}

async function updateChanges(outDir: string, newEvents: ChangeEvent[]) {
  const changesPath = path.join(outDir, 'outages-changes.json');
  const existing = (await loadJson<ChangeEvent[]>(changesPath)) ?? [];
  const updated = [...newEvents, ...existing].slice(0, CHANGES_MAX);
  await atomicWrite(changesPath, JSON.stringify(updated));
}

async function appendDailyNdjson(outDir: string, sub: string, day: string, line: string) {
  const dir = path.join(outDir, 'history', sub);
  await ensureDir(dir);
  const file = path.join(dir, `${day}.ndjson`);
  await appendFile(file, line + '\n', 'utf8');
}

async function updateHourly(feed: ConsolidatedFeed, outDir: string) {
  const hourStart = new Date(feed.generated_at);
  hourStart.setUTCMinutes(0, 0, 0);
  const hourKey = hourStart.toISOString();

  const historyDir = path.join(outDir, 'history');
  await ensureDir(historyDir);
  const hourlyPath = path.join(historyDir, 'hourly-latest.json');

  let entries: HourlyEntry[] = (await loadJson<HourlyEntry[]>(hourlyPath)) ?? [];

  // Only add if this hour not already present
  if (!entries.some((e) => e.hour === hourKey)) {
    const by_country: Record<string, { customers_affected: number; outages_count: number }> = {};
    for (const r of feed.by_region || []) {
      if (!by_country[r.country]) by_country[r.country] = { customers_affected: 0, outages_count: 0 };
      by_country[r.country].customers_affected += r.customers_affected;
      by_country[r.country].outages_count += r.outages_count;
    }

    const entry: HourlyEntry = {
      hour: hourKey,
      totals: feed.totals,
      by_country,
      by_region: (feed.by_region || []).map((r) => ({
        country: r.country,
        region: r.region,
        region_name: r.region_name,
        customers_affected: r.customers_affected,
        outages_count: r.outages_count,
      })),
    };

    entries.unshift(entry);
    // Keep only last 720 hours
    entries = entries.slice(0, HOURLY_WINDOW_HOURS);

    await atomicWrite(hourlyPath, JSON.stringify(entries));

    // Archive
    const day = hourKey.slice(0, 10);
    await appendDailyNdjson(outDir, 'hourly', day, JSON.stringify(entry));
  }
}

export async function processHistoryAndChanges(
  feed: ConsolidatedFeed,
  outDir: string
): Promise<{ changesWritten: number; hourlyUpdated: boolean }> {
  let changesUpdated = false;
  try {
    await ensureDir(path.join(outDir, '.state'));

    const prevPath = path.join(outDir, '.state', 'prev-snapshot.json');
    const prev = await loadJson<PrevSnapshot>(prevPath);
    const curr = makeSnapshot(feed);

    const newEvents = detectChanges(prev, curr, feed);
    if (newEvents.length > 0) {
      await updateChanges(outDir, newEvents);
      changesUpdated = true;
      // Archive changes
      const day = new Date().toISOString().slice(0, 10);
      for (const ev of newEvents) {
        await appendDailyNdjson(outDir, 'changes', day, JSON.stringify(ev));
      }
    }

    // Always update prev snapshot (lightweight)
    await atomicWrite(prevPath, JSON.stringify(curr));

    // Change feeds (24h / 7d rollups, RSS, daily archive). Best-effort: never breaks history outputs.
    // Only when outages-changes.json was updated this cycle or the previous snapshot was saved.
    try {
      const feeds = await writeChangeFeeds(outDir, changesUpdated ? newEvents : [], new Date(), feed);
      console.log(`[changes] feeds updated: logged=${feeds.logged} last24h=${feeds.last24h}`);
    } catch (err) {
      console.error('[changes] feeds failed:', err instanceof Error ? err.message : err);
    }

    // Hourly rollup (once per hour)
    const before = await loadJson<HourlyEntry[]>(path.join(outDir, 'history', 'hourly-latest.json'));
    await updateHourly(feed, outDir);
    const after = await loadJson<HourlyEntry[]>(path.join(outDir, 'history', 'hourly-latest.json'));
    const hourlyUpdated = (after?.length ?? 0) > (before?.length ?? 0);

    return { changesWritten: newEvents.length, hourlyUpdated };
  } catch (err) {
    console.error('[history] processing failed:', err instanceof Error ? err.message : err);
    return { changesWritten: 0, hourlyUpdated: false };
  }
}
