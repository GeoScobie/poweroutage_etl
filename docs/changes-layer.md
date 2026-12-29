# Power outage change layers (PMTiles)

Two PMTiles archives are rebuilt in full on every ETL cycle and published to Bunny Storage under `poweroutage/`:

| File | Layer | Content |
| --- | --- | --- |
| `changes-24h.pmtiles` | `changes` | New-outage and restoration events from the last 24 hours |
| `outages-latest.pmtiles` | `outages` | Current outage points, one feature per reported outage |

Both are PMTiles v3, MVT tiles, gzip compressed, zoom 0-12.

## changes-24h.pmtiles

- **Source:** `changes-24h.json` (the schema is unchanged except for the additive `utility_ids` field). Each event is a change in customers out for one county/municipality/area (`level: "county"`) or one region (`level: "region"`) between consecutive cycles. `delta > 0` is `type: "new"`, `delta < 0` is `type: "restored"`.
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
| `utility_ids` | string | Comma-separated `utility_id` values with no spaces, e.g. `us-ca-pge,us-ca-sce`. MVT cannot store arrays. Decode with `value ? value.split(",") : []`. Always present; an empty string means unknown. |
| `location_precision` | string | `area`, `area_cached`, `geocoded`, `region` |

Events are tracked at county/area and region level, not per utility, so there is no single `utility_id`; `utility_ids` lists the utilities associated with the area. Region events overlap the county events inside the same region; filter on `level` to avoid showing both.

### Utility IDs on change events

Every event in `changes-24h.json` has `utility_ids`: an array of unique strings matching `utility_id` in `outages-latest.json` and `outages-summary.json` `by_utility`. The same ids are stored on the event in the local change log and in `changes-archive/*.json`, and the stamped v2 change shards copy them along with the event.

- **County/area events:** the utilities listed for that area in `by_county`, captured as ids directly by the pipeline. An event combines the area's utilities in the current cycle and the immediately previous cycle, so a utility whose outage fully restored is still named even if another utility remains in the area.
- **Region events:** the union, across the current and immediately previous cycle, of utilities reporting active outages in that region, including utilities whose outages extend into a region other than their home region. If neither cycle has active outages there, all utilities reporting in the region are used, followed by the last remembered list.
- **Restored areas:** utility attribution is kept in `output/.state/change-utilities.json`, separate from the centroid index. This local index remembers the last utilities seen for every area and region for 30 days, so an area that disappears after full restoration still gets its ids.
- **Stable history:** ids are saved when the event is created and are not rewritten by later cycles.
- **Events recorded before this field existed** are backfilled once from the current area, or from the remembered area. If a county/area cannot be resolved and its region has exactly one reporting utility, that utility is used. Otherwise the value is `[]` (JSON) or `""` (PMTiles).
- **Pepco:** District of Columbia uses `us-dc-pepco` and Maryland uses `us-md-pepco`, matching the separate rows in `outages-summary.json` `by_utility`. Individual District of Columbia records in `outages-latest.json` still carry `us-md-pepco` with `region: "US-DC"`.
- These ids identify the utilities associated with the area; they do not split the event's `delta` between utilities. Do not pair `utility_ids` with the existing `utilities` names by array position: `utilities` still describes the county's current summary and may be absent after restoration.
- To filter a tile for one utility, split the string or test the padded value: `(",".concat(utility_ids, ",")).includes("," + id + ",")`. Avoid plain substring matching, because one id can be a prefix of another.

## Change rollups

Every cycle writes `changes-1h-rollup.json` and `changes-24h-rollup.json` with the same shape, published to Bunny Storage as `poweroutage/changes-1h-rollup.json` and `poweroutage/changes-24h-rollup.json`. Both files are written even when the window is empty.

| Field | Meaning |
| --- | --- |
| `generated_at` | ISO time of this cycle |
| `window_hours` | `1` or `24`. Rolling window ending at `generated_at`; events exactly at the start are included |
| `by_region` | `[{ region, country, newly_out, restored, net }]`, from region-level events only |
| `by_county` | `[{ id, name, region, country, newly_out, restored, net }]`, from county-level events only |
| `by_utility` | `[{ utility_id, utility_name, newly_out, restored, net }]`, from the per-utility snapshot-delta tracker described below |
| `by_utility_method` | `"utility_snapshot_deltas"` |
| `by_utility_since` | Start of per-utility tracking |

The three `by_utility*` fields are omitted only if utility tracking fails in that cycle, as before. The CDN bypasses caching for JSON, so `changes-1h-rollup.json` is uploaded without a purge.

## Live outage area ids

Each record in `outages-latest.json` (`outages[]`), `outages-latest.ndjson`, `outages-latest.geojson` (feature properties) and `outages-latest.pmtiles` (layer `outages`) has an optional string `area_id`. In `outages-latest.csv`, `area_id` is the last column and is empty when unknown; in the other formats it is omitted when unknown. The value always equals an existing `by_county[].id`, which is also the `id` of county change events in `changes-24h.json`, `changes-24h.pmtiles` and both rollups. Example: `US:US-CA:altadena`.

The id is built with the same function used for the summaries (`etl/utils/countyIds.ts`): `<country>:<region>:<normalized name>`.

- For most utilities, `municipality` determines the id. If there is no municipality, `area` is used only when it names an existing area.
- Some utilities (for example Kubra) publish their own county tables, while individual outages name streets or towns. These outages are linked to that utility's table for the same country and region: by an exact normalized name (`municipality`, `area`, `metadata.county`, `census_division`), then by the outage point falling inside exactly one reported county polygon, then to the only area that utility reports in that region (for example `US:US-VA:va`). Otherwise an exact name match against another existing area in the same region is used.
- No nearest-point matching is used. If nothing matches, `area_id` is left unset.
- Region-level change events use the existing `region` field, so no separate `region_id` is published.
- These ids are not the OSM ids in `areas-boundaries.pmtiles`; see `docs/areas-layer.md` for that layer.

### Per-utility change rollups

`changes-1h-rollup.json`, `changes-24h-rollup.json` and `changes-7d-rollup.json` each add:

| Field | Type | Meaning |
| --- | --- | --- |
| `by_utility` | array | One object per utility with at least one change in the rolling 1-hour, 24-hour or 7-day window: `{ utility_id: string, utility_name: string, newly_out: number, restored: number, net: number }`. Sorted by absolute `net`, largest first. Utilities without changes in the window are omitted. |
| `by_utility_method` | string | Always `"utility_snapshot_deltas"`. |
| `by_utility_since` | string | ISO time when per-utility tracking began (or the start of the shard history used to bootstrap it). If this is later than the start of the window, the rollup covers only part of the window. |

Each cycle compares every utility's `by_utility[].customers_out` with that utility's last successful value, persisted in `output/.state/change-utilities.json`. Increases add to `newly_out`, decreases add their absolute value to `restored`, and `net = newly_out - restored`. These are customer counts. Values are not divided among the utilities of an area event.

Every nonzero utility change is counted, whereas county and region events are only emitted at 25 and 50 customers respectively, so these totals do not have to equal the geographic rollups. Newly onboarded utilities start with a baseline and create no change. A utility whose fetch fails (`status: "error"`) keeps its last successful value until it reports again. Child utilities of ODIN and CalOES that disappear while their parent feed succeeds are counted as restored to zero; when such a child reappears, its customers are counted from zero. Utilities merely absent because of a filtered run are not counted as restored.

On the first run after deployment, the tracker reads (without modifying) the existing `.state/shards-utility-history.json`, if present, to populate earlier per-utility changes. Otherwise per-utility history starts empty and fills over the following cycles.

### Rendering notes for the app

- Source layer name is `changes` (it used to be `outages`, with the change type hidden in `utility_name`).
- Suggested style: circles coloured by `type` (for example red for `new`, green for `restored`), radius by `abs_delta`, opacity decreasing with `age_minutes`.
- Several events can share one centroid (the same area changing in different cycles). Use `ts`/`age_minutes` for a time filter or animation.

## outages-latest.pmtiles

- Layer `outages`, zoom 0-12, rebuilt every cycle by `etl/sinks/pmtiles.ts`.
- Properties: `id`, `utility_id`, `utility_name`, `country`, `region`, `customers_affected`, `outage_type`, `cause_category`, `start_time`, and `area_id` (when known).
- Until this fix, the changes writer called `writePmtiles()` for the synthetic change points, which overwrote `outages-latest.pmtiles`. On 2026-12-29 the two CDN files were byte-identical and both held change events. The changes writer now builds its own archive.

## CDN freshness

Bunny caches non-JSON files for 30 days by default. When CDN purge is configured (`BUNNY_API_KEY` or `BUNNY_ACCOUNT_API_KEY`, plus `BUNNY_CDN_HOSTNAME`), the publisher purges every non-JSON file by URL after each run. See `docs/bunny-edge-rules.md`.
