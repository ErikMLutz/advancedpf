# Finance Dashboard - Task Runner

# Serve the web app locally (use --generate-sample-data to generate fake data first, --no-fetch to skip fetching external data)
[arg("generate-sample-data", long="generate-sample-data", value="true")]
[arg("no-fetch", long="no-fetch", value="true")]
serve generate-sample-data="false" no-fetch="false":
    #!/usr/bin/env bash
    if [ "{{generate-sample-data}}" = "true" ]; then
        node scripts/generate-fake-data.js || exit 1
        echo ""
    fi
    if [ "{{no-fetch}}" = "false" ]; then
        python3 scripts/fetch-all.py
        echo ""
    fi
    echo "Starting web server at http://localhost:8000"
    python3 scripts/serve.py 8000

# Serve the dashboard on fictional mock data (never reads data/)
serve-mock port="8000":
    node scripts/generate-mock-data.mjs --out mock-data
    python3 scripts/serve.py {{port}} --data-dir mock-data --generated-dir mock-data/web-data

# Serve the dashboard on encrypted mock data, as the hosted app does
serve-mock-db port="8000":
    #!/usr/bin/env bash
    set -e
    node scripts/generate-mock-data.mjs --out mock-data
    rm -f mock-data/private.db mock-data/market.db mock-data/inbox.db
    export PYTHONPATH=server
    python3 -m advancedpf_server market-data --market-db mock-data/market.db --from mock-data/web-data
    python3 -m advancedpf_server serve --db mock-data/private.db --inbox-db mock-data/inbox.db --port {{port}} --no-sign-in --mock &
    trap 'kill %1' EXIT
    node scripts/fill-mock-vault.mjs http://localhost:{{port}} mock-data
    wait

# Build the container image and check it on mock data (needs Docker)
test-image:
    docker build -t advancedpf:test .
    test/image.sh advancedpf:test

# Generate fictional mock data into mock-data/ (safe: refuses to write into data/)
mock-data:
    node scripts/generate-mock-data.mjs --out mock-data

# Run all tests (mock data only)
test:
    node --test 'test/js/*.test.mjs'
    python3 -m pytest -q test/py

# Everything that runs without Docker: unit tests, every situation in the harness, and the browser tests
check: test
    python3 -m pyflakes $(git ls-files '*.py')
    node test/harness.mjs --check
    node test/harness.mjs --check --browser webkit
    just test-browser

# Ask the real outside services for market data on public example funds (a few minutes)
test-live:
    python3 test/live/market_data.py

# Click through the dashboard on mock data, desktop and phone-sized (needs Playwright + Chromium)
test-browser:
    node test/e2e/dashboard.mjs
    node test/e2e/passkey.mjs
    node test/e2e/vault.mjs

# Update the libraries and styles in web/vendor/ (after a version change, or a newly used Tailwind class)
libraries:
    npm ci --ignore-scripts --no-audit --no-fund
    node scripts/update-libraries.mjs

# Fetch share prices and S&P 500 returns since the last run into web/data/
fetch-prices:
    python3 scripts/fetch-prices.py

# Generate realistic fake data (prompts for confirmation if data/ exists)
generate-fake-data:
    node scripts/generate-fake-data.js

# Load real data from 1Password using op CLI
load-real-data:
    @echo "Loading real data from 1Password..."
    ./scripts/load-real-data.sh

# Save edited data back to 1Password
save-real-data:
    @echo "Saving data to 1Password..."
    ./scripts/save-real-data.sh

# Generate PDF without UI interaction
generate-pdf:
    @echo "Generating PDF..."
    @echo "Starting server in background..."
    @python3 scripts/serve.py 8000 &
    @sleep 2
    @echo "Open http://localhost:8000?auto-export=true in your browser"
    @echo "The PDF will auto-download, then close the browser"
    @echo "Press Ctrl+C to stop the server when done"
