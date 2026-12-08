#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
if [ -f .env ]; then
  domain=$(sed -n 's/^DOMAIN=//p' .env | tr -d '\r' | head -n 1)
else
  domain=${1:-}
fi
case "$domain" in
  ''|*[!a-zA-Z0-9.-]*|[.-]*|*[.-])
    echo 'Set DOMAIN in .env or use: sh install.sh mcp.example.com' >&2
    exit 2 ;;
esac
if [ ! -f .env ]; then
  key=$(openssl rand -hex 32)
  (set -C; printf 'DOMAIN=%s\nDEVICE_KEY=%s\n' "$domain" "$key" > .env)
fi
DOMAIN="$domain" docker compose up --build -d
printf 'Obsidian device address: wss://%s/device\n' "$domain"
echo 'Obsidian device key: read DEVICE_KEY from .env on this server.'
printf 'Remote MCP endpoint: https://%s/mcp\n' "$domain"
echo 'After Obsidian connects, use Copy remote configuration for your MCP client.'
