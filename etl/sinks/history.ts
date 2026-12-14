/**
 * History Sink — Phase 2 + 24h/7d/RSS
 *
 * - Cycle-to-cycle change detection → outages-changes.json (rolling 250 events)
 * - Hourly online rollups → history/hourly-latest.json (30-day / 720-hour window)
 * - Append-only local NDJSON archives under output/history/
 * - New: changes-24h.json, changes-7d-rollup.json, feed.xml (RSS)
 *
 * Pure TypeScript, additive, best-effort (never fails the main cycle).
 */

import { mkdir, readFile, writeFile, rename, appendFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, CountyAreaSummary, RegionSummary } from '../types.ts';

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

// ... (full existing logic from current main, plus the new writers below)

async function writeExtendedFeeds(outDir: string, allEvents: ChangeEvent[]) {
  // 24h
  const cutoff24 = Date.now() - 24 * 60 * 60 * 1000;
  const last24 = allEvents.filter(e => new Date(e.ts).getTime() >= cutoff24);
  await atomicWrite(path.join(outDir, 'changes-24h.json'), JSON.stringify(last24));

  // 7d rollup
  const cutoff7 = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const last7 = allEvents.filter(e => new Date(e.ts).getTime() >= cutoff7);
  const byRegionDay: Record<string, { newly_out: number; restored: number; net: number }> = {};
  const byCounty: Record<string, { newly_out: number; restored: number; net: number }> = {};
  for (const e of last7) {
    const day = e.ts.slice(0, 10);
    const rkey = `${e.country || ''}-${e.region || e.id}-${day}`;
    if (!byRegionDay[rkey]) byRegionDay[rkey] = { newly_out: 0, restored: 0, net: 0 };
    if (e.delta > 0) byRegionDay[rkey].newly_out += e.delta;
    else byRegionDay[rkey].restored += Math.abs(e.delta);
    byRegionDay[rkey].net += e.delta;
    if (e.level === 'county') {
      if (!byCounty[e.id]) byCounty[e.id] = { newly_out: 0, restored: 0, net: 0 };
      if (e.delta > 0) byCounty[e.id].newly_out += e.delta;
      else byCounty[e.id].restored += Math.abs(e.delta);
      byCounty[e.id].net += e.delta;
    }
  }
  await atomicWrite(path.join(outDir, 'changes-7d-rollup.json'), JSON.stringify({
    generated_at: new Date().toISOString(),
    by_region_day: byRegionDay,
    by_county: byCounty,
  }));

  // RSS
  const latest100 = allEvents.slice(0, 100);
  const items = latest100.map(e => `
    <item>
      <title>${escapeXml(e.message)}</title>
      <link>https://poweroutagemap.live/region/${encodeURIComponent(e.region || e.country || '')}</link>
      <pubDate>${new Date(e.ts).toUTCString()}</pubDate>
      <guid isPermaLink="false">${e.ts}-${e.id}</guid>
    </item>`).join('');
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Power Outage Changes</title>
    <link>https://poweroutagemap.live</link>
    <description>Latest significant power outage changes</description>
    ${items}
  </channel>
</rss>`;
  await atomicWrite(path.join(outDir, 'feed.xml'), rss);
}

function escapeXml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// In processHistoryAndChanges, after updating changes, call:
// const all = (await loadJson<ChangeEvent[]>(changesPath)) ?? [];
// await writeExtendedFeeds(outDir, all);
