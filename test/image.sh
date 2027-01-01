#!/usr/bin/env bash
# Check a built image the way it will run: read-only, no extra rights, encrypted database,
# sign-in check on. Mock data and a throwaway key only.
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
echo "mock-key-$RANDOM$RANDOM" > "$work/key"
chmod -R a+rX "$work"

opts=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges
      -v "$db:/db" -v "$work/key:/run/key:ro")

docker run --rm "${opts[@]}" -v "$work/mock:/import:ro" "$image" \
    import --db /db/advancedpf.db --key-file /run/key --from /import --generated /import/web-data

# The file on disk must not be readable as plain SQLite.
docker run --rm "${opts[@]}" --entrypoint python "$image" -c \
    "import sys; sys.exit(open('/db/advancedpf.db','rb').read(15) == b'SQLite format 3')" || fail 'the database is not encrypted'
if docker run --rm "${opts[@]}" "$image" stats --db /db/advancedpf.db 2>/dev/null; then fail 'the database opened without its key'; fi
if docker run --rm "$image" 2>/dev/null; then fail 'the server started without a sign-in choice'; fi
docker run --rm --entrypoint sh "$image" -c '! find /app /db -name "*.csv" -o -name "*.yaml" -o -name "*.db" -o -path "/app/web/data" | grep .' \
    || fail 'the image has data files in it'

docker run -d --name $name "${opts[@]}" -p "127.0.0.1:$port:8000" "$image" \
    serve --db /db/advancedpf.db --key-file /run/key --host 0.0.0.0 --require-group private >/dev/null
url=http://127.0.0.1:$port
for _ in $(seq 40); do curl -fs --noproxy 127.0.0.1 "$url/healthz" >/dev/null 2>&1 && break; sleep 0.5; done

status() { curl -s --noproxy 127.0.0.1 -o /dev/null -w '%{http_code}' "$@"; }
in=(-H 'Remote-User: test' -H 'Remote-Groups: private')
[ "$(status "$url/healthz")" = 200 ] || fail 'healthz'
[ "$(status "$url/realdata/cash.csv")" = 403 ] || fail 'data was served without a sign-in'
[ "$(status "${in[@]}" "$url/")" = 200 ] || fail 'the dashboard page'
[ "$(status "${in[@]}" "$url/realdata/cash.csv")" = 200 ] || fail 'cash.csv'
[ "$(status "${in[@]}" "$url/data/prices/MOCKCO.json")" = 200 ] || fail 'share prices'
[ "$(status "${in[@]}" "$url/data/")" = 404 ] || fail 'folder listing'

echo "image test passed"
