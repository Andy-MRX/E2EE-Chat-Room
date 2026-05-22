#!/usr/bin/env bash
set -euo pipefail

if [ "$EUID" -ne 0 ]; then
  echo "Please run as root: sudo bash deploy/install.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_ROOT="/opt/e2ee-chat"
SITE_ROOT_DEFAULT="/var/www/e2ee-chat-site"
CADDYFILE_PATH="/etc/caddy/Caddyfile"
RELAY_SERVICE_PATH="/etc/systemd/system/e2ee-chat-relay.service"
TOKEN_SERVICE_PATH="/etc/systemd/system/livekit-token.service"
LIVEKIT_CONFIG_DIR="/etc/livekit"
LIVEKIT_CONFIG_PATH="$LIVEKIT_CONFIG_DIR/livekit.yaml"

DOMAIN="${DOMAIN:-}"
PUBLIC_IP="${PUBLIC_IP:-}"
SITE_ROOT="${SITE_ROOT:-$SITE_ROOT_DEFAULT}"
CHAT_PATH="${CHAT_PATH:-/chat}"
RELAY_PORT="${RELAY_PORT:-8789}"
TOKEN_PORT="${TOKEN_PORT:-8790}"
LIVEKIT_HTTP_PORT="${LIVEKIT_HTTP_PORT:-7880}"
LIVEKIT_RTC_UDP_PORT="${LIVEKIT_RTC_UDP_PORT:-7881}"
LIVEKIT_RTC_TCP_PORT="${LIVEKIT_RTC_TCP_PORT:-7882}"
LIVEKIT_API_KEY="${LIVEKIT_API_KEY:-devkey}"
LIVEKIT_API_SECRET="${LIVEKIT_API_SECRET:-secret}"
LIVEKIT_WS_PATH="${LIVEKIT_WS_PATH:-/livekit}"
LIVEKIT_TOKEN_PATH="${LIVEKIT_TOKEN_PATH:-/livekit/token}"
ENABLE_HTTPS="${ENABLE_HTTPS:-true}"
HTTP_ONLY="${HTTP_ONLY:-false}"
ALLOW_HTTP_WITHOUT_REDIRECT="${ALLOW_HTTP_WITHOUT_REDIRECT:-true}"

usage() {
  cat <<EOF
Usage:
  sudo DOMAIN=chat.example.com PUBLIC_IP=1.2.3.4 bash deploy/install.sh

Optional env vars:
  SITE_ROOT=/var/www/e2ee-chat-site
  CHAT_PATH=/chat
  RELAY_PORT=8789
  TOKEN_PORT=8790
  LIVEKIT_HTTP_PORT=7880
  LIVEKIT_RTC_UDP_PORT=7881
  LIVEKIT_RTC_TCP_PORT=7882
  LIVEKIT_API_KEY=lkdevkey
  LIVEKIT_API_SECRET=<at-least-32-chars>
  LIVEKIT_WS_PATH=/livekit
  LIVEKIT_TOKEN_PATH=/livekit/token
  ENABLE_HTTPS=true
  HTTP_ONLY=false
  ALLOW_HTTP_WITHOUT_REDIRECT=true
EOF
}

if [[ -z "$DOMAIN" || -z "$PUBLIC_IP" ]]; then
  usage
  exit 1
fi

if [[ "$CHAT_PATH" != /* ]]; then
  echo "CHAT_PATH must start with /" >&2
  exit 1
fi
if [[ "$LIVEKIT_WS_PATH" != /* ]]; then
  echo "LIVEKIT_WS_PATH must start with /" >&2
  exit 1
fi
if [[ "$LIVEKIT_TOKEN_PATH" != /* ]]; then
  echo "LIVEKIT_TOKEN_PATH must start with /" >&2
  exit 1
fi

LIVEKIT_WS_URL="wss://${DOMAIN}${LIVEKIT_WS_PATH}"
if [[ "$HTTP_ONLY" == "true" ]]; then
  LIVEKIT_WS_URL="ws://${DOMAIN}${LIVEKIT_WS_PATH}"
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https unzip tar rsync jq docker.io
systemctl enable --now docker

if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y caddy || {
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /etc/apt/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update
    apt-get install -y caddy
  }
fi

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

mkdir -p "$DEPLOY_ROOT" "$SITE_ROOT" "$SITE_ROOT${CHAT_PATH}" "$SITE_ROOT${CHAT_PATH}/vendor" "$LIVEKIT_CONFIG_DIR" /etc/e2ee-chat

rsync -a --delete \
  --exclude '.git' \
  --exclude 'node_modules' \
  "$APP_ROOT/" "$DEPLOY_ROOT/"

cp "$APP_ROOT/index.html" "$SITE_ROOT${CHAT_PATH}/index.html"
cp "$APP_ROOT/styles.css" "$SITE_ROOT${CHAT_PATH}/styles.css"
cp "$APP_ROOT/app.js" "$SITE_ROOT${CHAT_PATH}/app.js"
cp "$APP_ROOT/README.md" "$SITE_ROOT${CHAT_PATH}/README.md"
cp "$APP_ROOT/relay-spec.md" "$SITE_ROOT${CHAT_PATH}/relay-spec.md"
cp "$APP_ROOT/vendor/livekit-client.umd.js" "$SITE_ROOT${CHAT_PATH}/vendor/livekit-client.umd.js"

cd "$DEPLOY_ROOT"
npm install --omit=dev

cat > "$LIVEKIT_CONFIG_PATH" <<EOF
port: ${LIVEKIT_HTTP_PORT}
bind_addresses:
  - 127.0.0.1
keys:
  ${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}
rtc:
  tcp_port: ${LIVEKIT_RTC_TCP_PORT}
  port_range_start: ${LIVEKIT_RTC_UDP_PORT}
  port_range_end: ${LIVEKIT_RTC_UDP_PORT}
  use_external_ip: true
logging:
  level: info
EOF

cat > "$RELAY_SERVICE_PATH" <<EOF
[Unit]
Description=E2EE Chat Relay
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${DEPLOY_ROOT}
ExecStart=$(command -v node) ${DEPLOY_ROOT}/relay-server.js
Restart=always
RestartSec=2
Environment=PORT=${RELAY_PORT}
User=root

[Install]
WantedBy=multi-user.target
EOF

cat > "$TOKEN_SERVICE_PATH" <<EOF
[Unit]
Description=LiveKit Token Server
After=network-online.target livekit-server.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${DEPLOY_ROOT}
ExecStart=$(command -v node) ${DEPLOY_ROOT}/livekit-token-server.js
Restart=always
RestartSec=2
Environment=HOST=127.0.0.1
Environment=PORT=${TOKEN_PORT}
Environment=LIVEKIT_API_KEY=${LIVEKIT_API_KEY}
Environment=LIVEKIT_API_SECRET=${LIVEKIT_API_SECRET}
Environment=LIVEKIT_WS_URL=${LIVEKIT_WS_URL}
Environment=LIVEKIT_TOKEN_PATH=${LIVEKIT_TOKEN_PATH}
User=root

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/livekit-server.service <<EOF
[Unit]
Description=LiveKit Server (docker)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/docker rm -f livekit-server >/dev/null 2>&1 || true
ExecStart=/usr/bin/docker run -d \
  --name livekit-server \
  --restart unless-stopped \
  --network host \
  -v ${LIVEKIT_CONFIG_PATH}:/etc/livekit.yaml:ro \
  livekit/livekit-server:latest \
  --config /etc/livekit.yaml
ExecStop=/usr/bin/docker stop livekit-server
ExecStopPost=/usr/bin/docker rm -f livekit-server >/dev/null 2>&1 || true

[Install]
WantedBy=multi-user.target
EOF

make_caddy_block() {
  cat <<EOF
  @livekitToken path ${LIVEKIT_TOKEN_PATH} /ai${LIVEKIT_TOKEN_PATH}
  handle @livekitToken {
    reverse_proxy 127.0.0.1:${TOKEN_PORT}
  }

  handle_path /ai/chat-relay/* {
    reverse_proxy 127.0.0.1:${RELAY_PORT}
  }

  handle_path ${LIVEKIT_WS_PATH}* {
    reverse_proxy 127.0.0.1:${LIVEKIT_HTTP_PORT}
  }

  root * ${SITE_ROOT}
  file_server
EOF
}

if [[ "$HTTP_ONLY" == "true" ]]; then
  cat > "$CADDYFILE_PATH" <<EOF
http://:80 {
$(make_caddy_block)
}
EOF
else
  if [[ "$ALLOW_HTTP_WITHOUT_REDIRECT" == "true" ]]; then
    cat > "$CADDYFILE_PATH" <<EOF
{
    auto_https disable_redirects
}

http://${DOMAIN} {
$(make_caddy_block)
}

https://${DOMAIN} {
$(make_caddy_block)
}
EOF
  else
    cat > "$CADDYFILE_PATH" <<EOF
${DOMAIN} {
$(make_caddy_block)
}
EOF
  fi
fi

systemctl daemon-reload
systemctl enable --now livekit-server.service
systemctl enable --now e2ee-chat-relay.service
systemctl enable --now livekit-token.service
systemctl restart caddy

sleep 3
curl -fsS http://127.0.0.1:${RELAY_PORT}/health || true
curl -fsS http://127.0.0.1:${TOKEN_PORT}/health || true

caddy validate --config "$CADDYFILE_PATH"
systemctl enable --now caddy
systemctl reload caddy

sleep 3

echo "\n=== HEALTH CHECKS ==="
curl -fsS "http://127.0.0.1:${RELAY_PORT}/health" && echo
curl -fsS "http://127.0.0.1:${TOKEN_PORT}/health" && echo
curl -fsS "http://127.0.0.1:${LIVEKIT_HTTP_PORT}/" | head -c 200 && echo || true

echo "\n=== DEPLOY DONE ==="
echo "Chat URL (HTTP):  http://${DOMAIN}${CHAT_PATH}/"
if [[ "$HTTP_ONLY" != "true" ]]; then
  echo "Chat URL (HTTPS): https://${DOMAIN}${CHAT_PATH}/"
fi
cat <<EOF

Relay:
  http://127.0.0.1:${RELAY_PORT}/health
  proxied: https://${DOMAIN}/ai/chat-relay/rooms/test/messages

LiveKit token:
  http://127.0.0.1:${TOKEN_PORT}/health
  proxied: https://${DOMAIN}${LIVEKIT_TOKEN_PATH}

LiveKit RTC/WebSocket:
  http://127.0.0.1:${LIVEKIT_HTTP_PORT}/
  proxied: ${LIVEKIT_WS_URL}

Docker services:
  livekit-server

Systemd services:
  e2ee-chat-relay.service
  livekit-token.service
  livekit-server.service
EOF
