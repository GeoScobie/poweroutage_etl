import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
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
  'changes-24h.pmtiles': 'application/vnd.pmtiles',
  'changes-24h.json': 'application/json; charset=utf-8',
  'changes-24h-rollup.json': 'application/json; charset=utf-8',
  'changes-7d-rollup.json': 'application/json; charset=utf-8',
  'feed.xml': 'application/rss+xml; charset=utf-8',
};

const BINARY_FILES = new Set(['outages-latest.pmtiles', 'changes-24h.pmtiles']);

const UPLOAD_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [500, 1500];
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Test-only overrides (mock servers, faster retries). Production callers pass nothing,
 * so behaviour is unchanged.
 */
export interface BunnyPublishTestOverrides {
  /** Base URL that replaces https://<region>.storage.bunnycdn.com */
  storageBaseUrl?: string;
  /** Base URL that replaces https://api.bunny.net */
  apiBaseUrl?: string;
  /** Backoff delays between upload attempts */
  retryDelaysMs?: number[];
}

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

// ---------------------------------------------------------------------------
// Checksum cache: <outDir>/.state/bunny-checksums.json, keyed by remote path
// ---------------------------------------------------------------------------

const CHECKSUM_FILE = path.join('.state', 'bunny-checksums.json');

/** A missing, unreadable or corrupt cache returns {} so everything is uploaded. */
async function loadChecksums(statePath: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(statePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Atomic write: temp file in the same directory, then rename. */
async function saveChecksums(statePath: string, data: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(statePath), { recursive: true });
  const tmp = statePath + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, JSON.stringify(data), 'utf8');
  await rename(tmp, statePath);
}

// ---------------------------------------------------------------------------
// Upload with retry
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type UploadOutcome = { ok: true } | { ok: false; detail: string };

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function uploadWithRetry(
  url: string,
  headers: Record<string, string>,
  body: string | Uint8Array<ArrayBuffer>,
  remotePath: string,
  delays: number[]
): Promise<UploadOutcome> {
  let detail = '';
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    let retryable = false;
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        console.log(`[bunny] uploaded ${remotePath}`);
        return { ok: true };
      }
      detail = `HTTP ${res.status}`;
      retryable = retryableStatus(res.status);
    } catch (err) {
      // Network error or timeout
      detail = err instanceof Error ? err.message : String(err);
      retryable = true;
    }
    if (!retryable || attempt === UPLOAD_ATTEMPTS) break;
    const delay = delays[attempt - 1] ?? delays[delays.length - 1] ?? 500;
    console.error(`[bunny] upload attempt ${attempt} failed for ${remotePath} (${detail}); retrying in ${delay} ms`);
    await sleep(delay);
  }
  return { ok: false, detail };
}

// ---------------------------------------------------------------------------
// Optional CDN purge (best-effort, never throws)
// ---------------------------------------------------------------------------

interface PurgeConfig {
  apiKey: string;
  hostname: string;
  pullZoneId: string;
  apiBase: string;
}

function getPurgeConfig(apiBaseUrl?: string): PurgeConfig {
  const hostname = (process.env.BUNNY_CDN_HOSTNAME || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return {
    apiKey: (process.env.BUNNY_API_KEY || '').trim(),
    hostname,
    pullZoneId: (process.env.BUNNY_PULL_ZONE_ID || '').trim(),
    apiBase: (apiBaseUrl || 'https://api.bunny.net').replace(/\/+$/, ''),
  };
}

/** Purge one file URL from the CDN. Only used when BUNNY_CDN_HOSTNAME is set. */
async function purgeFile(cfg: PurgeConfig, remotePath: string): Promise<void> {
  const fileUrl = `https://${cfg.hostname}/${remotePath}`;
  try {
    const res = await fetch(`${cfg.apiBase}/purge?url=${encodeURIComponent(fileUrl)}`, {
      method: 'POST',
      headers: { AccessKey: cfg.apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      console.log(`[bunny] CDN purge requested for ${remotePath}`);
    } else {
      console.error(`[bunny] CDN purge failed for ${remotePath}: HTTP ${res.status}`);
    }
  } catch (err) {
    console.error(`[bunny] CDN purge error for ${remotePath}:`, err instanceof Error ? err.message : err);
  }
}

/** Purge the whole pull zone. Used when only BUNNY_PULL_ZONE_ID is set; once per run. */
async function purgePullZone(cfg: PurgeConfig): Promise<void> {
  try {
    const res = await fetch(`${cfg.apiBase}/pullzone/${encodeURIComponent(cfg.pullZoneId)}/purgeCache`, {
      method: 'POST',
      headers: { AccessKey: cfg.apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      console.log('[bunny] CDN pull zone purge requested');
    } else {
      console.error('[bunny] CDN pull zone purge failed: HTTP ' + res.status);
    }
  } catch (err) {
    console.error('[bunny] CDN pull zone purge error:', err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

export async function publishOutagesToBunny(
  outDir: string,
  baseName = 'outages-latest',
  testOverrides: BunnyPublishTestOverrides = {}
): Promise<void> {
  const storage = getStorageConfig();
  if (!storage.configured) {
    console.log('[bunny] not configured, skipping');
    return;
  }

  const storageBase = (testOverrides.storageBaseUrl || `https://${storage.host}`).replace(/\/+$/, '');
  const delays = testOverrides.retryDelaysMs ?? RETRY_DELAYS_MS;
  const purge = getPurgeConfig(testOverrides.apiBaseUrl);
  const purgeByUrl = Boolean(purge.apiKey && purge.hostname);
  const purgeZone = Boolean(purge.apiKey && !purge.hostname && purge.pullZoneId);

  const statePath = path.join(outDir, CHECKSUM_FILE);
  const cache = await loadChecksums(statePath);
  let cacheDirty = false;
  let uploadedCount = 0;

  const files = ['json', 'geojson', 'ndjson', 'csv'].map((ext) => `${baseName}.${ext}`);
  files.push('outages-summary.json', 'outages-changes.json', 'history/hourly-latest.json', 'outages-latest.pmtiles');
  // Change feeds: mutable JSON/XML, uploaded every cycle (skip-unchanged cache still applies)
  files.push('changes-24h.json', 'changes-24h-rollup.json', 'changes-7d-rollup.json', 'feed.xml', 'changes-24h.pmtiles');

  for (const name of files) {
    const remotePath = `${PREFIX}/${name}`;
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

      const body = typeof raw === 'string' ? raw : new Uint8Array(raw.buffer as ArrayBuffer, raw.byteOffset, raw.byteLength);
      const checksum = createHash('sha256').update(raw).digest('hex').toUpperCase();

      if (cache[remotePath] === checksum) {
        console.log(`[bunny] skip unchanged ${remotePath}`);
        continue;
      }

      const outcome = await uploadWithRetry(
        `${storageBase}/${storage.zone}/${remotePath}`,
        {
          AccessKey: storage.key,
          'Content-Type': CONTENT_TYPE[name] || 'application/octet-stream',
          Checksum: checksum,
        },
        body,
        remotePath,
        delays
      );

      if (!outcome.ok) {
        // Never record a failed upload in the cache
        console.error(`[bunny] upload failed ${remotePath}: ${outcome.detail}`);
        continue;
      }

      cache[remotePath] = checksum;
      cacheDirty = true;
      uploadedCount++;

      if (purgeByUrl) await purgeFile(purge, remotePath);
    } catch (err) {
      console.error(`[bunny] error on ${name}:`, err instanceof Error ? err.message : err);
    }
  }

  if (cacheDirty) {
    try {
      await saveChecksums(statePath, cache);
    } catch (err) {
      console.error('[bunny] could not write checksum cache:', err instanceof Error ? err.message : err);
    }
  }

  if (purgeZone && uploadedCount > 0) {
    await purgePullZone(purge);
  }
}
