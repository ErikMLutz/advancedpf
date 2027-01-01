# AdvancedPF server

The web server for running AdvancedPF as a web app. The data is encrypted in the browser with a passkey, so this server, its database and its backups can't be read by anyone who has only them.

- `private.db` holds the encrypted files and the locked keys. Every save adds a version and none is removed. It shows file names, sizes and save times, and nothing else.
- `market.db` is readable: ticker symbols, daily prices and fund details. Nothing private is in it.
- `inbox.db` holds what the write-only MCP added, encrypted too.

Commands (`python -m advancedpf_server COMMAND`, from `server/` or with `PYTHONPATH=server`):

- `serve --db private.db (--require-group GROUP | --no-sign-in)` runs the server. `--refresh-hours 24` fetches market data daily, and only the days since the last run. `--mock` says the data is fictional.
- `mcp --inbox-db inbox.db --token-file FILE` runs the write-only MCP (below).
- `stats --db private.db` shows how many files and versions are stored.
- `refresh --market-db market.db` fetches market data once, by running `scripts/fetch-*.py`, which get only ticker symbols.
- `market-data --market-db market.db --from FOLDER` loads market data files (mock data).

## First use

Open the app, create a passkey, save the recovery key, and pick the data folder. The page checks the files, encrypts them and saves them. Passkeys belong to one web address, so settle on the address first. Losing every passkey and the recovery key means losing the data.

Add entries with the + button. Settings > Data has an editor for each file, its earlier versions, and a download of everything.

Data is locked again after a reload or 15 minutes without use.

## Sign-in check

The server has no sign-in page of its own. It sits behind a reverse proxy that handles sign-in and passes on `Remote-User` and `Remote-Groups`. With `--require-group private`, a request without that group gets a 403, so a proxy mistake doesn't open the app. The proxy must drop any copies of those headers that a browser sends, and only the proxy should be able to reach the container, because anything else on its network could set the headers itself.

There is no default: `serve` refuses to start until it's told which group to require, or `--no-sign-in` for local use on mock data. `/healthz` needs no sign-in and returns no data.

## Write-only MCP

Claude can add a credit card bill payment and nothing else. The one tool, `record_card_bill_payment`, encrypts the payment with the vault's public key and puts it in `inbox.db`. Nobody but the owner's browser can read it back, and the answer is always "accepted", so it doesn't reveal what is already recorded. The next time the owner unlocks the dashboard, the page opens the new payments, adds the clear ones and asks about the rest.

- Run it as a second container from the same image, with only the inbox folder mounted. Start the web server with the same `--inbox-db`: it puts the public key there.
- Every request needs `Authorization: Bearer TOKEN`. The token file holds at least 32 characters, such as from `openssl rand -hex 32`. Expose only `/mcp` to the internet, over HTTPS.
- It refuses dates in the future or more than 90 days ago, amounts above `--largest-amount` (25000), and more than 50 entries a day.

## Container

`Dockerfile` builds the image; it holds code only, and the databases are mounted at `/db`. CI builds and tests it on every pull request and publishes it to `ghcr.io` after a merge to `main` (`latest` and `sha-<commit>`).

```yaml
services:
  advancedpf:
    image: ghcr.io/OWNER/advancedpf:sha-COMMIT
    command: serve --db /db/private.db --host 0.0.0.0 --require-group private --refresh-hours 24 --inbox-db /inbox/inbox.db
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]          # market data is prepared here, in memory
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    volumes:
      - ./db:/db           # owned by uid 1000
      - ./inbox:/inbox     # this one too
    networks: [app]

  advancedpf-mcp:
    image: ghcr.io/OWNER/advancedpf:sha-COMMIT
    command: mcp --inbox-db /inbox/inbox.db --token-file /run/secrets/token --host 0.0.0.0
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    healthcheck:           # the image's own check is for the web server
      test: [CMD, python, -c, "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/healthz', timeout=4)"]
    volumes:
      - ./inbox:/inbox     # nothing else
      - ./mcp-token:/run/secrets/token:ro
    networks: [public]     # not the web server's network
```

Try it locally: `just serve-mock-db` (no Docker), or `just test-image`.
