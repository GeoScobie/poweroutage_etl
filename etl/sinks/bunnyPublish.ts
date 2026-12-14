import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const HOSTS: Record<string, string> = {
  de: 'storage.bunnycdn.com',
  uk: 'uk.storage.bunnycdn.com',
  ny: 'ny.storage.bunnycdn.com',
  la: 'la.storage.bunnycdn.com',
  sg: 'sg.storage.bunnycdn.com',
  se: 'se.storage.bunnycdn.com',
  br: 'br.storage.bunnycdn.com',
  jh: 'jh.storage.bunnycdn.com',
  syd: 'syd.storage.bunnycdn.com',
};

const PREFIX = 'poweroutage';

const CONTENT_TYPE: Record<string, string> = {
  'outages-latest.json': 'application/json; charset=utf-8',
  'outages-latest.geojson': 'application/geo+json; charset=utf-8',
  'outages-latest.ndjson': 'application/x-ndjson; charset=utf-8',
  'outages-latest.csv': 'text/csv; charset=utf-8',
  'outages-summary.json': 'application/json; charset=utf-8',
  'outages-changes.json': 'application/json; charset=utf-8',
  'history/hourly-latest.json': 'application/json; charset=utf-8',
  'outages-latest.pmtiles': 'application/vnd.pmtiles',
};

const BINARY_FILES = new Set(['outages-latest.pmtiles']);

function getStorageConfig() {
  const zone = (process.env.BUNNY_STORAGE_ZONE || '').trim();
  const key = (process.env.BUNNY_STORAGE_API_KEY || '').trim();
  const region = (process.env.BUNNY_STORAGE_REGION || 'ny').trim().toLowerCase();
  return {
    configured: Boolean(zone && key),
    zone,
    key,
    host: HOSTS[region] || HOSTS.ny,
  };
}

async function loadChecksums(statePath: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(statePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function saveChecksums(statePath: string, data: Record<string, string>) {
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(data, null, 2));
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < retries) await new Promise(r => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function maybePurgeCdn() {
  const apiKey = process.env.BUNNY_CDN_API_KEY || process.env.BUNNY_API_KEY;
  const zoneId = process.env.BUNNY_PULL_ZONE_ID;
  if (!apiKey || !zoneId) return;

  try {
    const res = await fetch(`https://api.bunny.net/pullzone/${zoneId}/purgeCache`, {
      method: 'POST',
      headers: { AccessKey: apiKey },
    });
    if (res.ok) {
      console.log('[bunny] CDN purge requested');
    } else {
      console.error('[bunny] CDN purge failed:', res.status);
    }
  } catch (err) {
    console.error('[bunny] CDN purge error:', err);
  }
}

export async function publishOutagesToBunny(outDir: string, baseName = 'outages-latest'): Promise<void> {
  const storage = getStorageConfig();
  if (!storage.configured) {
    console.log('[bunny] not configured, skipping');
    return;
  }

  const statePath = path.join(outDir, '.state', 'bunny-checksums.json');
  const prevChecksums = await loadChecksums(statePath);
  const newChecksums: Record<string, string> = { ...prevChecksums };
  let changed = false;

  const files = ['json', 'geojson', 'ndjson', 'csv'].map((ext) => `${baseName}.${ext}`);
  files.push('outages-summary.json', 'outages-changes.json', 'history/hourly-latest.json', 'outages-latest.pmtiles');

  for (const name of files) {
    try {
      const isBinary = BINARY_FILES.has(name);
      let raw: string | Buffer;
      try {
        raw = isBinary
          ? await readFile(path.join(outDir, name))
          : await readFile(path.join(outDir, name), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          console.log(`[bunny] ${name} not found, skipping`);
          continue;
        }
        throw err;
      }

      const body = typeof raw === 'string' ? raw : new Uint8Array(raw);
      const checksum = createHash('sha256').update(raw).digest('hex').toUpperCase();

      if (prevChecksums[name] === checksum) {
        console.log(`[bunny] ${name} unchanged, skipping`);
        continue;
      }

      const url = `https://${storage.host}/${storage.zone}/${PREFIX}/${name}`;
      await withRetry(async () => {
        const res = await fetch(url, {
          method: 'PUT',
          headers: {
            AccessKey: storage.key,
            'Content-Type': CONTENT_TYPE[name] || 'application/octet-stream',
            Checksum: checksum,
          },
          body,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        console.log(`[bunny] uploaded ${PREFIX}/${name}`);
      });

      newChecksums[name] = checksum;
      changed = true;
    } catch (err) {
      console.error(`[bunny] error on ${name}:`, err);
    }
  }

  if (changed) {
    await saveChecksums(statePath, newChecksums);
    await maybePurgeCdn();
  }
}
