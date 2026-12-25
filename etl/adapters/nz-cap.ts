/**
 * New Zealand TechVista CAP 1.2 Atom/XML Outage Adapter
 *
 * Powers consumer-trust EDBs publishing Atom CAP 1.2 feeds at /cap/feed.xml:
 *   - Waipa Networks (https://outages.waipanetworks.co.nz/cap/feed.xml)
 *   - Alpine Energy  (https://outages.alpineenergy.co.nz/cap/feed.xml)
 *   - The Lines Company (https://ifstlc.tvd.co.nz/cap/feed.xml)
 *
 * CAP 1.2 specifics:
 * - <polygon> values are space-separated 'lat,lon' pairs (NOT GeoJSON [lon, lat]).
 * - <expires> is notice expiry (often +6h past restoration), NOT ETR; parse
 *   'Estimated restoration <time>' from <description> instead.
 * - Skip Cancel / non-Actual messages and already-expired planned notices.
 */

import type {
  AdapterExtractResult,
  AdapterMetadata,
  GeoPoint,
  GeoPolygon,
  NormalizedOutage,
  OutageAdapter,
  OutageType,
} from '../types.ts';
import { mapWithConcurrency } from '../utils/http.ts';
import {
  cleanText,
  normalizeCause,
  stableHash,
} from '../utils/normalize.ts';
import {
  fetchNzText,
  isValidNzPoint,
  lookupNzLocalityGeo,
  nzPolygonCentroid,
  parseNzDateTime,
  sanitizeNzPolygon,
} from '../utils/nz.ts';

export interface NzCapAdapterConfig {
  utility_id: string;
  utility_name: string;
  /** Feed URL, e.g. 'https://outages.waipanetworks.co.nz/cap/feed.xml' */
  feedUrl: string;
  bbox: [number, number, number, number];
  fallbackCenter: GeoPoint;
  defaultMunicipality?: string;
  maxEntries?: number;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function xmlTagText(xml: string, tag: string): string | null {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  const raw = m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '');
  return cleanText(decodeXmlEntities(raw));
}

function xmlAllTagTexts(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'gi');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const raw = m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '');
    const cleaned = cleanText(decodeXmlEntities(raw));
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function extractCapLinks(atomXml: string, maxEntries: number): string[] {
  const links: string[] = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(atomXml)) !== null && links.length < maxEntries) {
    const block = m[1];
    const linkMatch =
      block.match(/<link[^>]*type=["']application\/cap\+xml["'][^>]*href=["']([^"']+)["'][^>]*>/i) ??
      block.match(/<link[^>]*href=["']([^"']+)["'][^>]*type=["']application\/cap\+xml["'][^>]*>/i);
    if (linkMatch?.[1]) {
      links.push(decodeXmlEntities(linkMatch[1].trim()));
    }
  }
  return links;
}

function parseCapPolygon(polyText: string): GeoPolygon | null {
  const ring: number[][] = [];
  for (const token of polyText.trim().split(/\s+/)) {
    const parts = token.split(',');
    if (parts.length < 2) continue;
    const lat = Number(parts[0]);
    const lng = Number(parts[1]);
    if (!isValidNzPoint(lat, lng)) continue;
    ring.push([lng, lat]);
  }
  if (ring.length < 3) return null;
  return sanitizeNzPolygon([ring]);
}

function extractCapDescriptionEtr(desc: string | null): string | null {
  if (!desc) return null;
  const m = desc.match(/Estimated restoration\s+([^.\n]+)/i);
  if (!m?.[1]) return null;
  return parseNzDateTime(m[1].trim());
}

function extractCapDescriptionCause(desc: string | null): string | null {
  if (!desc) return null;
  const m = desc.match(/Cause:\s*([^.\n]+)/i);
  return m?.[1] ? cleanText(m[1]) : null;
}

export class NzCapOutageAdapter implements OutageAdapter {
  readonly meta: AdapterMetadata;
  private readonly cfg: NzCapAdapterConfig;

  constructor(config: NzCapAdapterConfig) {
    this.cfg = config;
    this.meta = {
      utility_id: config.utility_id,
      utility_name: config.utility_name,
      country: 'NZ',
      region: 'NZ-ALL',
      source_platform: 'nz-cap',
      bbox: config.bbox,
    };
  }

  async fetch(): Promise<AdapterExtractResult> {
    const ingestedAt = new Date().toISOString();
    const origin = new URL(this.cfg.feedUrl).origin;
    const atomXml = await fetchNzText(this.cfg.feedUrl, {
      origin,
      timeoutMs: 15_000,
      headers: { Accept: 'application/atom+xml, application/xml, text/xml, */*' },
    });

    if (!atomXml || !/<feed\b/i.test(atomXml)) {
      throw new Error(`Invalid Atom CAP feed from ${this.cfg.feedUrl}`);
    }

    const feedUpdated = parseNzDateTime(xmlTagText(atomXml, 'updated')) ?? ingestedAt;
    const capUrls = extractCapLinks(atomXml, this.cfg.maxEntries ?? 25);

    const capXmls = await mapWithConcurrency(capUrls, 5, async (url) => {
      try {
        const xml = await fetchNzText(url, {
          origin,
          timeoutMs: 15_000,
          allow404: true,
          headers: { Accept: 'application/cap+xml, application/xml, text/xml, */*' },
        });
        return { url, xml };
      } catch {
        return { url, xml: null };
      }
    });

    const dedup = new Map<string, NormalizedOutage>();
    const nowMs = Date.now();
    let latestMs = Date.parse(feedUpdated) || 0;

    for (const { url, xml } of capXmls) {
      if (!xml || !/<alert\b/i.test(xml)) continue;

      const status = xmlTagText(xml, 'status');
      const msgType = xmlTagText(xml, 'msgType');
      if (status && status.toLowerCase() !== 'actual') continue;
      if (msgType && msgType.toLowerCase() === 'cancel') continue;

      const event = xmlTagText(xml, 'event');
      const headline = xmlTagText(xml, 'headline');
      const description = xmlTagText(xml, 'description');
      const areaDesc = xmlTagText(xml, 'areaDesc');
      const sent = parseNzDateTime(xmlTagText(xml, 'sent'));
      const onset = parseNzDateTime(xmlTagText(xml, 'onset'));
      const expires = parseNzDateTime(xmlTagText(xml, 'expires'));
      const etr = extractCapDescriptionEtr(description);
      const causeRaw = extractCapDescriptionCause(description) ?? event;

      if (description && /^cancelled\b/i.test(description)) continue;

      const outageType: OutageType =
        /planned|maintenance|scheduled/i.test(`${event ?? ''} ${headline ?? ''}`)
          ? 'planned'
          : 'unplanned';

      const endCheck = etr ?? expires;
      if (outageType === 'planned' && endCheck && Date.parse(endCheck) < nowMs) {
        continue;
      }

      if (sent) {
        const ms = Date.parse(sent);
        if (ms > latestMs) latestMs = ms;
      }

      const polyTexts = xmlAllTagTexts(xml, 'polygon');
      let polygon: GeoPolygon | null = null;
      let bestLen = 0;
      for (const pt of polyTexts) {
        const parsed = parseCapPolygon(pt);
        if (parsed && parsed.coordinates[0].length > bestLen) {
          polygon = parsed;
          bestLen = parsed.coordinates[0].length;
        }
      }

      const centroid = nzPolygonCentroid(polygon);
      const localityLookup = lookupNzLocalityGeo(
        `${areaDesc ?? ''} ${headline ?? ''}`,
        this.cfg.fallbackCenter
      );
      const location = centroid ?? localityLookup.location;

      const identifier = xmlTagText(xml, 'identifier');
      const sourceId = identifier ?? stableHash(`${url}|${onset ?? ''}|${areaDesc ?? ''}`);
      if (dedup.has(sourceId)) continue;

      dedup.set(sourceId, {
        id: `${this.meta.utility_id}:${sourceId}`,
        source_outage_id: sourceId,
        utility_id: this.meta.utility_id,
        utility_name: this.meta.utility_name,
        source_platform: this.meta.source_platform,
        country: 'NZ',
        region: 'NZ-ALL',
        municipality: localityLookup.locality ?? this.cfg.defaultMunicipality ?? areaDesc,
        area: areaDesc ?? headline,
        outage_type: outageType,
        customers_affected: null,
        customers_affected_masked: false,
        cause_category: normalizeCause(causeRaw, outageType),
        cause_raw: causeRaw,
        crew_status: 'unknown',
        crew_status_raw: null,
        start_time: onset ?? sent,
        etr,
        source_updated_at: sent ?? feedUpdated,
        ingested_at: ingestedAt,
        location,
        polygon,
      });
    }

    const outages = Array.from(dedup.values());
    return {
      source_updated_at: latestMs > 0 ? new Date(latestMs).toISOString() : ingestedAt,
      customers_served: null,
      customers_affected_reported: null,
      outages_reported: outages.length,
      outages,
    };
  }
}
