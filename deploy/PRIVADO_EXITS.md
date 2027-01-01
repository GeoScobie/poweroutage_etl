# Privado country exits

One handoff for every country that has power-outage feeds. Each country is a network namespace with microsocks on `10.200.<N>.2:1080`. The index `N` is fixed, and each `/30` is `10.200.N.0/30` (host `10.200.N.1`, namespace `10.200.N.2`).

`jp` and `br` are protected. `up-all` restores them from the uploaded file or from the existing `/etc/wireguard/privado-tokyo.conf` and `/etc/wireguard/privado-gru.conf`. A manual `up jp` or `down br` still needs `--force`.

The older Japan/Brazil notes are in `deploy/PROXY_EGRESS.md`. Use this file for setup.

## Countries

Feed counts are registered adapters. Japan is 10 when `JAPAN_EGRESS_PROXY_URL` is set, otherwise 7. Austria, Belgium, and Lithuania are in the coverage report but have no feeds, so they are not listed.

Pick the nearest server that the Privado dashboard actually offers.

| Country | Code | Feeds | Index | SOCKS | Config file | Suggested Privado city |
|---|---|---:|---:|---|---|---|
| Japan | jp | 10 | 0 | 10.200.0.2:1080 | privado-jp.conf (existing: privado-tokyo.conf) | Tokyo |
| Brazil | br | 6 | 1 | 10.200.1.2:1080 | privado-br.conf (existing: privado-gru.conf) | Sao Paulo |
| Australia | au | 10 | 2 | 10.200.2.2:1080 | privado-au.conf | Sydney |
| Brazil reserved | br2 | — | 3 | 10.200.3.2:1080 | privado-br2.conf | Sao Paulo |
| United States | us | 949 | 4 | 10.200.4.2:1080 | privado-us.conf | Dallas |
| Canada | ca | 31 | 5 | 10.200.5.2:1080 | privado-ca.conf | Toronto |
| United Kingdom | gb | 7 | 6 | 10.200.6.2:1080 | privado-gb.conf | London |
| Germany | de | 4 | 7 | 10.200.7.2:1080 | privado-de.conf | Frankfurt |
| New Zealand | nz | 18 | 8 | 10.200.8.2:1080 | privado-nz.conf | Auckland |
| France | fr | 1 | 9 | 10.200.9.2:1080 | privado-fr.conf | Paris |
| Sweden | se | 9 | 10 | 10.200.10.2:1080 | privado-se.conf | Stockholm |
| Finland | fi | 24 | 11 | 10.200.11.2:1080 | privado-fi.conf | Helsinki |
| Argentina | ar | 2 | 12 | 10.200.12.2:1080 | privado-ar.conf | Buenos Aires |
| Switzerland | ch | 1 | 13 | 10.200.13.2:1080 | privado-ch.conf | Zurich |
| Estonia | ee | 1 | 14 | 10.200.14.2:1080 | privado-ee.conf | No Estonia server listed; nearest available, for example Helsinki or Riga |
| Spain | es | 4 | 15 | 10.200.15.2:1080 | privado-es.conf | Madrid |
| Greece | gr | 1 | 16 | 10.200.16.2:1080 | privado-gr.conf | Athens |
| Hungary | hu | 2 | 17 | 10.200.17.2:1080 | privado-hu.conf | Budapest |
| Ireland | ie | 1 | 18 | 10.200.18.2:1080 | privado-ie.conf | Dublin |
| Iceland | is | 1 | 19 | 10.200.19.2:1080 | privado-is.conf | Reykjavik |
| Italy | it | 5 | 20 | 10.200.20.2:1080 | privado-it.conf | Milan |
| Netherlands | nl | 1 | 21 | 10.200.21.2:1080 | privado-nl.conf | Amsterdam |
| Norway | no | 3 | 22 | 10.200.22.2:1080 | privado-no.conf | Oslo |
| Poland | pl | 1 | 23 | 10.200.23.2:1080 | privado-pl.conf | Warsaw |
| Portugal | pt | 1 | 24 | 10.200.24.2:1080 | privado-pt.conf | Lisbon |
| Romania | ro | 2 | 25 | 10.200.25.2:1080 | privado-ro.conf | Bucharest |
| Slovakia | sk | 1 | 26 | 10.200.26.2:1080 | privado-sk.conf | Bratislava |

A new country gets the next free index from 27.

## Privado limit

Privado's manual-configuration article says a Premium account supports up to 10 connections, and downloading more than 10 configuration files deactivates older configurations. [Source](https://support.privadovpn.com/kb/article/1130-how-to-generate-a-wireguard-or-openvpn-configuration-file-for-manual-setups/)

There are 26 feed countries, plus the existing Japan and Brazil configs. Do not download a WireGuard config for every country if that would pass 10 files on the account. Keep WireGuard for the exits you need now, starting with the US exit for Milsoft, and use Privado authenticated SOCKS5 for other countries.

SOCKS5 needs no namespace. Premium includes SOCKS5. The username and password are separate from the VPN login, and the address is usually `proxy.privado.io` port 1080. [SOCKS5 guide](https://blog.privadovpn.com/how-to-use-the-privadovpn-socks5-proxy/), [SOCKS5 credentials](https://support.privadovpn.com/kb/article/380-bittorrent-socks5-configuration/). Set `EGRESS_PROXY_<CC>=socks5h://USER:PASS@HOST:1080`. The ETL redacts the password in errors.

Server cities above are from [Privado's server list](https://privadovpn.com/what-is-a-vpn/servers/). Estonia is not on that list.

## Step 1. Download configs

In the Privado dashboard, open Manual Configuration, choose WireGuard, select the server, and download the file. Save it as `privado-<cc>.conf`. Upload the files to `~/privado/` on the host.

Japan and Brazil can stay as `/etc/wireguard/privado-tokyo.conf` and `/etc/wireguard/privado-gru.conf`.

## Step 2. Install and bring exits up

```bash
cd /opt/disasterdb_ETL/poweroutage && git pull --ff-only
sudo install -m 755 deploy/privado/privado-exit /usr/local/sbin/privado-exit
sudo install -m 644 deploy/privado/privado-exit@.service /etc/systemd/system/privado-exit@.service
sudo systemctl daemon-reload
sudo privado-exit up-all ~/privado
sudo privado-exit status
```

`up-all` brings up each `privado-<cc>.conf` in that directory, enables `privado-exit@<cc>`, and restores jp/br from their existing configs when those files are still in `/etc/wireguard`.

`status` lists every operating country: up or down, exit IP, exit country, and whether the country matches. `sudo privado-exit check-all` curls `https://ipinfo.io/country` through each SOCKS proxy.

## Step 3. Point the ETL at the exits

```bash
cd /opt/disasterdb_ETL/poweroutage
sed -i '/^PRIVADO_EXITS_AUTO=/d; /^MILSOFT_EGRESS=/d' .env
printf '\nPRIVADO_EXITS_AUTO=1\nMILSOFT_EGRESS=US\n' >> .env
sudo systemctl restart poweroutage-etl
```

`PRIVADO_EXITS_AUTO=1` makes an unset `EGRESS_PROXY_<CC>` default to `socks5h://10.200.<N>.2:1080`. A feed still uses an exit only if it has `egress: '<CC>'`, is listed in `EGRESS_FEEDS`, is a Milsoft feed and `MILSOFT_EGRESS` is set, or already uses the Japan/Brazil/Australia routing.

Leave the existing `JAPAN_EGRESS_PROXY_URL` and `WARP_PROXY_URL` lines as they are. Those still win over the automatic address.

## Rollback

```bash
cd /opt/disasterdb_ETL/poweroutage
sed -i '/^PRIVADO_EXITS_AUTO=/d; /^MILSOFT_EGRESS=/d' .env
sudo systemctl restart poweroutage-etl
sudo systemctl disable --now privado-exit@us
sudo privado-exit down us
```

Do not disable `privado-exit@jp` or `privado-exit@br` unless you mean to take those exits down.
