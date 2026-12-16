/**
 * Changes visualizer
 *
 * Writes changes-24h.geojson (FeatureCollection of significant change events as points)
 * so the 24h changes can be viewed on the map immediately.
 *
 * Locations are taken from the matching county or region summary in the feed.
 * Soft-fail. Full PMTiles archive can be added by reusing assembleArchive from pmtiles.ts.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConsolidatedFeed, CountyAreaSummary, RegionSummary } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';

export const CHANGES_GEOJSON_FILENAME = 'changes-24h.geojson';

interface ChangeFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: Record<string, unknown>;
}

function findLocation(
  event: ChangeEventLike,
  counties: CountyAreaSummary[],
  regions: RegionSummary[]
): { lat: number; lng: number } | null {
  if (event.level === 'county') {
    const match = counties.find(
      (c) => c.id === event.id || (c.name === event.name && c.region === event.region)
    );
    if (match?.location) return match.location;
  }
  if (event.level === 'region') {
    const match = regions.find((r) => r.region === event.id);
    if (match?.location) return match.location;
  }
  return null;
}

async function loadRecentEvents(outDir: string): Promise<ChangeEventLike[]> {
  try {
    const raw = await readFile(path.join(outDir, 'changes-24h.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeChangesGeoJson(
  feed: ConsolidatedFeed,
  outDir: string
): Promise<{ file: string; points: number } | null> {
  try {
    const events = await loadRecentEvents(outDir);
    const features: ChangeFeature[] = [];
    const counties = feed.by_county || [];
    const regions = feed.by_region || [];

    for (const ev of events) {
      const loc = findLocation(ev, counties, regions);
      if (!loc) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [loc.lng, loc.lat] },
        properties: {
          id: ev.id,
          name: ev.name,
          level: ev.level,
          type: ev.type,
          delta: ev.delta,
          message: ev.message,
          ts: ev.ts,
          region: ev.region,
          country: ev.country,
        },
      });
    }

    if (features.length === 0) {
      console.log('[changes-geojson] no locatable 24h events');
      return null;
    }

    const geojson = { type: 'FeatureCollection', features };
    await mkdir(outDir, { recursive: true });
    const filePath = path.join(outDir, CHANGES_GEOJSON_FILENAME);
    const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
    await writeFile(tmp, JSON.stringify(geojson), 'utf8');
    await rename(tmp, filePath);

    console.log(`[changes-geojson] wrote ${features.length} change points -> ${filePath}`);
    return { file: filePath, points: features.length };
  } catch (err) {
    console.error('[changes-geojson] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
