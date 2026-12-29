# Power outage change layers (PMTiles)

Two PMTiles archives are rebuilt in full on every ETL cycle and published to Bunny Storage under `poweroutage/`:

| File | Layer | Content |
| --- | --- | --- |
| `changes-24h.pmtiles` | `changes` | New-outage and restoration events from the last 24 hours |
| `outages-latest.pmtiles` | `outages` | Current outage points, one feature per reported outage |

Both are PMTiles v3, MVT tiles, gzip compressed, zoom 0-12.

## changes-24h.pmtiles

- **Source:** `changes-24h.json` (its schema is unchanged). Each event is a change in customers out for one county/municipality/area (`level: "county"`) or one region (`level: "region"`) between consecutive cycles. `delta > 0` is `type: "new"`, `delta < 0` is `type: "restored"`.
- **Geometry:** a point at the centroid of the event's county/area or region.
- **Regenerated every cycle**, including when there are no events (a valid empty archive is written).
- **Log line:** `[changes-pmtiles] wrote L/N events located (P%: area=.., cached=.., geocoded=.., region=..; unlocated=..; new geocodes=..) T tiles, B bytes -> .../changes-24h.pmtiles`

### Location resolution

1. The current run's `outages-summary.json` geometry (`by_county[].location`, `by_region[].location`).
2. `output/.state/change-area-centroids.json`, a persisted index of every area/region location seen in earlier runs. Areas disappear from `by_county` once fully restored, so without this index their restoration events would have no location. Entries are kept 30 days after last being seen.
3. Forward geocoding of the area name (plus region name) with the shared DisasterDB Photon geocoder (`DISASTERDB_GEOCODER_URL`, default `https://geocode.disasterdb.com`), accepted only when the country matches and the normalized name matches exactly. Results and misses are cached in the index (misses retried after 7 days). At most `CHANGES_GEOCODE_MAX_PER_RUN` (default 400) lookups per cycle; set `CHANGES_GEOCODE=0` to disable.
4. The region centroid as a last resort, flagged `location_precision: "region"`.

`location_precision` is one of `area` (current summary), `area_cached` (seen in an earlier run), `geocoded`, or `region` (approximate, placed at the region centroid).

### Zoom tiering

Low zooms only carry larger changes, which keeps world and country views light:

| Zoom | Minimum `abs_delta` |
| --- | --- |
| 0-2 | 1000 |
| 3-4 | 250 |
| 5-6 | 100 |
| 7-12 | 0 (all located events) |

The thresholds are also stored in the archive metadata as `zoom_min_abs_delta`.

### Properties (layer `changes`)

| Property | Type | Meaning |
| --- | --- | --- |
| `type` | string | `new` or `restored` |
| `delta` | number | Change in customers out (positive = new, negative = restored) |
| `abs_delta` | number | `abs(delta)`, for sizing circles |
| `customers_out` | number | Customers currently out in that county/area or region. For a county no longer in the summary (fully restored) this is 0. Omitted for a region missing from the summary. |
| `ts` | string | Event time, ISO 8601 UTC |
| `age_minutes` | number | Minutes between the event and this cycle's `generated_at` |
| `level` | string | `county` (includes municipalities/areas) or `region` |
| `id` | string | Area id, e.g. `US:US-CA:altadena`, or region code for region events |
| `name` | string | Area or region name |
| `region` | string | Region code |
| `country` | string | ISO country code |
| `utilities` | string | County events only, when the county is in the current summary: comma-separated utility names serving it |
| `location_precision` | string | `area`, `area_cached`, `geocoded`, `region` |

Events are tracked at county/area and region level, not per utility, so there is no `utility_id`. Region events overlap the county events inside the same region; filter on `level` to avoid showing both.

### Rendering notes for the app

- Source layer name is `changes` (it used to be `outages`, with the change type hidden in `utility_name`).
- Suggested style: circles coloured by `type` (for example red for `new`, green for `restored`), radius by `abs_delta`, opacity decreasing with `age_minutes`.
- Several events can share one centroid (the same area changing in different cycles). Use `ts`/`age_minutes` for a time filter or animation.

## outages-latest.pmtiles

- Layer `outages`, zoom 0-12, rebuilt every cycle by `etl/sinks/pmtiles.ts`.
- Properties: `id`, `utility_id`, `utility_name`, `country`, `region`, `customers_affected`, `outage_type`, `cause_category`, `start_time`.
- Until this fix, the changes writer called `writePmtiles()` for the synthetic change points, which overwrote `outages-latest.pmtiles`. On 2026-12-29 the two CDN files were byte-identical and both held change events. The changes writer now builds its own archive.

## CDN freshness

Bunny caches non-JSON files for 30 days by default. When CDN purge is configured (`BUNNY_API_KEY` or `BUNNY_ACCOUNT_API_KEY`, plus `BUNNY_CDN_HOSTNAME`), the publisher purges every non-JSON file by URL after each run. See `docs/bunny-edge-rules.md`.
