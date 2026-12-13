#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${1:-/opt/disasterdb_ETL/poweroutage}"
SERVICE_NAME="poweroutage-etl"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

echo "==> Deploying ${SERVICE_NAME} in ${APP_DIR}"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node is not installed or not in PATH (Node 20+ required)." >&2
  exit 1
fi

NODE_BIN_DIR="$(dirname "$(command -v node)")"
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "${NODE_MAJOR}" -lt 20 ]; then
  echo "ERROR: Node 20+ required (found $(node -v))." >&2
  exit 1
fi

cd "${APP_DIR}"

echo "==> Installing dependencies..."
if [ -f package-lock.json ]; then
  npm ci
else
  npm install
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "==> Created .env from .env.example"
fi

mkdir -p "${APP_DIR}/output"

echo "==> Running single-cycle smoke test..."
"${APP_DIR}/node_modules/.bin/tsx" etl/run.ts \
  --out="${APP_DIR}/output" \
  --format=json,geojson,ndjson,csv

echo "==> Installing systemd unit ${SERVICE_FILE}..."
sudo tee "${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=DisasterDB Global Power Outage ETL (5-minute polling daemon)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=PATH=${NODE_BIN_DIR}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
EnvironmentFile=-${APP_DIR}/.env
ExecStart=${APP_DIR}/node_modules/.bin/tsx etl/run.ts --out=${APP_DIR}/output --format=json,geojson,ndjson,csv --watch=300
Restart=always
RestartSec=15
TimeoutStopSec=30
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${SERVICE_NAME}

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

echo "==> Done! Service status:"
sudo systemctl --no-pager --lines=15 status "${SERVICE_NAME}" || true
echo ""
echo "Tail live 5-minute ETL cycles with:"
echo "  journalctl -u ${SERVICE_NAME} -f | grep '\[etl\]'"
