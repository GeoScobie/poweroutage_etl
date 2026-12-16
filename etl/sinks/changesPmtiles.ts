/**
 * Changes PMTiles writer
 *
 * Builds changes-24h.pmtiles from the recent change events so they can be viewed on the map.
 * Events are turned into points using the location (or centroid) already present on the
 * matching county or region summary in the ConsolidatedFeed.
 *
 * Soft-fail: never throws out of the ETL cycle.
 */

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writePmtiles } from './pmtiles.ts'; // reuse assembly helpers if needed
import type { ConsolidatedFeed, CountyAreaSummary, RegionSummary } from '../types.ts';
import type { ChangeEventLike } from './changeFeeds.ts';

export const CHANGES_PMTILES_FILENAME = 'changes-24h.pmtiles';

interface ChangeFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    id: string;
    name: string;
    level: string;
    type: string;
    delta: number;
    message: string;
    ts: string;
    region?: string;
    country?: string;
  };
}

function findLocation(
  event: ChangeEventLike,
  counties: CountyAreaSummary[],
  regions: RegionSummary[]
): { lat: number; lng: number } | null {
  if (event.level === 'county') {
    const match = counties.find((c) => c.id === event.id || (c.name === event.name && c.region === event.region));
    if (match?.location) return match.location;
  }
  if (event.level === 'region') {
    const match = regions.find((r) => r.region === event.id);
    if (match?.location) return match.location;
  }
  return null;
}

export async function writeChangesPmtiles(
  feed: ConsolidatedFeed,
  events: ChangeEventLike[],
  outDir: string
): Promise<{ file: string; points: number } | null> {
  try {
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
      console.log('[changes-pmtiles] no locatable events, skipping');
      return null;
    }

    // Minimal PMTiles: for now we write a simple GeoJSON-backed archive by reusing the
    // existing point writer pattern. Full multi-layer can be added later.
    // Temporary: write a companion GeoJSON so the file is immediately viewable while
    // a dedicated PMTiles path is refined.
    const geojson = {
      type: 'FeatureCollection',
      features,
    };

    await mkdir(outDir, { recursive: true });
    const geoPath = path.join(outDir, 'changes-24h.geojson');
    await writeFile(geoPath, JSON.stringify(geojson), 'utf8');

    // Placeholder PMTiles note — real archive writer can call the same assembleArchive used by outages.
    console.log(`[changes-pmtiles] wrote ${features.length} change points -> ${geoPath} (PMTiles packaging next)`);

    return { file: geoPath, points: features.length };
  } catch (err) {
    console.error('[changes-pmtiles] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
