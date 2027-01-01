/**
 * Resilient HTTP helpers with timeouts, exponential backoff retries,
 * Japan egress proxy routing (HTTP/HTTPS/SOCKS5/SOCKS5H), and clean error reporting.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { currentEgressProxy } from './egress.ts';

const execFileAsync = promisify(execFile);

export interface FetchOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  retries?: number;
  /** Return null instead of throwing on 404/403 (useful for sparse quadkey tiles) */
  allow404?: boolean;
  /** Optional proxy URL (http://, https://, socks5://, socks5h://) routed via libcurl */
  proxyUrl?: string | null;
  /** Prefer Shift_JIS/CP932 decoding when response declares or contains Shift_JIS */
  detectShiftJis?: boolean;
  /** Scoped curl -k fallback for utility servers with incomplete TLS cert chains */
  insecureTls?: boolean;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (compatible; GlobalPowerOutageETL/1.0)',
  Accept: 'application/json, text/xml, application/xml, text/plain, */*',
};

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validates a proxy URL and returns its normalized string, or throws on invalid schemes.
 */
export function validateProxyUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid proxy URL format');
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Unsupported proxy protocol "${parsed.protocol}". Allowed: http:, https:, socks5:, socks5h:`
    );
  }
  if (!parsed.hostname) {
    throw new Error('Proxy URL must include a hostname');
  }
  return parsed.toString();
}

/**
 * Strips any embedded user:pass credentials from a proxy URL before logging or error reporting.
 */
export function redactProxyUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) {
      parsed.username = '***';
      parsed.password = '***';
    }
    return parsed.toString();
  } catch {
    return '[redacted-proxy-url]';
  }
}

/**
 * Returns the configured Japan egress proxy URL from JAPAN_EGRESS_PROXY_URL (if set & valid).
 */
export function getJapanEgressProxyUrl(): string | null {
  const raw = process.env.JAPAN_EGRESS_PROXY_URL?.trim();
  if (!raw) return null;
  return validateProxyUrl(raw);
}

/**
 * Returns the configured Cloudflare WARP / fallback egress proxy URL from WARP_PROXY_URL (if set & valid).
 * Used as an automatic fallback when a utility WAF blocks datacenter/OVH IPs with HTTP 403.
 */
export function getWarpProxyUrl(): string | null {
  const raw = process.env.WARP_PROXY_URL?.trim();
  if (!raw) return null;
  return validateProxyUrl(raw);
}

/**
 * Whether all 10 Japan utilities should route through JAPAN_EGRESS_PROXY_URL
 * (defaults to false: only geo-blocked utilities + Kyuden fallback use the proxy).
 */
export function shouldProxyAllJapan(): boolean {
  return process.env.JAPAN_EGRESS_PROXY_ALL_JP?.trim().toLowerCase() === 'true';
}

function decodeResponseBuffer(buf: Buffer, detectShiftJis: boolean): string {
  const utf8Text = buf.toString('utf8');
  if (!detectShiftJis) return utf8Text;

  const declaresShiftJis =
    /charset\s*=\s*["']?\s*(shift[_-]?jis|sjis|x-sjis|cp932|windows-31j)/i.test(
      utf8Text.slice(0, 1200)
    ) || /encoding\s*=\s*["']\s*(shift[_-]?jis|sjis)/i.test(utf8Text.slice(0, 400));

  if (declaresShiftJis || utf8Text.includes('\uFFFD')) {
    try {
      const sjisDecoder = new TextDecoder('shift_jis');
      const decoded = sjisDecoder.decode(buf);
      if (declaresShiftJis || !decoded.includes('\uFFFD')) {
        return decoded;
      }
    } catch {
      // Fallback to UTF-8 if Shift_JIS decoder unavailable
    }
  }
  return utf8Text;
}

/**
 * Safe parameterized libcurl transport (no shell interpolation).
 * Supports HTTP/HTTPS/SOCKS5/SOCKS5H proxies and bypasses Node undici Akamai TLS fingerprinting.
 */
export async function fetchViaCurl(
  url: string,
  options: FetchOptions = {}
): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`Invalid URL protocol for curl fetch: ${url}`);
  }

  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    retries = 2,
    allow404 = false,
    proxyUrl,
    detectShiftJis = false,
    insecureTls = false,
  } = options;

  const effectiveProxy = proxyUrl || currentEgressProxy();
  const validatedProxy = effectiveProxy ? validateProxyUrl(effectiveProxy) : null;
  const mergedHeaders = { ...DEFAULT_HEADERS, ...headers };
  const timeoutSec = String(Math.max(3, Math.ceil(timeoutMs / 1000)));
  const statusMarker = '\n__CURL_HTTP_STATUS__:';

  const args: string[] = [
    '-sS',
    '-L',
    '--compressed',
    '--max-time',
    timeoutSec,
    '--connect-timeout',
    String(Math.min(10, Math.max(3, Math.ceil(timeoutMs / 1500)))),
    '-X',
    method,
    '-w',
    `${statusMarker}%{http_code}`,
  ];

  if (validatedProxy) {
    args.push('--proxy', validatedProxy);
  }

  if (insecureTls) {
    args.push('-k');
  }

  for (const [key, val] of Object.entries(mergedHeaders)) {
    args.push('-H', `${key}: ${val}`);
  }

  if (body !== undefined) {
    args.push('--data-raw', body);
  }

  args.push(url);

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { stdout } = await execFileAsync('curl', args, {
        encoding: 'buffer',
        maxBuffer: 12 * 1024 * 1024,
      });

      const markerBuf = Buffer.from(statusMarker, 'utf8');
      const markerIdx = stdout.lastIndexOf(markerBuf);
      if (markerIdx === -1) {
        throw new Error(`Malformed curl response for ${url}`);
      }

      const bodyBuf = stdout.subarray(0, markerIdx);
      const statusCode = Number(
        stdout.subarray(markerIdx + markerBuf.length).toString('utf8').trim()
      );

      if (allow404 && (statusCode === 404 || statusCode === 403)) {
        return null;
      }

      if (!Number.isFinite(statusCode) || statusCode < 200 || statusCode >= 300) {
        const isRetryable = statusCode === 429 || statusCode >= 500 || statusCode === 0;
        const proxyTag = validatedProxy ? ` via ${redactProxyUrl(validatedProxy)}` : '';
        const err = new Error(`HTTP ${statusCode} for ${url}${proxyTag}`);
        if (isRetryable && attempt < retries) {
          lastError = err;
          await sleep(350 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }

      return decodeResponseBuffer(bodyBuf, detectShiftJis);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const sanitizedMsg = validatedProxy
        ? rawMsg.split(validatedProxy).join(redactProxyUrl(validatedProxy))
        : rawMsg;
      lastError = new Error(sanitizedMsg);

      if (attempt < retries) {
        await sleep(350 * Math.pow(2, attempt));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`);
}

export async function fetchText(
  url: string,
  options: FetchOptions = {}
): Promise<string | null> {
  if (options.proxyUrl || options.insecureTls || currentEgressProxy()) {
    return fetchViaCurl(url, options);
  }

  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 12000,
    retries = 2,
    allow404 = false,
    detectShiftJis = false,
  } = options;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers: { ...DEFAULT_HEADERS, ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (allow404 && (res.status === 404 || res.status === 403)) {
        return null;
      }

      if (!res.ok) {
        const isRetryable = res.status === 429 || res.status >= 500;
        const err = new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
        if (isRetryable && attempt < retries) {
          lastError = err;
          await sleep(300 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }

      if (detectShiftJis) {
        const buf = Buffer.from(await res.arrayBuffer());
        return decodeResponseBuffer(buf, true);
      }

      return await res.text();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < retries) {
        await sleep(300 * Math.pow(2, attempt));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`);
}

export async function fetchJson<T = unknown>(
  url: string,
  options: FetchOptions = {}
): Promise<T | null> {
  const text = await fetchText(url, options);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new Error(
      `Invalid JSON from ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Simple concurrency-bounded async map to avoid hammering tile servers.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}
