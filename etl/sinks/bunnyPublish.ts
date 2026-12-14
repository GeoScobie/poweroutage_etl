import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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

// Uploaded as raw bytes (not utf-8 text)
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

export async function publishOutagesToBunny(outDir: string, baseName = 'outages-latest'): Promise<void> {
  const storage = getStorageConfig();
  if (!storage.configured) {
    console.log('[bunny] not configured, skipping');
    return;
  }

  const files = ['json', 'geojson', 'ndjson', 'csv'].map((ext) => `${baseName}.${ext}`);
  files.push('outages-summary.json');
  files.push('outages-changes.json');
  files.push('history/hourly-latest.json');
  files.push('outages-latest.pmtiles');
  for (const name of files) {
    try {
      const isBinary = BINARY_FILES.has(name);
      let raw: string | Buffer;
      try {
        // Binary files must be read and sent as bytes, never as utf-8 text.
        raw = isBinary
          ? await readFile(path.join(outDir, name))
          : await readFile(path.join(outDir, name), 'utf8');
      } catch (err) {
        if (isBinary && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          console.log(`[bunny] ${name} not found, skipping`);
          continue;
        }
        throw err;
      }
      const body = typeof raw === 'string' ? raw : new Uint8Array(raw);
      const checksum = createHash('sha256').update(raw).digest('hex').toUpperCase();
      const url = `https://${storage.host}/${storage.zone}/${PREFIX}/${name}`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          AccessKey: storage.key,
          'Content-Type': CONTENT_TYPE[name] || 'application/octet-stream',
          Checksum: checksum,
        },
        body,
      });
      if (res.ok) {
        console.log(`[bunny] uploaded ${PREFIX}/${name}`);
      } else {
        console.error(`[bunny] upload failed ${name}: ${res.status}`);
      }
    } catch (err) {
      console.error(`[bunny] error on ${name}:`, err);
    }
  }
}
