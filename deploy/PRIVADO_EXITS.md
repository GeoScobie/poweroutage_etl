# Privado country exits

One WireGuard exit per country. Each country is a netns named `<cc>` with microsocks on `10.200.<N>.2:1080`.
`jp` (index 0) and `br` (index 1) are left alone unless you pass `--force`.

Lighter option, no namespace: Privado authenticated SOCKS5, for example `socks5h://USER:PASS@syd.socks.privado.io:1080`. Put that URL in `EGRESS_PROXY_AU` or `EGRESS_PROXY_US`. The ETL redacts `user:pass` in errors.

## Install

```bash
cd /opt/disasterdb_ETL/poweroutage && git pull --ff-only
sudo install -m 755 deploy/privado/privado-exit /usr/local/sbin/privado-exit
sudo install -m 644 deploy/privado/privado-exit@.service /etc/systemd/system/privado-exit@.service
sudo systemctl daemon-reload
```

## US exit

Download a Privado WireGuard config for the United States and upload it to `~/privado-us.conf`.

```bash
sudo privado-exit up us ~/privado-us.conf
sudo systemctl enable --now privado-exit@us
sudo privado-exit status us
curl -4 -sS --max-time 15 --proxy socks5h://10.200.4.2:1080 https://ipinfo.io/json
```

```bash
cd /opt/disasterdb_ETL/poweroutage
sed -i '/^EGRESS_PROXY_US=/d; /^MILSOFT_EGRESS=/d' .env
printf '\nEGRESS_PROXY_US="socks5h://10.200.4.2:1080"\nMILSOFT_EGRESS=US\n' >> .env
sudo systemctl restart poweroutage-etl
```

`MILSOFT_EGRESS=US` sends every Milsoft feed through the US exit. Leave it unset to keep Milsoft direct.
One feed: set `egress: 'US'` on that registry entry, or `EGRESS_FEEDS=US:us-wi-polkburnett,us-in-ninestar`.
If `EGRESS_PROXY_US` is missing, the feed fetches directly and logs `EGRESS_PROXY_US is not set`.

Other countries: `sudo privado-exit up ca ~/privado-ca.conf` then `EGRESS_PROXY_CA=socks5h://10.200.5.2:1080`.

## Off, status, rollback

```bash
sudo privado-exit status
sudo privado-exit list
sudo systemctl disable --now privado-exit@us
sudo privado-exit down us
sed -i '/^EGRESS_PROXY_US=/d; /^MILSOFT_EGRESS=/d' /opt/disasterdb_ETL/poweroutage/.env
sudo systemctl restart poweroutage-etl
```

Preview without changing the host: `sudo privado-exit --dry-run up us ~/privado-us.conf`.

## Indices

| cc | index | SOCKS |
|----|-------|-------|
| jp | 0 | 10.200.0.2:1080 |
| br | 1 | 10.200.1.2:1080 |
| au | 2 | 10.200.2.2:1080 |
| br2 | 3 | 10.200.3.2:1080 |
| us | 4 | 10.200.4.2:1080 |
| ca | 5 | 10.200.5.2:1080 |
| gb | 6 | 10.200.6.2:1080 |
| de | 7 | 10.200.7.2:1080 |
| nz | 8 | 10.200.8.2:1080 |
| fr | 9 | 10.200.9.2:1080 |
| se | 10 | 10.200.10.2:1080 |
| fi | 11 | 10.200.11.2:1080 |

Other countries take the next free index from 28.
