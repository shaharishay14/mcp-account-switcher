#!/usr/bin/env bash
# One command to run your own MCP Account Switcher with Docker:
#
#   ./scripts/install.sh
#
# It asks two questions (your https address and, optionally, a Cloudflare Tunnel token), writes
# .env, starts the containers, and prints the link and one-time setup code for the first visit.
# No passwords or keys to make by hand: the gateway makes its own key, and you pick the owner
# password in the browser. Running it again keeps your .env and data.
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker isn't installed. Get it from https://docs.docker.com/get-docker/ and run this again."
docker compose version >/dev/null 2>&1 || die "This needs Docker Compose v2 (the 'docker compose' command)."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker and run this again."

if [ -f .env ]; then
  say "Keeping your existing .env."
else
  say "Where will apps reach your gateway?"
  say "  - With a Cloudflare Tunnel: the https address you gave it, like https://gateway.example.com"
  say "  - Just trying it on this computer: press Enter for http://127.0.0.1:33420"
  read -r -p "Address: " url
  url="${url:-http://127.0.0.1:33420}"
  url="${url%/}"
  case "$url" in
    https://*|http://127.0.0.1:*|http://localhost:*) ;;
    *) die "The address must start with https:// (or be http://127.0.0.1:<port> for a local try)." ;;
  esac
  token=""
  case "$url" in
    https://*)
      say "Paste your Cloudflare Tunnel token (Zero Trust > Networks > Tunnels > your tunnel)."
      say "Press Enter to skip if something else already serves $url."
      read -r -s -p "Token: " token
      say ""
      ;;
  esac
  umask 077
  {
    say "# Written by scripts/install.sh. Never commit this file."
    say "GATEWAY_PUBLIC_URL=$url"
    say "# Optional. Leave empty to pick the owner password on the accounts page."
    say "GATEWAY_OWNER_PASSWORD="
    say "# Optional. Leave empty and the gateway makes a key in its data volume (back up the volume)."
    say "GATEWAY_SECRET="
    say "CLOUDFLARE_TUNNEL_TOKEN=$token"
  } > .env
  say "Wrote .env."
fi

# The config file is read only on the very first start, then the accounts page takes over.
# Compose mounts it, so it has to exist.
if [ ! -f gateway.config.yaml ]; then
  printf 'upstreams: {}\n' > gateway.config.yaml
  say "Made an empty gateway.config.yaml (add tools on the accounts page)."
fi

services="gateway"
grep -Eq '^CLOUDFLARE_TUNNEL_TOKEN=.+' .env && services="gateway tunnel"
say "Starting: $services"
# shellcheck disable=SC2086
docker compose up -d --build $services

for _ in $(seq 1 60); do
  curl -fsS http://127.0.0.1:33420/healthz >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS http://127.0.0.1:33420/healthz >/dev/null 2>&1 || die "The gateway didn't start. See: docker compose logs gateway"

url="$(grep -E '^GATEWAY_PUBLIC_URL=' .env | head -1 | cut -d= -f2-)"
say ""
say "Your gateway is running."
say "  Accounts page:    $url/accounts"
say "  Connector address: $url/mcp"
line="$(docker compose logs gateway 2>/dev/null | grep 'First run' | tail -1 || true)"
if [ -n "$line" ]; then
  say "  Setup code:       ${line##*: }"
  say "Open the accounts page, type the setup code, and pick your owner password."
else
  say "Open the accounts page and sign in with your owner password."
fi
