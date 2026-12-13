# Global Power Outage ETL — Deployment & Operations Handoff

**Project:** DisasterDB / `poweroutagemap.live`  
**Target Server:** `ns566073`  
**Target Directory:** `/opt/disasterdb_ETL/poweroutage`  
**Systemd Service:** `poweroutage-etl` (5-minute polling cycle, matching `alerts-etl`)  
**GitHub Repo:** `https://github.com/GeoScobie/poweroutage` *(push from this workspace via Step 1 below)*

---

## 1. Current Coverage & Capabilities

- **68 live global utilities (0 errors, ~10s full run, ~176.5M customers tracked)** across **10 countries**:
  - **Canada (16 utilities, 10/10 provinces):** BC Hydro, FortisBC, ENMAX, EPCOR, FortisAlberta, SaskPower, Manitoba Hydro, Hydro One, Toronto Hydro, Hydro Ottawa, Alectra, Hydro-Québec, NB Power, Nova Scotia Power, Maritime Electric, Newfoundland Power.
  - **United States (34 utilities across 26 states + PR & USVI):** California Statewide (PG&E, SCE, SDG&E, SMUD, LADWP), Oncor, AEP Texas, CPS Energy, Austin Energy, Con Edison, Central Hudson, PSEG Long Island, Eversource (MA/CT/NH), PSE&G, JCP&L, FirstEnergy PA/OH, Rhode Island Energy, Consumers Energy (MI), Dominion Energy, Georgia Power, Alabama Power, Mississippi Power, Appalachian Power, Indiana Michigan Power, AEP Ohio, LG&E/KU, Kentucky Power, Evergy, Ameren, PSO Oklahoma, OG&E, SWEPCO, OUC Orlando, Puget Sound Energy, Hawaiian Electric (HECO), LUMA Energy (PR), VIWAPA (USVI).
  - **Europe (5 feeds):** UK Power Networks, National Grid Electricity Distribution (UK), ESB Networks (Ireland), Liander (Netherlands), Monitor OSD Polska (PGE/TAURON/ENERGA/ENEA/Stoen).
  - **Oceania (4 feeds):** Energex (QLD), CitiPower & Powercor (VIC), AusNet Services (VIC), Western Power (WA).
  - **South America (2 feeds):** CEMIG (Minas Gerais, Brazil), Edesur via ENRE (Buenos Aires / AMBA, Argentina).
  - **Japan (7 open + 3 proxy-enabled = 10/10 regional T&D utilities):**
    - Open globally: Hokkaido (HEPCO), Tohoku, Hokuriku (Rikuden), Kansai (KEPCO), Chugoku (Energia), Shikoku (Yonden — native TopoJSON polygons), Kyushu (Kyuden).
    - Auto-enabled when `JAPAN_EGRESS_PROXY_URL` is set: **TEPCO Power Grid (Tokyo/Kanto)**, **Chubu Electric Power Grid**, **Okinawa Electric Power (Okiden)** (~84.25M Japan customers total; **71 utilities / ~216.8M customers globally**).
- **Resilience built in (mirroring `global_alerts`):**
  - **Atomic output writes:** writes to `.tmp` then atomically `rename()`s `output/outages-latest.{json,geojson,ndjson,csv}` so downstream readers never see partial files.
  - **30-minute per-utility carry-forward:** caches each utility's last-known-good snapshot under `output/.last-good/<utility_id>.json` and carries it forward (`status: "partial"`) on transient timeouts/errors instead of zeroing out a utility for a cycle.
  - **Overlap protection & structured logs:** skips overlapping ticks and logs a single-line `[etl] cycle=... publish=ok ...` summary every 5 minutes for `journalctl`.

---

## 2. Step 1 — Push This Codebase to GitHub

This AI Studio sandbox does not have a live GitHub remote attached yet. Publish the workspace to `GeoScobie/poweroutage` using **either** option:

### Option A — One-Click Export in AI Studio
Use the **Save to GitHub** button in AI Studio and select/create `GeoScobie/poweroutage` (branch `main`).

### Option B — Local Git Push (after downloading/exporting the workspace)
```bash
git init -b main
git add .
git commit -m "Initial global power outage ETL (68 live utilities + Japan egress proxy)"
git remote add origin git@github.com:GeoScobie/poweroutage.git
git push -u origin main
```

---

## 3. Step 2 — First-Time Deploy on `ns566073`

SSH into `ns566073` and run:

```bash
# 1. Clone repo into /opt/disasterdb_ETL/poweroutage (same layout as global_alerts)
sudo mkdir -p /opt/disasterdb_ETL
sudo chown "$USER:$USER" /opt/disasterdb_ETL
cd /opt/disasterdb_ETL
git clone https://github.com/GeoScobie/poweroutage.git
cd /opt/disasterdb_ETL/poweroutage

# 2. Install dependencies (Node 20+ required)
npm install

# 3. Create .env (optional: add JAPAN_EGRESS_PROXY_URL to unlock TEPCO, Chubu, Okinawa)
cp .env.example .env
# nano .env
#   JAPAN_EGRESS_PROXY_URL="http://user:pass@your-jp-proxy:8080"

# 4. Run one live dry run to verify 0 errors & output files
npx tsx etl/run.ts --out=/opt/disasterdb_ETL/poweroutage/output --format=json,geojson,ndjson,csv
ls -lh output/outages-latest.*
```

### Choose Your 5-Minute Scheduler (Recommended: `systemd` daemon, identical to `alerts-etl`)

#### Option 1 (Recommended) — `systemd` 5-minute daemon (`poweroutage-etl.service`)
```bash
sudo cp /opt/disasterdb_ETL/poweroutage/deploy/poweroutage-etl.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now poweroutage-etl
journalctl -u poweroutage-etl -f | grep '\[etl\]'
```
You should see a `[etl] cycle=... publish=ok utilities=68/68 ...` (or `71/71` with Japan proxy) line every 5 minutes.

#### Option 2 — `systemd` 5-minute timer (oneshot per run)
```bash
sudo cp /opt/disasterdb_ETL/poweroutage/deploy/poweroutage-etl-oneshot.service /etc/systemd/system/
sudo cp /opt/disasterdb_ETL/poweroutage/deploy/poweroutage-etl.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now poweroutage-etl.timer
systemctl list-timers poweroutage-etl.timer
```

#### Option 3 — Classic `crontab` (5-minute cron with `flock` overlap guard)
```cron
*/5 * * * * flock -n /tmp/poweroutage-etl.lock bash -lc 'cd /opt/disasterdb_ETL/poweroutage && npx tsx etl/run.ts --out=/opt/disasterdb_ETL/poweroutage/output --format=json,geojson,ndjson,csv >> /var/log/poweroutage-etl.log 2>&1'
```

---

## 4. Step 3 — Routine Deployments (Same Workflow as `global_alerts`)

Whenever a PR is merged to `main` on `GeoScobie/poweroutage`:

```bash
cd /opt/disasterdb_ETL/poweroutage
git pull --ff-only
npm install
sudo systemctl restart poweroutage-etl
journalctl -u poweroutage-etl -n 50 --no-pager
```

---

## 5. Output Artifacts & Useful Checks

| File | Purpose |
| --- | --- |
| `output/outages-latest.json` | Canonical `ConsolidatedFeed` (totals, `by_region`, `by_county`, `by_utility`, `outages`) |
| `output/outages-latest.geojson` | RFC 7946 `FeatureCollection` (points + polygons for EarthMap / GIS) |
| `output/outages-latest.ndjson` | Line-delimited incidents for streaming / warehouse loads |
| `output/outages-latest.csv` | Flat tabular export |
| `output/.last-good/*.json` | 30-minute per-utility carry-forward cache |

```bash
# Watch 5-minute cycle summaries
journalctl -u poweroutage-etl -f | grep '\[etl\]'

# Check any degraded or carried-forward utilities in the last 30 minutes
journalctl -u poweroutage-etl --since "30 minutes ago" | grep -iE '\[ERR\]|\[CF \]|failed|timeout'

# Test Japan coverage (add --jp-proxy=... to test TEPCO/Chubu/Okinawa)
npx tsx etl/run.ts --country=JP --coverage
```

---

## 6. Japan Egress Proxy (Cloudflare WARP vs. Tokyo Exit)

TEPCO (`AkamaiGHost`), Chubu (`Azure Front Door`), and Okinawa (`Imperva/Incapsula`) enforce **edge IP geo-blocks (HTTP 403)** regardless of `Accept-Language: ja`. The ETL already routes those three adapters via `libcurl` when `JAPAN_EGRESS_PROXY_URL` is set.

### Wiring Cloudflare WARP (Local SOCKS5 Proxy — 1 line in `.env`)
On `ns566073`, run WARP in **proxy-only mode** so it does not touch server routing or SSH:
```bash
# Install cloudflare-warp, then run in local SOCKS5 proxy mode:
warp-cli registration new
warp-cli mode proxy
warp-cli proxy port 40000
warp-cli connect

# Verify exit IP/colo:
curl --proxy socks5h://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace
```
Then set in `/opt/disasterdb_ETL/poweroutage/.env`:
```env
JAPAN_EGRESS_PROXY_URL="socks5h://127.0.0.1:40000"
```
And test immediately:
```bash
npx tsx etl/run.ts --country=JP --jp-proxy=socks5h://127.0.0.1:40000 --format=json
```

> **Important WARP caveat:** Free/standard Cloudflare WARP automatically exits at the **nearest Cloudflare PoP** (no country selector). If `ns566073` is in North America or Europe, WARP changes your ASN from datacenter to Cloudflare, but your exit IP will still be non-Japanese — which means strict Japan-only geo-blocks (TEPCO / Chubu / Okinawa) will still return `403`.

### Guaranteed Japan Exit Options (Drop-In with the Same Env Var)
Use any Tokyo exit exposing HTTP or SOCKS5 and point `JAPAN_EGRESS_PROXY_URL` at it:
1. **Docker `gluetun` + WireGuard/VPN (Japan / Tokyo server):** exposes `http://127.0.0.1:8888` or `socks5h://127.0.0.1:1080` locally on `ns566073`.
2. **Tiny Tokyo VPS (~$3–5/mo) + `autossh -D 127.0.0.1:1080`:** set `JAPAN_EGRESS_PROXY_URL="socks5h://127.0.0.1:1080"`.
3. **Commercial Japan residential/ISP proxy:** set `JAPAN_EGRESS_PROXY_URL="http://user:pass@jp-proxy:port"`.

