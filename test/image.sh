#!/usr/bin/env bash
# Check a built image the way it will run: read-only, no extra rights, sign-in check on.
# Encrypted mock data only.
#
#   test/image.sh IMAGE [PORT]     KEEP=1 leaves the container running (name: advancedpf-test)
set -euo pipefail
image=$1 port=${2:-8010} name=advancedpf-test mcp=advancedpf-test-mcp
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
db=advancedpf-test-db inbox=advancedpf-test-inbox
cleanup() { docker rm -f $name $mcp >/dev/null 2>&1 || true; docker volume rm $db $inbox >/dev/null 2>&1 || true; }
finish() { code=$?; [ "${KEEP:-}" = 1 ] && [ $code = 0 ] || cleanup; exit $code; }
trap finish EXIT
fail() { echo "FAIL: $1" >&2; docker logs $name >&2 2>/dev/null || true; docker logs $mcp >&2 2>/dev/null || true; exit 1; }
cleanup

node "$root/scripts/generate-mock-data.mjs" --out "$work/mock" >/dev/null
chmod -R a+rX "$work"

locked=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges)
opts=("${locked[@]}" -v "$db:/db" -v "$inbox:/inbox")

if docker run --rm "$image" 2>/dev/null; then fail 'the server started without a sign-in choice'; fi
docker run --rm --entrypoint sh "$image" -c '! find /app /db -name "*.csv" -o -name "*.yaml" -o -name "*.db" -o -path "/app/web/data" | grep .' \
    || fail 'the image has data files in it'

docker run --rm "${opts[@]}" -v "$work/mock/web-data:/import:ro" "$image" market-data --market-db /db/market.db --from /import
docker run -d --name $name "${opts[@]}" -p "127.0.0.1:$port:8000" "$image" \
    serve --db /db/private.db --inbox-db /inbox/inbox.db --host 0.0.0.0 --require-group private --mock >/dev/null
url=http://127.0.0.1:$port
NO_PROXY=127.0.0.1 EXTRA_HEADERS='{"Remote-User": "test", "Remote-Groups": "private"}' \
    node "$root/scripts/fill-mock-vault.mjs" "$url" "$work/mock" || fail 'could not fill it with mock data'

status() { curl -s --noproxy 127.0.0.1 -o /dev/null -w '%{http_code}' "$@"; }
in=(-H 'Remote-User: test' -H 'Remote-Groups: private')
[ "$(status "$url/healthz")" = 200 ] || fail 'healthz'
[ "$(status "$url/documents")" = 403 ] || fail 'data was served without a sign-in'
[ "$(status "${in[@]}" "$url/")" = 200 ] || fail 'the dashboard page'
[ "$(status "${in[@]}" "$url/documents")" = 200 ] || fail 'the encrypted documents'
[ "$(status "${in[@]}" "$url/data/prices/MOCKCO.json")" = 200 ] || fail 'share prices'
[ "$(status "${in[@]}" "$url/data/")" = 404 ] || fail 'folder listing'

# An account name from the mock data must not be anywhere on disk.
account=$(sed -n '2s/^[^,]*,\([^,]*\),.*/\1/p' "$work/mock/cash.csv")
[ -n "$account" ] || fail 'found no mock account to look for'
if docker exec $name grep -raqF "$account" /db; then fail 'the database holds readable data'; fi

# The write-only MCP, in a container that has the inbox and nothing else.
token=mock-token-$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
printf %s "$token" > "$work/token"; chmod 644 "$work/token"
docker run -d --name $mcp "${locked[@]}" -v "$inbox:/inbox" -v "$work/token:/run/secrets/token:ro" -p "127.0.0.1:$((port + 1)):8001" "$image" \
    mcp --inbox-db /inbox/inbox.db --token-file /run/secrets/token --host 0.0.0.0 >/dev/null
mcp_url=http://127.0.0.1:$((port + 1))
for _ in $(seq 50); do [ "$(status "$mcp_url/healthz")" = 200 ] && break; sleep 0.2; done
call='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"record_card_bill_payment","arguments":{"payment_date":"'$(date -u +%F)'","amount":98765.25,"issuer":"Mock Issuer"}}}'
post=(-s --noproxy 127.0.0.1 -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H "Authorization: Bearer $token" "$mcp_url/mcp")
[ "$(status -X POST "$mcp_url/mcp")" = 401 ] || fail 'the MCP answered without a token'
curl "${post[@]}" -d "$call" | grep -q 'above the limit' || fail 'the MCP took a payment above the limit'
curl "${post[@]}" -d "${call/98765.25/8765.25}" | grep -q accepted || fail 'the MCP did not take a payment'
curl -s --noproxy 127.0.0.1 "${in[@]}" "$url/inbox" | grep -q '"entry"' || fail 'the web server does not see the payment'
if docker exec $mcp grep -raqE 'Mock Issuer|8765' /inbox; then fail 'the inbox holds readable data'; fi
[ -z "$(docker exec $mcp ls /db)" ] || fail 'the MCP can see the other databases'

echo "image test passed"
