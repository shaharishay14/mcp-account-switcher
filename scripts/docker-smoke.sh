#!/usr/bin/env bash
# Starts the Docker image in remote mode and checks it the way Claude Duet would first see it:
# health check, OAuth discovery, /mcp refusing a request without a token, a client registering,
# and the encrypted store surviving a restart. Usage: scripts/docker-smoke.sh <image>
set -euo pipefail

IMAGE="${1:?usage: scripts/docker-smoke.sh <image>}"
NAME="gw-smoke-$$"
VOLUME="gw-smoke-data-$$"
PORT=33420
BASE="http://127.0.0.1:${PORT}"
CONFIG=$'upstreams:\n  supabase:\n    url: https://mcp.supabase.com/mcp\n    auth: oauth\n    accounts: [one, two]\n'

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

run() {
  docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:${PORT}" -v "$VOLUME:/data" \
    -e GATEWAY_PUBLIC_URL="$BASE" \
    -e GATEWAY_OWNER_PASSWORD="smoke-test-password" \
    -e GATEWAY_SECRET="smoke-test-secret-that-is-long-enough-0123" \
    -e GATEWAY_CONFIG_YAML="$CONFIG" \
    "$IMAGE" >/dev/null
  for _ in $(seq 1 30); do
    if curl -fsS "$BASE/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "gateway did not become healthy"; docker logs "$NAME"; exit 1
}

fail() { echo "FAIL: $*"; docker logs "$NAME" || true; exit 1; }

run
[ "$(curl -fsS "$BASE/healthz")" = "ok" ] || fail "/healthz"
curl -fsS "$BASE/.well-known/oauth-authorization-server" | grep -q "\"issuer\":\"$BASE/\"" || fail "discovery issuer"
curl -fsS "$BASE/.well-known/oauth-protected-resource/mcp" | grep -q "\"resource\":\"$BASE/mcp\"" || fail "resource metadata"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H 'Content-Type: application/json' -d '{}')
[ "$code" = "401" ] || fail "/mcp without a token answered $code, expected 401"
curl -fsS -X POST "$BASE/register" -H 'Content-Type: application/json' \
  -d '{"redirect_uris":["https://claude.example/callback"],"token_endpoint_auth_method":"none","client_name":"smoke"}' \
  | grep -q client_id || fail "client registration"

docker exec "$NAME" sh -c 'test -s /data/remote/auth.enc' || fail "encrypted store not written to /data"
docker exec "$NAME" sh -c '! grep -q "claude.example" /data/remote/auth.enc' || fail "store is not encrypted"
docker logs "$NAME" 2>&1 | grep -q "smoke-test-password\|smoke-test-secret" && fail "a secret appeared in the logs"

docker restart "$NAME" >/dev/null
for _ in $(seq 1 30); do curl -fsS "$BASE/healthz" >/dev/null 2>&1 && break; sleep 1; done
docker exec "$NAME" sh -c 'test -s /data/remote/auth.enc' || fail "store lost after restart"
[ "$(docker inspect -f '{{.Config.User}}' "$NAME")" = "node" ] || fail "container should run as the node user"

# First run with nothing but the address: the gateway makes its key and prints a setup code.
docker rm -f "$NAME" >/dev/null
docker volume rm "$VOLUME" >/dev/null
docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:${PORT}" -v "$VOLUME:/data" -e GATEWAY_PUBLIC_URL="$BASE" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -fsS "$BASE/healthz" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$BASE/healthz" >/dev/null || fail "no-settings start"
docker logs "$NAME" 2>&1 | grep -q "First run: open $BASE/accounts" || fail "no setup code printed"
docker exec "$NAME" sh -c 'test "$(stat -c %a /data/remote/secret.key)" = 600' || fail "secret.key missing or not 0600"
curl -fsS "$BASE/accounts" | grep -q 'name="code"' || fail "accounts page doesn't ask for the setup code"

echo "Docker smoke test passed."
