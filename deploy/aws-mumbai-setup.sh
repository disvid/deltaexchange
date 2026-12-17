#!/usr/bin/env bash
# One-command setup for Delta Autopilot on an Ubuntu 22.04/24.04 server in AWS Mumbai (ap-south-1).
# Run on the server:   curl -fsSL https://raw.githubusercontent.com/disvid/deltaexchange/main/deploy/aws-mumbai-setup.sh | sudo bash
# Safe to run again: it updates the code and restarts the app, and never overwrites your .env.
set -euo pipefail

REPO="${REPO:-https://github.com/disvid/deltaexchange.git}"
APP_DIR=/opt/autopilot
APP_USER=autopilot

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> Packages"
apt-get update -y
apt-get install -y python3 python3-venv python3-pip git curl debian-keyring debian-archive-keyring apt-transport-https gpg

echo "==> Caddy (free HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

echo "==> Code"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$APP_USER"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch -q origin && git -C "$APP_DIR" reset -q --hard origin/main
else
  git clone -q "$REPO" "$APP_DIR"
fi
python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"

echo "==> Settings file (.env)"
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  sed -i "s/^WEBHOOK_SECRET=.*/WEBHOOK_SECRET=$(head -c 24 /dev/urandom | base64 | tr -d '=+/')/" "$APP_DIR/.env"
  NEW_ENV=1
fi
chown -R "$APP_USER":"$APP_USER" "$APP_DIR"
chmod 600 "$APP_DIR/.env"

echo "==> Service"
cat > /etc/systemd/system/autopilot.service <<UNIT
[Unit]
Description=Delta Autopilot
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$APP_DIR/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now autopilot
systemctl restart autopilot

echo "==> This server's public IP"
IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
HOST="${IP//./-}.sslip.io"     # free name that points at this IP, so Caddy can get a real HTTPS certificate
cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
    reverse_proxy 127.0.0.1:8000
}
CADDY
systemctl restart caddy

cat <<DONE

==========================================================
 Delta Autopilot is running.

 Public address : https://$HOST
 Server IP      : $IP      <-- add THIS to your Delta API key whitelist

 Next steps (you do these):
  1. Delta > Manage API Keys > your testnet key > IP whitelist: add $IP, click Update.
  2. Put your key in the settings file:   sudo nano $APP_DIR/.env
       DELTA_API_KEY=...   DELTA_API_SECRET=...   DRY_RUN=false
  3. Restart:   sudo systemctl restart autopilot
  4. Open https://$HOST  (give it ~1 minute the first time; the model trains on start)
==========================================================
DONE
[ "${NEW_ENV:-0}" = 1 ] && echo "(A new .env was created with a random WEBHOOK_SECRET.)" || true
