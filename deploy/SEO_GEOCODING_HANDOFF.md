# SEO Handoff: Geocoding Enrichment & Municipality Pages

## Summary
The power outage ETL now enriches outages with municipality names using the internal DisasterDB reverse geocoder. This runs globally on every cycle for any outage that has a coordinate but no municipality. The enriched data feeds the existing `by_county` and `by_region` rollups, which are ready to power per-municipality pages.

## What the Geocoder Does
- Endpoint: `https://geocode.disasterdb.com/reverse?lat=...&lon=...`
- Runs after deduplication, before summaries are built
- Only fills missing `municipality` (does not override source-provided names)
- Soft-fails (never breaks the ETL)
- Sets `geocode_source: 'disasterdb'`

### Fields added / improved on NormalizedOutage
- `municipality` (city/town name)
- `municipality_id` (OSM id)
- `municipality_type`
- `census_division`
- `geocode_source`

## Existing Rollups (already produced every cycle)
File: `outages-summary.json` (and full feed)

### by_county (includes municipalities)
```json
{
  "id": "US:CA:los-angeles",
  "country": "US",
  "region": "CA",
  "name": "Los Angeles",
  "area_type": "municipality",
  "outages_count": 12,
  "customers_affected": 3400,
  "percent_out": 1.2,
  "utilities": ["SCE"],
  "location": { "lat": 34.05, "lng": -118.24 }
}
```

### by_region
Province/state level totals.

### by_utility
Per-utility breakdown.

## Recommended Page Structure for SEO

### Dynamic or static municipality pages
Route pattern:
```
/us/:state-slug/:municipality-slug
```
Example: `/us/ca/los-angeles`

Lookup key: `US:CA:los-angeles` (from `by_county.id`)

### Page content ideas
- Title: "Power Outages in {Municipality}, {State} — Live Map & Stats"
- Current customers out / outage count / % out
- Utilities serving the area
- Mini map (filter outages or use changes-24h.pmtiles)
- Recent changes (new vs restored in last 24h)
- Link to parent state/region page

### Data sources for pages
- `outages-summary.json` → `by_county` (lightweight, perfect for lists and cards)
- `outages-latest.geojson` or `outages-latest.pmtiles` → points for the map
- `changes-24h.pmtiles` → recent new/restored events

## Coverage Notes
- Enrichment is global, but density depends on source coordinates.
- US municipal utilities and some Kubra feeds already provide municipality names; the geocoder fills the gaps.
- Once the geocoder is running on the production ETL, municipality-level entries in `by_county` will increase.

## Next Steps for SEO / Frontend
1. Confirm geocoder is active on the running ETL (look for enrichment logs).
2. Build a generator or dynamic route that consumes `by_county` where `country === "US"` and `area_type === "municipality"`.
3. Use the deterministic `id` for stable URLs.
4. Optionally add a sitemap entry for each municipality page.

## Files of Interest
- `etl/utils/geocode-canada.ts` — reverse geocoder (global)
- `etl/pipeline.ts` — enrichment call site
- `etl/types.ts` — CountyAreaSummary / NormalizedOutage
- `outages-summary.json` — primary data source for pages
- `changes-24h.pmtiles` — recent change layer

Last updated: 2026-12-16
