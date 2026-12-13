/**
 * Full-stack Express + Vite Server for Global Power Outage ETL & GeoJSON Map Preview
 *
 * Serves:
 *   GET  /api/outages          -> Latest ConsolidatedFeed JSON (from disk/memory cache)
 *   GET  /api/outages.geojson  -> RFC 7946 GeoJSON FeatureCollection (optional ?country=...&type=...)
 *   POST /api/refresh          -> Runs live ETL across all registered global utilities
 */

import 'dotenv/config';
import express from 'express';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOutageEtl } from './etl/pipeline.ts';
import { serializeGeoJson, writeFeedOutputs } from './etl/sinks/writers.ts';
import type { ConsolidatedFeed } from './etl/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.resolve(__dirname, 'output');
const CACHE_JSON_PATH = path.join(OUTPUT_DIR, 'outages-latest.json');
const PORT = Number(process.env.PORT ?? 3000);

let cachedFeed: ConsolidatedFeed | null = null;
let inFlightRefresh: Promise<ConsolidatedFeed> | null = null;

async function loadCachedFeedFromDisk(): Promise<ConsolidatedFeed | null> {
  try {
    const raw = await readFile(CACHE_JSON_PATH, 'utf8');
    const parsed = JSON.parse(raw) as ConsolidatedFeed;
    if (parsed && Array.isArray(parsed.outages)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function refreshLiveFeed(): Promise<ConsolidatedFeed> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    const feed = await runOutageEtl({ concurrency: 12 });
    cachedFeed = feed;
    await writeFeedOutputs(feed, OUTPUT_DIR, ['json', 'geojson', 'ndjson', 'csv'], 'outages-latest');
    return feed;
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

async function getFeed(): Promise<ConsolidatedFeed> {
  if (cachedFeed) return cachedFeed;
  const fromDisk = await loadCachedFeedFromDisk();
  if (fromDisk) {
    cachedFeed = fromDisk;
    return fromDisk;
  }
  return refreshLiveFeed();
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  app.get('/api/outages', async (_req, res) => {
    try {
      const feed = await getFeed();
      res.setHeader('Cache-Control', 'no-store');
      res.json(feed);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load outage feed',
      });
    }
  });

  app.get('/api/summary', async (_req, res) => {
    try {
      const feed = await getFeed();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        generated_at: feed.generated_at,
        totals: feed.totals,
        by_region: feed.by_region,
        by_county: feed.by_county.map(({ polygon: _poly, ...rest }) => rest),
        by_utility: feed.by_utility,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load outage summary',
      });
    }
  });

  app.get('/api/outages.geojson', async (req, res) => {
    try {
      const feed = await getFeed();
      const countryParam = typeof req.query.country === 'string' ? req.query.country.trim() : '';
      const regionParam = typeof req.query.region === 'string' ? req.query.region.trim() : '';
      const utilityParam = typeof req.query.utility === 'string' ? req.query.utility.trim() : '';
      const typeParam = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : '';

      const countries = countryParam
        ? new Set(
            countryParam
              .split(',')
              .map((c) => c.trim().toUpperCase())
              .filter(Boolean)
          )
        : null;

      let outages = feed.outages;
      if (countries && countries.size > 0) {
        outages = outages.filter((o) => countries.has(o.country.toUpperCase()));
      }
      if (regionParam) {
        const regUpper = regionParam.toUpperCase();
        outages = outages.filter((o) => o.region.toUpperCase() === regUpper);
      }
      if (utilityParam) {
        const utilLower = utilityParam.toLowerCase();
        outages = outages.filter((o) => o.utility_id.toLowerCase() === utilLower);
      }
      if (typeParam === 'unplanned' || typeParam === 'planned') {
        outages = outages.filter((o) => o.outage_type === typeParam);
      }

      const geoJson = serializeGeoJson({ ...feed, outages });
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="power-outages-global.geojson"');
      res.send(geoJson);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to serialize GeoJSON',
      });
    }
  });

  app.post('/api/refresh', async (_req, res) => {
    try {
      const feed = await refreshLiveFeed();
      res.json(feed);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to refresh live outage feed',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Global Power Outage GeoJSON server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
