# Handoff: Brazil (`BR`) REN 1.137 Expansion — Live Feeds & WAF-Blocked Next Wave

**Project:** DisasterDB / `poweroutagemap.live`
**Target Host:** `ns566073` (`/opt/disasterdb_ETL/poweroutage`)
**Regulatory Driver:** ANEEL Resolução Normativa nº 1.137/2025 (public real-time maps mandatory as of April 28, 2026)

---

## 1. Live & Registered Today (6 Utilities, 5 States, ~34.9M Tracked Customers)

| Utility ID | Name | State | Tracked Customers | Upstream Official Endpoint (Live HTTP 200 JSON) |
| --- | --- | --- | ---: | --- |
| `br-mg-cemig` | CEMIG (Minas Gerais) | `BR-MG` | 9,400,000 | WordPress REST (`cemig.com.br`) + `WARP_PROXY_URL` fallback |
| `br-pr-copel` | Copel (Paraná) | `BR-PR` | 5,100,000 | `https://cdn.copel.com/aneel-informacoes/api/portal/mapa_poligonos_data` (hardened w/ `fetchBrJson` + BRT) |
| `br-sp-enel` | Enel São Paulo | `BR-SP` | ~8,833,644 (live) | `https://www.enel.com.br/bin/enel/servlet/ocorrencias?site=pt-saopaulo` + IBGE v3 polygons |
| `br-rj-enel` | Enel Rio | `BR-RJ` | ~3,110,721 (live) | `https://www.enel.com.br/bin/enel/servlet/ocorrencias?site=pt` + IBGE v3 polygons |
| `br-ce-enel` | Enel Ceará | `BR-CE` | ~4,287,226 (live) | `https://www.enel.com.br/bin/enel/servlet/ocorrencias?site=pt-ceara` + IBGE v3 polygons |
| `br-rj-light` | Light (Rio de Janeiro) | `BR-RJ` | ~4,186,250 (live) | `https://mapa-ocorrencias.light.com.br/chi/totalizador/estado/RJ` & `/chi/ocorrencias/municipio` + IBGE v3 polygons |

IBGE municipality polygons and centroids (`servicodados.ibge.gov.br/api/v1/localidades/...` and `api/v3/malhas/...`) are automatically cached for 30 days in `.cache/ibge-municipios-<uf>.json` by `etl/utils/brazil.ts`.

---

## 2. Critical WireGuard `br` Netns Check on `ns566073` (for WAF-Gated Portals)

Per `deploy/PROXY_EGRESS.md`, `WARP_PROXY_URL="socks5h://10.200.1.2:1080"` routes through the `br` network namespace (`/etc/wireguard/privado-gru.conf`, endpoint `91.148.248.48:51820`), which was previously noted as exiting in Amsterdam (`NL`) rather than São Paulo (`BR`).

- **CEMIG, Copel, Enel SP/RJ/CE, and Light RJ** all work without requiring a `BR` exit IP (CEMIG only blocks OVH ASNs).
- **Useall EnergyView co-ops, Equatorial Energia, and Celesc** returned geo-WAF blocks or connection drops from non-BR IPs during live probing (Dec 25, 2026) and are **not registered** in `etl/registry/international.ts` yet so `ns566073` stays 100% green.

Verify the `br` netns exit country on `ns566073`:

```bash
curl -4 -sS --max-time 10 --proxy socks5h://10.200.1.2:1080 https://ipinfo.io/json
```

If `"country"` is `"NL"` instead of `"BR"`:
1. Either refresh `/etc/wireguard/privado-gru.conf` to a true São Paulo (`BR`) WireGuard peer, **or**
2. Stand up a dedicated `br2` netns (`10.200.3.2:1080`) with a Brazilian exit IP and set `BRAZIL_EGRESS_PROXY_URL="socks5h://10.200.3.2:1080"` in `.env` (leaving `WARP_PROXY_URL` untouched so CEMIG cannot regress). `etl/utils/brazil.ts` automatically prefers `BRAZIL_EGRESS_PROXY_URL` when set.

---

## 3. Discovered WAF-Gated Portals (Ready to Enable Once Tested via True BR Egress)

### A. Useall EnergyView Electric Cooperatives (`UseallEnergyViewAdapter` already in `etl/adapters/br-useall-energyview.ts`)

Probing the co-op homepages returned **7 verified `energyview.useallcloud.com.br` tenant UUIDs**, all currently returning Cloudflare `403` from non-BR IPs:

| Proposed Utility ID | Cooperative | State | Est. UCs | Discovered EnergyView Portal URL |
| --- | --- | --- | ---: | --- |
| `br-sc-cergral` | CERGRAL (Gravatal) | `BR-SC` | 13,200 | `https://energyview.useallcloud.com.br/bbabcc3d-2d9a-4ec9-846b-0e08c912442a` |
| `br-sc-dcelt` | DCELT Energia (Xanxerê) | `BR-SC` | 36,000 | `https://energyview.useallcloud.com.br/02b9c410-3c0e-4499-943f-d3007b2558cc` |
| `br-sc-coorsel` | COORSEL (Treze de Maio) | `BR-SC` | 9,950 | `https://energyview.useallcloud.com.br/d04705bd-6f43-4ff1-a52c-557ff3c57712` |
| `br-sc-cooperalianca` | COOPERALIANÇA (Içara) | `BR-SC` | 44,000 | `https://energyview.useallcloud.com.br/0f886f2c-e7f9-4758-a419-4d3b1bf1fa94` |
| `br-rs-ceriluz` | CERILUZ (Ijuí) | `BR-RS` | 18,500 | `https://energyview.useallcloud.com.br/250ecc92-fe5a-4318-bdeb-4f9b483cd93c` |
| `br-rs-cerfox` | CERFOX (Fontoura Xavier) | `BR-RS` | 20,500 | `https://energyview.useallcloud.com.br/4dbdf924-f46f-4994-b982-9d78858e0f63` |
| `br-sp-ceripa` | CERIPA (Itaí) | `BR-SP` | 16,000 | `https://energyview.useallcloud.com.br/8b3226e7-c2f0-4b18-8ec9-97f2990c1f5f` |

*(Other co-ops probed: `cegero.com.br` no link found on root, `cermoful.com.br` 403, `creluz.com.br` 403, `celetro.com.br` connection error.)*

Test from `ns566073` via a BR egress proxy:
```bash
curl -sS -I --max-time 15 --proxy "$BRAZIL_EGRESS_PROXY_URL" \
  "https://energyview.useallcloud.com.br/bbabcc3d-2d9a-4ec9-846b-0e08c912442a"
```

### B. Equatorial Energia (7 States — ~14.2M Customers)

All 7 portals (`ceee`, `go`, `pa`, `ma`, `pi`, `al`, `ap` + `.equatorialenergia.com.br/monitoramento-de-interrupcoes/`) returned Imperva/Incapsula `403` from non-BR IPs. Once tested through a true BR egress IP (or browser capture of the GMZ/Veltriz BFF `ocorrencias?estado=UF` URL), one unified adapter covers all 7 states.

### C. Celesc (`BR-SC` — ~3.55M Customers)

`https://celgeoweb.celesc.com.br/` timed out and `https://www.celesc.com.br/falta-de-energia` returned TLS reset (curl exit 35) from non-BR IPs. Re-test via `BRAZIL_EGRESS_PROXY_URL`.

---

## 4. Smoke Test Command on `ns566073`

```bash
cd /opt/disasterdb_ETL/poweroutage && git pull --ff-only
npx tsx etl/run.ts --country=BR --out=/tmp/etl-br-smoke --format=json,geojson
ls -lh .cache/ibge-municipios-*.json /tmp/etl-br-smoke/
rm -rf /tmp/etl-br-smoke
sudo systemctl restart poweroutage-etl
```
