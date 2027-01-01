/**
 * Per-country egress selection for utility adapters.
 *
 * A feed can request a country exit with registry metadata `egress: 'US'`.
 * The proxy comes from EGRESS_PROXY_<CC>, with legacy aliases:
 *   JP -> JAPAN_EGRESS_PROXY_URL
 *   BR -> BRAZIL_EGRESS_PROXY_URL, then WARP_PROXY_URL
 *   AU -> AUSTRALIA_EGRESS_PROXY_URL
 *   NZ -> NZ_EGRESS_PROXY_URL
 *
 * Group switches (off unless set):
 *   MILSOFT_EGRESS=US
 *   EGRESS_FEEDS=US:us-wi-polkburnett,us-in-ninestar
 *   EGRESS_FEEDS=us-wi-polkburnett,us-in-ninestar plus EGRESS_FEEDS_CC=US
 *
 * If a country is requested but no proxy is configured, the fetch stays direct
 * and a warning names the missing env var.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { AdapterMetadata } from '../types.ts';
import { validateProxyUrl } from './http.ts';

const storage = new AsyncLocalStorage<{ proxyUrl: string | null }>();
const warned = new Set<string>();

export function currentEgressProxy(): string | null {
  return storage.getStore()?.proxyUrl ?? null;
}

function envValue(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
}

export function normalizeCountry(raw: string): string | null {
  const cc = raw.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(cc)) return null;
  return cc;
}


/** Fixed SOCKS index for each operating country. Must match deploy/privado/privado-exit. */
export const PRIVADO_EXIT_INDEX: Record<string, number> = {
  JP: 0, BR: 1, AU: 2, BR2: 3,
  US: 4, CA: 5, GB: 6, DE: 7, NZ: 8, FR: 9, SE: 10, FI: 11,
  AR: 12, CH: 13, EE: 14, ES: 15, GR: 16, HU: 17, IE: 18, IS: 19,
  IT: 20, NL: 21, NO: 22, PL: 23, PT: 24, RO: 25, SK: 26,
};

export function defaultPrivadoProxyUrl(country: string): string | null {
  const cc = normalizeCountry(country);
  if (!cc) return null;
  const index = PRIVADO_EXIT_INDEX[cc];
  if (index === undefined) return null;
  return 'socks5h://10.200.' + index + '.2:1080';
}

function autoExitsEnabled(): boolean {
  return envValue('PRIVADO_EXITS_AUTO') === '1';
}

/** Resolve the proxy URL for a country exit, including legacy env aliases. */
export function resolveCountryProxy(country: string): string | null {
  const cc = normalizeCountry(country);
  if (!cc) return null;
  const direct = envValue(`EGRESS_PROXY_${cc}`);
  if (direct) return validateProxyUrl(direct);
  if (cc === 'JP') {
    const legacy = envValue('JAPAN_EGRESS_PROXY_URL');
    if (legacy) return validateProxyUrl(legacy);
  }
  if (cc === 'BR') {
    const legacy = envValue('BRAZIL_EGRESS_PROXY_URL') ?? envValue('WARP_PROXY_URL');
    if (legacy) return validateProxyUrl(legacy);
  }
  if (cc === 'AU') {
    const legacy = envValue('AUSTRALIA_EGRESS_PROXY_URL');
    if (legacy) return validateProxyUrl(legacy);
  }
  if (cc === 'NZ') {
    const legacy = envValue('NZ_EGRESS_PROXY_URL');
    if (legacy) return validateProxyUrl(legacy);
  }
  if (autoExitsEnabled()) return defaultPrivadoProxyUrl(cc);
  return null;
}

function parseFeedList(): Map<string, string> {
  const out = new Map<string, string>();
  const raw = envValue('EGRESS_FEEDS');
  if (!raw) return out;
  let current = normalizeCountry(envValue('EGRESS_FEEDS_CC') ?? '');
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.indexOf('=');
    const colon = item.indexOf(':');
    if (eq > 0) {
      const id = item.slice(0, eq).trim().toLowerCase();
      const cc = normalizeCountry(item.slice(eq + 1));
      if (id && cc) out.set(id, cc);
      continue;
    }
    if (colon > 0) {
      const cc = normalizeCountry(item.slice(0, colon));
      const id = item.slice(colon + 1).trim().toLowerCase();
      if (cc) current = cc;
      if (id && current) out.set(id, current);
      continue;
    }
    if (current) out.set(item.toLowerCase(), current);
  }
  return out;
}

export function requestedEgressCountry(meta: Pick<AdapterMetadata, 'utility_id' | 'source_platform'> & { egress?: string }): string | null {
  if (meta.egress) {
    const cc = normalizeCountry(meta.egress);
    if (cc) return cc;
  }
  const listed = parseFeedList().get(meta.utility_id.toLowerCase());
  if (listed) return listed;
  if (meta.source_platform === 'milsoft') {
    const group = envValue('MILSOFT_EGRESS');
    if (group) return normalizeCountry(group);
  }
  return null;
}

export async function runWithAdapterEgress<T>(
  meta: Pick<AdapterMetadata, 'utility_id' | 'source_platform'> & { egress?: string },
  fn: () => Promise<T>
): Promise<T> {
  const cc = requestedEgressCountry(meta);
  if (!cc) return fn();
  let proxy: string | null = null;
  try {
    proxy = resolveCountryProxy(cc);
  } catch (err) {
    const key = `bad:${cc}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(
        `egress ${cc} requested for ${meta.utility_id} but the proxy URL is invalid (${err instanceof Error ? err.message : String(err)}); fetching directly`
      );
    }
    return fn();
  }
  if (!proxy) {
    const key = `missing:${cc}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(
        `egress ${cc} requested for ${meta.utility_id} but EGRESS_PROXY_${cc} is not set; fetching directly`
      );
    }
    return fn();
  }
  return storage.run({ proxyUrl: proxy }, fn);
}

export function resetEgressWarnings(): void {
  warned.clear();
}
