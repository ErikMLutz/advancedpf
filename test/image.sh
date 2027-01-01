#!/usr/bin/env bash
# Check a built image the way it will run: read-only, no extra rights, sign-in check on.
# Encrypted mock data only.
#
#   test/image.sh IMAGE [PORT]     KEEP=1 leaves the container running (name: advancedpf-test)
set -euo pipefail
image=$1 port=${2:-8010} name=advancedpf-test
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
db=advancedpf-test-db
cleanup() { docker rm -f $name >/dev/null 2>&1 || true; docker volume rm $db >/dev/null 2>&1 || true; }
finish() { code=$?; [ "${KEEP:-}" = 1 ] && [ $code = 0 ] || cleanup; exit $code; }
trap finish EXIT
fail() { echo "FAIL: $1" >&2; docker logs $name >&2 2>/dev/null || true; exit 1; }
cleanup

node "$root/scripts/generate-mock-data.mjs" --out "$work/mock" >/dev/null
chmod -R a+rX "$work"

opts=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -v "$db:/db")

if docker run --rm "$image" 2>/dev/null; then fail 'the server started without a sign-in choice'; fi
docker run --rm --entrypoint sh "$image" -c '! find /app /db -name "*.csv" -o -name "*.yaml" -o -name "*.db" -o -path "/app/web/data" | grep .' \
    || fail 'the image has data files in it'

docker run --rm "${opts[@]}" -v "$work/mock/web-data:/import:ro" "$image" market-data --market-db /db/market.db --from /import
docker run -d --name $name "${opts[@]}" -p "127.0.0.1:$port:8000" "$image" \
    serve --db /db/private.db --host 0.0.0.0 --require-group private --mock >/dev/null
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

echo "image test passed"
