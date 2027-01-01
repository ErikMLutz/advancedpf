# AdvancedPF server

The database and web server for running AdvancedPF as a web app.

- `advancedpf_server/schema.sql` — tables that mirror today's CSV/YAML files, so the import is lossless. Unknown columns are kept in `extra_json`.
- `python -m advancedpf_server import --db FILE --from FOLDER` — one-time import of a data folder. All or nothing; refuses to overwrite a database that has data unless `--replace` is given. Prints counts and problems only, never amounts or account names. `--generated FOLDER` also puts market data JSON in the market database.
- `python -m advancedpf_server export --db FILE --to FOLDER` — writes the database back out in the exact formats the dashboard reads.
- `python -m advancedpf_server stats --db FILE` — row counts.
- `python -m advancedpf_server serve --db FILE (--require-group GROUP | --no-sign-in)` — the web server. It serves `web/`, and answers `/realdata/*` and `/data/*.json` from the database. Read-only.
- `python -m advancedpf_server refresh --db FILE` — fetch market data once, by running `scripts/fetch-*.py`. The scripts get only ticker symbols. `serve --refresh-hours 24` does this daily, and only the days since the last run are fetched.
- `--key-file FILE` opens a SQLCipher-encrypted database (needs the `sqlcipher3` package). The key is read from a file, never from the command line.

Market data is kept apart, in a readable `market.db` next to the private database (or `--market-db FILE`). It holds ticker symbols, daily prices and fund details, and nothing private.

Run from the `server/` folder, or with `PYTHONPATH=server`. Tests: `python3 -m pytest test/py` from the repository root, on mock data.

## Sign-in check

The server has no sign-in page of its own. It sits behind a reverse proxy that handles sign-in and passes on `Remote-User` and `Remote-Groups`. With `--require-group private`, a request without that group gets a 403, so a proxy mistake doesn't open the app. The proxy must drop any copies of those headers that a browser sends, and only the proxy should be able to reach the container, because anything else on its network could set the headers itself.

There is no default: `serve` refuses to start until it's told which group to require, or `--no-sign-in` for local use on mock data. `/healthz` needs no sign-in and returns no data.

## Container

`Dockerfile` builds the image; it holds code only, and the database is mounted at `/db`. CI builds and tests it on every pull request and publishes it to `ghcr.io` after a merge to `main` (`latest` and `sha-<commit>`).

```yaml
services:
  advancedpf:
    image: ghcr.io/OWNER/advancedpf:sha-COMMIT
    command: serve --db /db/advancedpf.db --key-file /run/key --host 0.0.0.0 --require-group private --refresh-hours 24
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]          # market data is prepared here, in memory
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    volumes:
      - ./db:/db           # owned by uid 1000
      - KEY_FILE:/run/key:ro
```

Try it locally: `just serve-mock-db` (no Docker), or `just test-image`.
