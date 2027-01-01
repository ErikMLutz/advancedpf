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

# Serve the dashboard on mock data from a database, as the hosted app does
serve-mock-db port="8000":
    node scripts/generate-mock-data.mjs --out mock-data
    PYTHONPATH=server python3 -m advancedpf_server import --db mock-data/mock.db --from mock-data --generated mock-data/web-data --replace
    PYTHONPATH=server python3 -m advancedpf_server serve --db mock-data/mock.db --port {{port}} --no-sign-in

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

# Click through the dashboard on mock data, desktop and phone-sized (needs Playwright + Chromium)
test-browser:
    node test/e2e/dashboard.mjs
    node test/e2e/passkey.mjs

# Update the libraries and styles in web/vendor/ (after a version change, or a newly used Tailwind class)
libraries:
    npm ci --ignore-scripts --no-audit --no-fund
    node scripts/update-libraries.mjs

# Fetch S&P 500 annual returns and write to web/data/sp500_returns.json
fetch-index-returns:
    python3 scripts/fetch-index-returns.py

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
