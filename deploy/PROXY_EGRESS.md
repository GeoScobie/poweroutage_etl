# Brazil & Japan Egress Proxies

Setup for every country exit is in [PRIVADO_EXITS.md](PRIVADO_EXITS.md).


CEMIG and three Japanese utilities (TEPCO, Chubu, Okiden) block the server's datacenter IP.
CEMIG returns 403/500 from non-Brazilian ranges; the Japanese portals return 403 from non-Japanese ranges.

The working fix is a pair of isolated WireGuard tunnels, each inside its own network namespace,
with a local `microsocks` listener that the ETL reaches via `socks5h://`.

## Current working values (ns566073)

```bash
JAPAN_EGRESS_PROXY_URL="socks5h://10.200.0.2:1080"
WARP_PROXY_URL="socks5h://10.200.1.2:1080"
```

- `10.200.0.2:1080` → `jp` netns → Privado Tokyo WireGuard → Japanese exit
- `10.200.1.2:1080` → `br` netns → Privado GRU WireGuard → (currently Amsterdam exit, but CEMIG accepts it)

The Japan proxy is required for TEPCO / Chubu / Okiden and is optional for the other seven Japanese utilities.
The Brazil proxy is used as the WARP fallback in `postCemig` when Node `fetch` is blocked.

## .env gotcha

`dotenv` uses the **last** occurrence of a key. Earlier experiments left broken overrides:

```bash
# these were the working lines
JAPAN_EGRESS_PROXY_URL="socks5h://10.200.0.2:1080"
WARP_PROXY_URL="socks5h://10.200.1.2:1080"

# later lines silently overwrote them
JAPAN_EGRESS_PROXY_URL="socks5h://127.0.0.1:1080"
WARP_PROXY_URL="socks5h://127.0.0.1:40000"
```

If Brazil or Japan suddenly disappear after a restart, check for duplicate keys first:

```bash
grep -n 'EGRESS\|WARP' .env
```

Clean and re-add only the working values:

```bash
sed -i '/^JAPAN_EGRESS_PROXY_URL=/d; /^WARP_PROXY_URL=/d' .env
printf '\nJAPAN_EGRESS_PROXY_URL="socks5h://10.200.0.2:1080"\nWARP_PROXY_URL="socks5h://10.200.1.2:1080"\n' >> .env
sudo systemctl restart poweroutage-etl
```

## Netns layout

| Namespace | veth pair          | SOCKS bind     | WireGuard conf              | Purpose          |
|-----------|--------------------|----------------|-----------------------------|------------------|
| `jp`      | `veth-jp` / `veth-jp-ns` | `10.200.0.2:1080` | `/etc/wireguard/privado-tokyo.conf` | Japan egress     |
| `br`      | `veth-br` / `veth-br-ns` | `10.200.1.2:1080` | `/etc/wireguard/privado-gru.conf`   | Brazil fallback  |

Host side of each pair is `10.200.0.1/30` and `10.200.1.1/30`. NAT is on `primary0` (not `eth0`).

## Verify

```bash
# exit country
sudo ip netns exec jp curl -4 -sS --max-time 15 https://ipinfo.io/json
sudo ip netns exec br curl -4 -sS --max-time 15 https://ipinfo.io/json

# through the socks the ETL uses
curl -4 -sS --proxy socks5h://10.200.0.2:1080 https://ipinfo.io/json
curl -4 -sS --proxy socks5h://10.200.1.2:1080 https://ipinfo.io/json

# CEMIG detail (should be 200 and large)
curl -4 -sS -o /dev/null -w '%{http_code} %{size_download}\n' --max-time 30 \
  --proxy socks5h://10.200.1.2:1080 -X POST \
  -A 'Mozilla/5.0' -H 'Accept: application/json' \
  https://www.cemig.com.br/wp-json/api-form-mapa-fornecimento-detail/v1/send-form

# ETL cycle
sudo journalctl -u poweroutage-etl -f | grep -E 'BR-MG|JP-|cycle='
```

Expect `[OK ] BR-MG` with a non-zero outage count and the three geo-blocked Japan utilities
(`JP-KT`, `JP-CB`, `JP-OK`) to succeed when the Japan proxy is up.

## Persistence

The country exits are managed by `privado-exit` and the systemd template `privado-exit@.service`.
After install, `sudo systemctl enable --now privado-exit@jp` (and `@br`, `@us`, and so on) brings an exit back after reboot.
See [PRIVADO_EXITS.md](PRIVADO_EXITS.md). Do not rebuild the namespaces by hand.

The WireGuard configs live at:

- `/etc/wireguard/privado-tokyo.conf` (Privado Tokyo, endpoint `85.12.4.192:51820`)
- `/etc/wireguard/privado-gru.conf` (Privado GRU, endpoint `91.148.248.48:51820`)

DNS inside each netns is overridden via `/etc/netns/<ns>/resolv.conf` (`nameserver 1.1.1.1`).

## CEMIG adapter note

`etl/adapters/cemig.ts` uses the **detail** endpoint, not markers.
The markers route returns HTTP 500 (PHP memory exhaustion at `api-busca-mapa-fornecimento-energia.php:242`).
The detail route returns the full outage list (`dados[]` with `numeroOcorrencia`, `municipio`,
`qtdeUnidadesInterrompidas`, `previsaoRetorno`, etc.).

Summary and municipality GeoJSON calls remain unchanged.

## Australia egress (planned, AU-1)

`poweroutages.jemena.com.au` (Jemena live outage map JSON) is a genuine CloudFront
country geo-restriction: from outside Australia it returns HTTP 403 with the body
"The Amazon CloudFront distribution is configured to block access from your country."
(checked 2026-12-30). An Australian exit is the appropriate route for it, the same way
the `jp` netns serves the geo-blocked Japanese utilities.

Australia uses index 2 (`10.200.2.2:1080`). `AUSTRALIA_EGRESS_PROXY_URL` is accepted as the Australia alias, and `PRIVADO_EXITS_AUTO=1` defaults `EGRESS_PROXY_AU` to that SOCKS address. See [PRIVADO_EXITS.md](PRIVADO_EXITS.md).
`au-jemena` currently reads only Jemena's planned-outages table on `www.jemena.com.au`,
which is reachable without a proxy. Live Jemena faults stay a known gap until the direct
feed's schema is confirmed from a sample saved through an Australian exit.

Subnet plan for `10.200.0.0/16`:

| Namespace | veth pair | SOCKS bind | WireGuard conf | Purpose |
|-----------|-----------|------------|----------------|---------|
| `jp`      | `veth-jp` / `veth-jp-ns` | `10.200.0.2:1080` | `/etc/wireguard/privado-tokyo.conf` | Japan egress |
| `br`      | `veth-br` / `veth-br-ns` | `10.200.1.2:1080` | `/etc/wireguard/privado-gru.conf` | Brazil fallback |
| `au` (planned) | `veth-au` / `veth-au-ns` | `10.200.2.2:1080` | Australian Privado peer (e.g. Sydney) | Australia egress (Jemena live feed) |
| `br2` (reserved) | — | `10.200.3.2:1080` | true Brazilian peer | Reserved in `BRAZIL_EXPANSION_HANDOFF.md` |

`10.200.2.2` is free in the repo docs; `10.200.3.2` is reserved for `br2`. Host side of the
`au` pair would be `10.200.2.1/30`, NAT on `primary0`, DNS `1.1.1.1` via `/etc/netns/au/resolv.conf`.

The other blocked Australian distributors are not country geo-restrictions, so they are not
AU-egress candidates: SA Power Networks returns an Imperva/Incapsula block page, Essential Energy
and Power and Water return Cloudflare managed challenges (`cf-mitigated: challenge`), and
Evoenergy drops the TLS handshake. Horizon Power's faults page returns 200 from outside Australia;
`outages.horizonpower.com.au` fails certificate verification (incomplete chain).
