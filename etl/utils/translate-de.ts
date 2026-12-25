/**
 * German -> English title translation for Germany outage feeds (de-netze-bw, de-swm-munich, de-bbk-nina).
 *
 * Runs once per ETL cycle inside the worker (never during SSR page renders):
 *   1. Deterministic glossary of common official German utility/grid dispatch phrases (no network).
 *   2. Persistent disk cache keyed by sha256(source_text) at .cache/de-en-translation-cache.json
 *      (gitignored via .cache/, atomic temp + rename write-on-dirty, persists across cycles).
 *   3. Free public translation endpoint (MyMemory, override with DE_EN_TRANSLATE_URL) with a strict
 *      short timeout (default 3 s). Failures never throw: the caller falls back to the German title.
 *      Only real translated strings are persisted to the cache.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NormalizedOutage } from '../types.ts';

const CACHE_PATH =
  process.env.DE_EN_TRANSLATION_CACHE_PATH ??
  path.resolve(process.cwd(), '.cache/de-en-translation-cache.json');
const CACHE_VERSION = 1;
const TIMEOUT_MS = Number(process.env.DE_EN_TRANSLATE_TIMEOUT_MS || 3000);
const TRANSLATE_URL = process.env.DE_EN_TRANSLATE_URL ?? 'https://api.mymemory.translated.net/get';
const MAX_ENTRIES = 20_000;
const CONCURRENCY = 4;
/** After a network failure, skip further network calls for this long (avoids N x timeout per cycle). */
const FAILURE_COOLDOWN_MS = 60_000;

/** Common official German dispatch phrases -> English. Keys are normalized (lowercase, collapsed spaces, no trailing punctuation). */
const GLOSSARY: Record<string, string> = {
  'ausfall im stromnetz': 'Power grid outage',
  'arbeiten am stromnetz': 'Planned power grid maintenance',
  'störung im stromnetz': 'Power grid fault',
  'stoerung im stromnetz': 'Power grid fault',
  'stromausfall': 'Power outage',
  'stromausfälle': 'Power outages',
  'großflächiger stromausfall': 'Widespread power outage',
  'stromstörung': 'Power fault',
  'stromunterbrechung': 'Power interruption',
  'versorgungsunterbrechung': 'Supply interruption',
  'ungeplante unterbrechung': 'Unplanned outage',
  'geplante unterbrechung': 'Planned outage',
  'ungeplante versorgungsunterbrechung': 'Unplanned supply interruption',
  'geplante versorgungsunterbrechung': 'Planned supply interruption',
  'aktuelle störung': 'Active outage',
  'aktuelle störungen': 'Active outages',
  'netzstörung': 'Grid fault',
  'störung': 'Fault',
  'wartungsarbeiten': 'Maintenance work',
  'bauarbeiten': 'Construction work',
  'stromausfall im niederspannungsnetz': 'Power outage in the low-voltage grid',
  'stromausfall im mittelspannungsnetz': 'Power outage in the medium-voltage grid',
};

interface CacheEntry {
  /** English translation */
  en: string;
  /** Original German source text (for debugging) */
  de: string;
  /** Stored-at epoch ms */
  t: number;
}

interface CacheFile {
  version: number;
  entries: Record<string, CacheEntry>;
}

const memoryCache = new Map<string, CacheEntry>();
let loadPromise: Promise<void> | null = null;
let dirty = false;
let networkRequests = 0;
let cooldownUntil = 0;

function normalizePhrase(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!]+$/g, '')
    .toLowerCase();
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Cache key: sha256 of the trimmed source text. */
export function translationCacheKey(sourceText: string): string {
  return sha256Hex(sourceText.trim());
}

export function glossaryLookup(sourceText: string): string | null {
  return GLOSSARY[normalizePhrase(sourceText)] ?? null;
}

/** Number of outbound translation HTTP requests made by this process (diagnostics/tests). */
export function getTranslationNetworkRequestCount(): number {
  return networkRequests;
}

async function loadCache(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const raw = await readFile(CACHE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as Partial<CacheFile>;
        const entries = parsed?.entries;
        if (!entries || typeof entries !== 'object') return;
        for (const [key, entry] of Object.entries(entries)) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as CacheEntry).en === 'string' &&
            (entry as CacheEntry).en.trim()
          ) {
            memoryCache.set(key, entry as CacheEntry);
          }
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          console.warn(
            '[translate-de] could not read cache ' + CACHE_PATH + ': ' + (err instanceof Error ? err.message : String(err))
          );
        }
      }
    })();
  }
  return loadPromise;
}

/** Persist the cache atomically if it changed since the last save. */
export async function saveTranslationCache(): Promise<void> {
  if (!dirty) return;
  if (memoryCache.size > MAX_ENTRIES) {
    const oldestFirst = Array.from(memoryCache.entries()).sort((a, b) => a[1].t - b[1].t);
    for (let i = 0; i < oldestFirst.length - MAX_ENTRIES; i++) memoryCache.delete(oldestFirst[i][0]);
  }
  const payload: CacheFile = { version: CACHE_VERSION, entries: Object.fromEntries(memoryCache) };
  const tmp = CACHE_PATH + '.tmp.' + process.pid + '.' + Date.now();
  try {
    await mkdir(path.dirname(CACHE_PATH), { recursive: true });
    await writeFile(tmp, JSON.stringify(payload), 'utf8');
    await rename(tmp, CACHE_PATH);
    dirty = false;
  } catch (err) {
    console.warn(
      '[translate-de] could not write cache ' + CACHE_PATH + ': ' + (err instanceof Error ? err.message : String(err))
    );
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function translateViaNetwork(source: string): Promise<string | null> {
  if (Date.now() < cooldownUntil) return null;
  networkRequests++;
  try {
    const url =
      TRANSLATE_URL +
      (TRANSLATE_URL.includes('?') ? '&' : '?') +
      'q=' + encodeURIComponent(source) +
      '&langpair=' + encodeURIComponent('de|en');
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS;
      return null;
    }
    const data = (await res.json()) as {
      responseStatus?: number | string;
      responseData?: { translatedText?: string };
      quotaFinished?: boolean;
    };
    const status = Number(data?.responseStatus ?? 200);
    const translated = data?.responseData?.translatedText;
    if (status !== 200 || data?.quotaFinished || typeof translated !== 'string') {
      cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS;
      return null;
    }
    const cleaned = decodeEntities(translated).replace(/\s+/g, ' ').trim();
    // MyMemory echoes warnings like "MYMEMORY WARNING: ..." or "PLEASE SELECT TWO DISTINCT LANGUAGES" in translatedText
    if (!cleaned || /^(MYMEMORY WARNING|QUERY LENGTH LIMIT|PLEASE SELECT)/i.test(cleaned)) return null;
    return cleaned;
  } catch {
    cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS;
    return null;
  }
}

export type TranslationSource = 'glossary' | 'cache' | 'network' | 'fallback';

export interface TranslationResult {
  text: string;
  source: TranslationSource;
}

/**
 * Translate one German string to English. Never throws.
 * Falls back to the German source text when no translation is available.
 */
export async function translateDeToEn(sourceText: string): Promise<TranslationResult> {
  const source = sourceText.trim();
  if (!source) return { text: sourceText, source: 'fallback' };

  const glossary = glossaryLookup(source);
  if (glossary) return { text: glossary, source: 'glossary' };

  await loadCache();
  const key = translationCacheKey(source);
  const hit = memoryCache.get(key);
  if (hit) return { text: hit.en, source: 'cache' };

  const translated = await translateViaNetwork(source);
  if (translated) {
    memoryCache.set(key, { en: translated, de: source, t: Date.now() });
    dirty = true;
    return { text: translated, source: 'network' };
  }
  return { text: source, source: 'fallback' };
}

/**
 * Populate title_en for every outage that carries a German title_de and has no title_en yet.
 * Deduplicates identical titles within the cycle. Never throws.
 */
export async function applyGermanTitleTranslations(outages: NormalizedOutage[]): Promise<void> {
  try {
    const pending = outages.filter(
      (o) => typeof o.title_de === 'string' && o.title_de.trim() && !(typeof o.title_en === 'string' && o.title_en.trim())
    );
    if (pending.length === 0) return;

    const unique = Array.from(new Set(pending.map((o) => o.title_de!.trim())));
    const results = new Map<string, string>();
    let idx = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, unique.length) }, async () => {
        while (idx < unique.length) {
          const text = unique[idx++];
          const r = await translateDeToEn(text);
          results.set(text, r.text);
        }
      })
    );
    for (const o of pending) {
      o.title_en = results.get(o.title_de!.trim()) ?? o.title_de!;
    }
    await saveTranslationCache();
  } catch (err) {
    console.warn('[translate-de] enrichment failed: ' + (err instanceof Error ? err.message : String(err)));
    for (const o of outages) {
      if (typeof o.title_de === 'string' && o.title_de.trim() && !o.title_en) o.title_en = o.title_de;
    }
  }
}
