/**
 * Resilient HTTP helpers with timeouts, exponential backoff retries,
 * and clean error reporting for utility API polling.
 */

export interface FetchOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  retries?: number;
  /** Return null instead of throwing on 404 (useful for sparse quadkey tiles) */
  allow404?: boolean;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (compatible; GlobalPowerOutageETL/1.0)',
  Accept: 'application/json, text/xml, application/xml, text/plain, */*',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchText(
  url: string,
  options: FetchOptions = {}
): Promise<string | null> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 12000,
    retries = 2,
    allow404 = false,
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
