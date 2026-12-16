/**
 * Changes PMTiles — 24h significant change events as viewable tiles.
 * Reuses the existing writePmtiles path by turning change events into points.
 */
import { rename, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, NormalizedOutage } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';
import { writePmtiles } from './pmtiles.ts';

export const CHANGES_PMTILES_FILENAME = 'changes-24h.pmtiles';

async function loadRecentEvents(outDir: string): Promise<ChangeEventLike[]> {
  try {
    const raw = await readFile(path.join(outDir, 'changes-24h.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function findLocation(event: ChangeEventLike, feed: ConsolidatedFeed) {
  if (event.level === 'county') {
    const m = (feed.by_county || []).find(
      (c) => c.id === event.id || (c.name === event.name && c.region === event.region)
    );
    return m?.location ?? null;
  }
  if (event.level === 'region') {
    const m = (feed.by_region || []).find((r) => r.region === event.id);
    return m?.location ?? null;
  }
  return null;
}

export async function writeChangesGeoJson(
  feed: ConsolidatedFeed,
  outDir: string
): Promise<{ file: string; points: number } | null> {
  try {
    const events = await loadRecentEvents(outDir);
    if (!events.length) return null;

    const synthetic: NormalizedOutage[] = [];
    for (const e of events) {
      const loc = findLocation(e, feed);
      if (!loc) continue;
      synthetic.push({
        id: `${e.level}:${e.id}:${e.ts}`,
        source_outage_id: e.id,
        utility_id: 'change',
        utility_name: e.type,
        source_platform: 'changes',
        country: e.country || '',
        region: e.region || e.id,
        municipality: e.name,
        area: null,
        outage_type: 'unplanned',
        customers_affected: Math.abs(e.delta),
        customers_affected_masked: false,
        cause_category: 'unknown',
        cause_raw: e.message,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: e.ts,
        etr: null,
        source_updated_at: e.ts,
        ingested_at: e.ts,
        location: loc,
        polygon: null,
        metadata: { change_type: e.type, delta: e.delta, level: e.level, message: e.message },
      });
    }
    if (!synthetic.length) return null;

    const result = await writePmtiles({ ...feed, outages: synthetic }, outDir);
    if (!result) return null;

    // Copy, don't rename — rename would destroy outages-latest.pmtiles
    const dest = path.join(outDir, CHANGES_PMTILES_FILENAME);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(dest, await readFile(result.file));

    console.log(`[changes-pmtiles] wrote ${synthetic.length} points -> ${dest}`);
    return { file: dest, points: synthetic.length };
  } catch (err) {
    console.error('[changes-pmtiles] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
