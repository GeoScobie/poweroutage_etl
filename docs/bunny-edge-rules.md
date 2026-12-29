# Bunny Edge Rules for Power Outage feeds

Manual runbook for Rob. These changes have **not** been applied. Rob reviews and applies them in the Bunny dashboard.

Apply the rules separately to both Pull Zones:

| Pull Zone | ID | Hostname |
| --- | --- | --- |
| GeoColour | 6990603 | geocolour.b-cdn.net |
| WeatherLive | 7144422 | weatherlive.b-cdn.net |

Both zones are shared with other services. Keep every condition scoped to /poweroutage/. Do not change zone-wide cache settings or use broad patterns such as *.json or */*.

Bunny's * wildcard matches any sequence of characters. The leading */ matches the scheme and hostname, including custom hostnames on the same zone. Query strings are ignored by trigger-path matching. See [Trigger Path Setup](https://bunny.net/docs/cdn/edge-rules/trigger-path).

## Create a rule

1. Open the [Bunny dashboard](https://dash.bunny.net), go to **CDN**, and select the Pull Zone. Check its ID and hostname against the table above.
2. Open **Edge Rules** and click **Add Edge Rule**.
3. Enter the description below.
4. Add the action **Override Cache Time** with the value in seconds. This controls CDN edge caching.
5. Add the action **Override Browser Cache Time** with the same value. This controls the browser Cache-Control header. If the dashboard allows only one action per rule, create a second rule with the same condition for the browser action.
6. Click **Add Condition**, choose **Request URL** (shown as URL in some dashboard versions), and use the positive matching operator ("Match any" / matches). Enter the pattern exactly as written. Do not use the pattern: prefix; these are ordinary wildcards.
7. Save and enable the rule.
8. Place these rules above any existing broader cache rules for the same URLs. For the same cache action, the first matching rule wins.
9. Repeat for the other Pull Zone, then purge the affected URLs.

Existing cached objects should be purged after saving so they are immediately refetched with the new settings.

## Rule 1: RSS feed — 300 seconds

Create on **both 6990603 and 7144422**.

| Setting | Value |
| --- | --- |
| Description | Power Outage RSS - 300s |
| Action 1 | **Override Cache Time** = 300 |
| Action 2 | **Override Browser Cache Time** = 300 |
| Condition | Request URL matches |
| Pattern | */poweroutage/feed.xml |

## Rule 2: lightweight shards — 180 seconds (pending PR B)

**Pending PR B.** /poweroutage/v2/ is the planned prefix. Create this rule when PR B is ready, and confirm that PR B publishes its shards under this prefix. The earlier PR B proposal listed other paths (global/, countries/, regions/, utilities/); this rule does not cover those unless PR B moves them under v2/.

Create on **both 6990603 and 7144422**.

| Setting | Value |
| --- | --- |
| Description | Power Outage v2 shards - 180s |
| Action 1 | **Override Cache Time** = 180 |
| Action 2 | **Override Browser Cache Time** = 180 |
| Condition | Request URL matches |
| Pattern | */poweroutage/v2/* |

## Optional rule: other stale mutable files — Rob's decision

Rob can choose whether to add this optional rule. Suggested TTL: **180 seconds**.

| Setting | GeoColour 6990603 | WeatherLive 7144422 |
| --- | --- | --- |
| Description | Power Outage mutable files - 180s | Power Outage mutable files - 180s |
| Action 1 | **Override Cache Time** = 180 | **Override Cache Time** = 180 |
| Action 2 | **Override Browser Cache Time** = 180 | **Override Browser Cache Time** = 180 |
| Pattern 1 | */poweroutage/outages-latest.csv | */poweroutage/outages-summary.json |
| Pattern 2 | */poweroutage/outages-latest.ndjson | */poweroutage/outages-latest.json |
| Pattern 3 | */poweroutage/changes-24h.pmtiles | — |

Use **Request URL** conditions with **Match Any**, so a request matching any one pattern gets the rule. Alternatively create one rule per file. Do not use **Match All**, because no single URL can match several different files.

Observed public headers on December 29, 2026 at about 10:36 AM MT: GeoColour feed.xml, outages-latest.csv, outages-latest.ndjson, and changes-24h.pmtiles returned max-age=2592000. WeatherLive returned HTTP 403 to the read-only header checks made from the development machine; verify WeatherLive separately from a permitted network.

## Purge after saving

Purging a whole Pull Zone affects other services hosted on these shared zones. Use the URL-specific purge instead.

### Dashboard

1. Open [Bunny Purge](https://dash.bunny.net/purge).
2. Select **Purge URL list**.
3. Paste the following URLs, one per line, and submit the purge.

Required RSS URLs:

```text
https://geocolour.b-cdn.net/poweroutage/feed.xml
https://weatherlive.b-cdn.net/poweroutage/feed.xml
```

PR B shards, only after PR B has published them:

```text
https://geocolour.b-cdn.net/poweroutage/v2/*
https://weatherlive.b-cdn.net/poweroutage/v2/*
```

Optional files, only if the optional rule was added:

```text
https://geocolour.b-cdn.net/poweroutage/outages-latest.csv
https://geocolour.b-cdn.net/poweroutage/outages-latest.ndjson
https://geocolour.b-cdn.net/poweroutage/changes-24h.pmtiles
https://weatherlive.b-cdn.net/poweroutage/outages-summary.json
https://weatherlive.b-cdn.net/poweroutage/outages-latest.json
```

Wildcard purges are not supported with Perma-Cache; purge exact file URLs in that case. Certain Vary Cache settings also prevent single-URL purging; check Bunny's purge documentation if a targeted purge fails. Purging the CDN does not clear copies already stored in visitors' browsers.

### Optional API purge

Rob only. Set BUNNY_API_KEY in your own shell to the Bunny account API key. These commands were not executed while preparing this document.

```bash
purge_poweroutage() {
  curl --fail-with-body -sS --request POST \
    --url "https://api.bunny.net/purge?url=$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1")" \
    --header "AccessKey: $BUNNY_API_KEY"
  echo
}

purge_poweroutage 'https://geocolour.b-cdn.net/poweroutage/feed.xml'
purge_poweroutage 'https://weatherlive.b-cdn.net/poweroutage/feed.xml'
```

After PR B publishes shards:

```bash
purge_poweroutage 'https://geocolour.b-cdn.net/poweroutage/v2/*'
purge_poweroutage 'https://weatherlive.b-cdn.net/poweroutage/v2/*'
```

Optional files:

```bash
purge_poweroutage 'https://geocolour.b-cdn.net/poweroutage/outages-latest.csv'
purge_poweroutage 'https://geocolour.b-cdn.net/poweroutage/outages-latest.ndjson'
purge_poweroutage 'https://geocolour.b-cdn.net/poweroutage/changes-24h.pmtiles'
purge_poweroutage 'https://weatherlive.b-cdn.net/poweroutage/outages-summary.json'
purge_poweroutage 'https://weatherlive.b-cdn.net/poweroutage/outages-latest.json'
```

## Verify

Wait about a minute after purging, then run the read-only checks. Check the Cache-Control response header. Also run a check twice to see the second, cached response.

RSS — expect max-age=300:

```bash
curl -sI 'https://geocolour.b-cdn.net/poweroutage/feed.xml'
curl -sI 'https://weatherlive.b-cdn.net/poweroutage/feed.xml'
```

PR B shards — expect max-age=180 after PR B is live. Replace the example filenames with actual published shard paths if they differ. A 404 before PR B is expected and does not verify the rule.

```bash
curl -sI 'https://geocolour.b-cdn.net/poweroutage/v2/global/feed-24h-7d.json'
curl -sI 'https://weatherlive.b-cdn.net/poweroutage/v2/global/feed-24h-7d.json'
```

Optional files — expect max-age=180 if enabled:

```bash
curl -sI 'https://geocolour.b-cdn.net/poweroutage/outages-latest.csv'
curl -sI 'https://geocolour.b-cdn.net/poweroutage/outages-latest.ndjson'
curl -sI 'https://geocolour.b-cdn.net/poweroutage/changes-24h.pmtiles'
curl -sI 'https://weatherlive.b-cdn.net/poweroutage/outages-summary.json'
curl -sI 'https://weatherlive.b-cdn.net/poweroutage/outages-latest.json'
```

To roll back, disable or delete only the corresponding Edge Rule in each Pull Zone, then purge the affected URLs again.

## Automatic purge from the ETL (preferred for non-JSON files)

Since the CDN freshness change, `etl/sinks/bunnyPublish.ts` purges by URL after each run when an account key and a CDN hostname are set:

- Account key: `BUNNY_API_KEY`, or `BUNNY_ACCOUNT_API_KEY` when `BUNNY_API_KEY` is empty.
- `BUNNY_CDN_HOSTNAME` may list several hosts separated by commas, for example `geocolour.b-cdn.net,weatherlive.b-cdn.net`. Each host is purged separately.
- Uploaded `*.json` files are purged right after upload, as before.
- Every non-JSON file present locally (`outages-latest.pmtiles`, `changes-24h.pmtiles`, `outages-latest.geojson`, `outages-latest.ndjson`, `outages-latest.csv`, `feed.xml`) is purged by URL on every run, even when the skip-unchanged checksum cache meant it was not uploaded again. Bunny caches these for 30 days by default.
- If purge is not configured, each run logs one warning: `[bunny] WARNING: CDN purge not configured: ...`. Keys are never logged.

With this in place, the optional 180-second rule for the stale mutable files below is not required for freshness. It remains an option if Rob wants shorter browser caching.

WeatherLive (7144422) returned HTTP 403 to header checks from the development machine on December 29, 2026, so its freshness has to be checked from a permitted network. Adding `weatherlive.b-cdn.net` to `BUNNY_CDN_HOSTNAME` only purges that host; it does not change any pull zone setting.

## References

Bunny documentation checked December 29, 2026:

- [Edge Rules](https://docs.bunny.net/cdn/edge-rules)
- [Custom Cache Time](https://docs.bunny.net/cdn/edge-rules/custom-cache-time)
- [Trigger Path Setup](https://bunny.net/docs/cdn/edge-rules/trigger-path)
- [Rule Ordering](https://bunny.net/docs/cdn/edge-rules/ordering)
- [Purge Cache](https://docs.bunny.net/cdn/purge-cache)
- [Purge URL API](https://docs.bunny.net/api-reference/core/purge/purge-url)
