# Finance Dashboard - Agent Context

> Concise guide for fresh agents working on this codebase

## CRITICAL Rules

- **Every change goes through `.claude/skills/review-change`**: a branch, tests, separate reviewers, green checks. The owner has asked Claude to look after the code and its quality, including pushing, reviewing and merging. Product decisions, and anything that changes numbers they already see, stay with the owner
- **Never read files in `data/`** — contains real financial data
- Add new charts at the bottom of the relevant section by default
- Use lowercase for all UI-facing text (chart labels, legend entries, axis ticks, tooltips) — exception: top-level section headers (e.g. "Net Worth", "Cash Flow", "Savings", "Taxes")
- Always use the theme's classified color scheme for all chart colors — never hardcode hex values. Available colors: `background`, `backgroundAlt`, `text`, `textSubtle`, `accent`, `accentAlt`, `chart1`–`chart5`, `chartWarn`, `chartAlarm`

## Mock data and tests

Agents work on fictional data only. Never read `data/`, never run `load-real-data` or `save-real-data`.

- `just serve-mock` — generate mock data into `mock-data/` and serve the dashboard on it (http://127.0.0.1:8000/). The server adds an `X-AdvancedPF-Data: mock` header.
- `just test` — JavaScript tests (`node --test`) and Python tests (`pytest`), all on mock data.
- `just test-browser` — clicks through the dashboard on mock data in Chromium (years, positions views, settings, themes), on a desktop and a phone-sized screen, and saves a screenshot of every step to `screenshots/` (needs Playwright). Look at the screenshots after a visual change: the test catches blank charts and things off the side of the screen, not ugly ones. When you add a control or chart, add it to `test/e2e/dashboard.mjs`. CI runs it against the dev server and the container, and keeps the screenshots as artifacts.
  - It also fails if an account name or amount leaves the page: in a request, the console or browser storage. Never log real values, not even while debugging.
  - `SCREENS=phone` runs one screen; `TODAY=2027-01-01` pretends it is another day.
- `node test/harness.mjs --help` — use the hosted app by hand on mock data, in situations such as `no-prices` (right after an import), in Chromium or WebKit (Safari's engine). It saves screenshots and a report of what each chart shows. `--check` runs them all. When a bug needed a situation that isn't there, add it to `SCENARIOS`.
- `just check` — everything above except Docker, before a pull request.
- `test/js/handWorked.test.mjs` — money calculations against answers worked out by hand. Add a case for every calculation you touch, with the expected number worked out first. Mark a known bug as a `todo` test.
- `just test-live` — asks the real market data services about public example funds. CI does this weekly and when the fetch scripts change, since offline tests can't notice a service changing its rules.
- `scripts/generate-mock-data.mjs` is deterministic (`--seed`, `--today`) and refuses to write into `data/`. When the data format changes, update it and its tests in the same change.
- `server/advancedpf_server/private.py` — the private database (`private.db`): files the browser encrypted, which the server can't open. Every save adds a version; nothing is removed. A new data file must be added to `DOCUMENTS` there and to `web/js/importFolder.js`.
- `server/advancedpf_server/web.py` — the hosted app's web server: serves `web/`, `/vault`, `/documents`, `/tickers` and `/data/*.json`. `just serve-mock-db` runs it on encrypted mock data and prints the public mock recovery key. A new market data file must be added to `DOCUMENTS` in `market.py`, or the server won't serve it. Logs must never contain amounts, account names or tickers.
- `server/advancedpf_server/market.py` — the readable market database (`market.db`): ticker symbols, daily prices as traded, fund details. Nothing private may go in it, not even a date or share count; `test_market.py` checks. Updates fetch only the days since the last one.
- `server/advancedpf_server/mcp_server.py` — the write-only MCP, a separate process with one tool that adds a card bill payment to `inbox.db` (`inbox.py`), encrypted with the vault's public key. Never add a tool or an answer that reads anything back or reveals what is stored.
- `web/js/vault.js` (encryption), `web/js/passkey.js` (WebAuthn `prf`), `web/js/dataSource.js` (loads and saves the files; also works with the plain files of `just serve`), `web/js/unlock.js` (unlock screen and Settings > Data), `web/js/importFolder.js` (checks a data folder before it's saved). Changing `PASSKEY_INPUT`, `VAULT_FORMAT`, or any label or purpose text in the first two makes existing encrypted data unreadable. Decrypted data and keys stay in page memory: never store, log or send them.
- `web/js/inbox.js` — opens the MCP's entries after unlocking, adds the clear ones to `credit.csv` and lists the rest for review. `web/js/entries.js` — the Entries page (the + button, hosted app only). `web/js/editFiles.js` — adding CSV rows, Settings > Data's file editor, earlier versions and the zip download. Save data files with `saveCheckedFiles`, so the import checks run first; the charts are redrawn when the page closes. To add a kind of entry, add it to `ENTRY_KINDS` and to `test/e2e/vault.mjs`.
- `test/e2e/vault.mjs` tests all of that with Chromium's stand-in passkey app. `web/passkey-test.html` checks a real device; `test/e2e/passkey.mjs` runs it.
- Read a data file with `readDataFile(path)`, never `fetch`, or it won't work on the hosted app.
- `just test-image` — builds the container image and checks it on mock data (needs Docker). CI does this on every pull request and publishes the image after a merge to `main`.
- The repository is public: commit no real numbers, account names, hostnames, addresses or secrets.

## Overview

Personal finance dashboard web app that visualizes financial data from CSV files. Built with Alpine.js and Chart.js for simplicity. Prioritizes clean, maintainable code over pixel-perfect replication of the original Python version.

**Original**: Python/pandas/matplotlib (main.py)
**New**: HTML/JS/Alpine.js/Chart.js (web/)

## Architecture

```
Data Flow: CSV → dataLoader → dataProcessing → charts → display
           files    (parse)     (classes/fns)  (Chart.js) (Alpine)
```

### Key Files

**web/index.html**: Main page. Alpine.js `dashboard()` app — owns all state (`netWorthData`, `incomeData`, `savingsData`, etc.), `loadData()`, and `renderCharts()`. Also contains all chart canvas elements and section HTML.

**web/js/config.js**: Data file paths (`CONFIG.dataPaths`), chart defaults.

**web/js/themes.js**: Theme system. Each theme has a `palette` and a `mapping` of purpose-based names to palette colors. `getTheme(name)` returns resolved `classified` colors. Add new mapping keys here when introducing new semantic colors.

**web/js/dataLoader.js**: Loads all CSVs in parallel via Papa Parse. Parses dates, booleans. Returns `rawData` object.

**web/js/dataProcessing.js**: Core logic — `SnapshotData`, `EventData`, `computeValueOverLast12Months()`, `computeAssetAllocation()`, `computeSavingsAllocation()`, `categorizeAccount()`, and many more (see Key Functions below).

**web/js/chart-\*.js**: One file per chart. Each exports a single `create*Chart(canvasId, data, classified, ...)` function. Destroy previous chart instance before creating new one.

**justfile**: Task runner. Tasks: `serve`, `fetch-prices`, `generate-fake-data`, `load-real-data`, `save-real-data`, `generate-pdf`.
**scripts/**: Data management scripts:
- `fetch-all.py` — wrapper that calls all fetch scripts in sequence
- `fetch-prices.py` — Fetches daily closing prices since the last run into `web/data/market.db`, and writes `prices/TICKER.json` and `sp500_returns.json` from it. Run by `just serve`.
- `fetch-position-info.py` — Fetches expense ratio + dividend yield per ticker from Yahoo Finance → `web/data/position_info.json`. Run by `just serve` and whenever `positions.csv` tickers change.
- `fetch-position-holdings.py` — Fetches underlying fund constituents + sector allocations → `web/data/position_holdings.json` and `web/data/position_sectors.json`.
- `classify-theme.js` — Theme color classification utility (dev helper).
- `generate-fake-data.js` — Generates fake CSV data for development.
- `load-real-data.sh` / `save-real-data.sh` — Sync real data with 1Password.

## Data Model

### Data Files (in data/) — DO NOT READ

- **cash.csv, property.csv, debt.csv, securities.csv**: Snapshot data (`date, account, value`)
- **credit.csv**: Event data — credit card bill payments by date (`date, account, value`; negative = paid). Card spending is tracked by whole bills, not individual purchases.
- **manifest.yaml**: Account metadata — YAML dict of accounts. Each key is an account name (matching `account` column in CSVs). Fields:
  - `type` — account type string, e.g. `cash`, `securities`, `property`, `debt`
  - `retirement` — boolean; marks account as a retirement account
  - `tax_treatment` — tax treatment for retirement accounts; known values: `roth ira`, `roth 401(k)`, `traditional ira`, `hsa`; if omitted, worked out from the account name (`/401k`, `/roth/ira`, `/hsa`), pre-tax unless it says roth or hsa; see `taxTreatmentOf()`
  - `debt_applies_to` — for `type: debt` accounts, the name of the asset account this debt is linked to (used for netting)
  - `title` — optional display name override; falls back to the account key if absent
  - `primary_residence_since` — YYYY-MM-DD date when the property became a primary residence (inclusive)
  - `primary_residence_until` — YYYY-MM-DD date when it stopped being a primary residence (inclusive); omit if still current
  - `investment_since` — YYYY-MM-DD date when the property became an investment property (inclusive)
  - `investment_until` — YYYY-MM-DD date when it stopped being an investment property (inclusive); omit if still current
- **income.csv**: Annual income/tax breakdown (`year, total_income, federal_income_tax, state_income_tax, social_security, medicare`)
- **savings.csv**: Annual savings contributions (`year, account, amount`; negative = withdrawal)
- **positions.csv**: Point-in-time holdings (`date, account, position, value`). Infrequent snapshots; forward-filled. `position` is a ticker symbol (e.g. `FXAIX`).
- **cash_spending.csv**: Cash spending transactions used for budget baseline tracking (YTD actuals vs. target).

Generated data files (in `web/data/`, not committed):
- `sp500_returns.json` — Annual S&P 500 returns (from `fetch-prices.py`)
- `position_info.json` — Expense ratio + dividend yield per ticker (from `fetch-position-info.py`)
- `position_holdings.json` — Underlying fund constituents per position (from `fetch-position-holdings.py`)
- `position_sectors.json` — Sector allocations per position (from `fetch-position-holdings.py`)
- `prices/TICKER.json` — Daily closing prices, as traded that day (from `fetch-prices.py`)

### Processing Classes

- **SnapshotData**: Point-in-time account values. Every account keeps its last balance until a newer entry, so closing one takes a last entry of 0. The accounts table says `last entry YYYY-MM` once a balance is 3 months old.
- **EventData**: Transaction/event records. Aggregates by month.

Both provide:
- `valueByMonth(months)`: Aggregate by month
- `valueByAccount()`: Current month by account
- `valueByAccountByMonth(months)`: (SnapshotData only) per-account values by month
- `changeByMonth(months)`: Month-over-month changes

### Key Functions

- **computePositionsData(rawPositions, manifest)**: Latest forward-filled value per (account, position) as of the viewed year; splits into `{ retirement, nonRetirement }` arrays of `{ label, value }` sorted by value descending.
- **computePositionsByAccount(rawPositions)**: Same, keyed by account.
- **computeValueOverLast12Months(sources)**: Combines sources, YoY comparison, 6-month rolling avg
- **computeSavingsAllocation(rows, manifest)**: Splits positive (savings) from negative (withdrawals) rows *before* aggregation. Returns `{ years, datasets, withdrawals }`.
- **computeAssetAllocation(sources, manifest)**: Asset breakdown by category for current month
- **computePortfolioPerformance(sources, manifest, savingsRows)**: Estimated yearly rate of return per investment category. Formula: (end − start − contributions) / |average of start and end|.
- **computeRetirementGrowth(sources, manifest, savingsRows)**: Cumulative contributions vs. total balance over time for retirement accounts.
- **computeRetirementTaxAllocation(sources, manifest)**: Current retirement account balances grouped by tax treatment (roth/traditional/hsa).
- **computeAccountsTable(sources, manifest, rawPositions)**: Current-month balance per account with metadata for the accounts table view.
- **computeUnderlyingPositions(positionsData, positionHoldings)**: Expands positions into their underlying fund constituents using `position_holdings.json`.
- **computeSectorPositions(positionsData, positionSectors)**: Aggregates position values by sector using `position_sectors.json`.
- **computeProgressHistory(rawData, manifest)**: Monthly aggregate snapshots for the ProjectionLab API integration.
- **distinctChartColors(classified, count)** (themes.js): A different color per series when a chart may have more than five.
- **categorizeAccount(account)**: Maps an account object `{type, retirement, primary_residence, investment_property}` → category string (e.g. `'retirement securities'`)
- **computeBudgetIncome(budgetConfig, prices, today)** (stockIncome.js): Salary, bonus, RSU, ESPP and 401(k) match per budget year
- **computeBudgetSavings(entries)**: Categorizes budget savings by account path → tax-treatment label
- **computeBudgetSpending(data)**: Normalizes baseline dict + discretionary array into `{ total, sections }`
- **computeBudgetTaxes(data, grossIncome)**: `expected_rate × grossIncome`
- **computeCashSpendingYTD(cashSpendingRows, year)**: Sums absolute spending values for a given calendar year from cash_spending.csv.
- **getAccountsWithMetadata(sources, manifest, currentMonthOnly, months)**: Returns accounts with manifest metadata applied and debts netted against linked assets.
- **rollingAverage(values, window)**: Calculates trailing rolling average
- **rollingAverageCentered(values, window)**: Calculates centered rolling average

## Dashboard Sections & Charts

### Net Worth
- **all time** (`netWorthChart`): Line chart, full history

### Net Worth (last twelve months / asset allocation)
- **last twelve months** (`netWorth12MonthsChart`): Overlapping bars, YoY
- **asset allocation** (`assetAllocationChart`): Pie chart with datalabels

### Cash Flow
- **income** (`incomeChart`): Bar chart, annual totals
- **credit card spending** (`creditSpendingChart`): Mixed — bars + 2 trailing avg lines

### Savings
- **rate** (`savingsChart`): Stacked bar by category; withdrawals shown as separate negative bar (`chartWarn` color). Savings rate % label above each bar.

### Budget
- **income sankey** (`budgetIncomeSankeyChart`): Sankey diagram loaded from `data/budget.yaml` (JS) + share prices for its stock income. Flows: income sources → gross income → savings → tax-treatment buckets; → taxes; → spending → baseline/discretionary → line items; → unaccounted. Overrun warning drawn via plugin when savings + spending + taxes > income.
- **progress** (`budgetProgressChart`): Horizontal stacked bar chart showing budget vs. actual spending per category for the current year.
- **baseline** (`budgetBaselineChart`): Line chart tracking cumulative YTD cash spending vs. target baseline over the course of the year.
- Budget data lives in `data/budget.yaml` (not committed). Income (`web/js/stockIncome.js`), savings, spending and taxes are all worked out in JS; the server only supplies share prices.
- `computeBudgetSavings(entries)`: categorizes savings by account path segments (hsa/401k/roth/ira → tax-treatment label).
- `computeBudgetSpending(data)`: handles flat dict (baseline) and `[{name, budget, value}]` array (discretionary); stores both `budget` and `spent` per item.
- `computeBudgetTaxes(data, grossIncome)`: `expected_rate × grossIncome`.
- Projected year bars: income chart shows dashed outline bar; savings chart shows dashed stacked bars for planned-remaining per category; taxes chart shows single dashed box for expected total. All use `afterDraw` plugin pattern — no extra datasets for income/taxes (avoids bar-width issues), extra datasets with `_projected` flag for savings stacks.

### Taxes
- **rate** (`taxesChart`): Stacked bar — federal / state / social security / medicare. Effective rate % label above each bar. Accepts optional `projectedTax` for dashed box overlay on budget year.

### Performance
- **net worth growth** (`netWorthGrowthChart`): Line chart, YoY % change by month + dashed 12-month moving avg. Starts 1 year after earliest net worth data.
- **portfolio performance** (`portfolioPerformanceChart`): Grouped bar chart by year. Estimated rate of return for `retirement securities`, `investment property`, `securities` vs. S&P 500 benchmark line. Formula: (end − start − contributions) / |average of start and end|. Investment property netted against linked debt.

### Retirement
- **growth** (`retirementGrowthChart`): Stacked area line chart showing cumulative contributions vs. total retirement balance over time.
- **tax allocation** (`retirementTaxAllocationChart`): Pie chart showing current retirement balance split by tax treatment (roth/traditional/hsa).

### Positions
- **positions**: Multi-view treemap system. `createPositionsChart()` renders to different canvases depending on context:
  - Interactive single-view mode: `positionsSingleChart` — toggles between overall/retirement/non-retirement/underlying/sectors views
  - Print/PDF mode (5 separate charts): `allPositionsChart`, `retirementPositionsChart`, `nonRetirementPositionsChart`, `positionsUnderlyingPrintChart`, `positionsSectorsPrintChart`
  - Sized by value; tooltip shows expense ratio and dividend yield from `web/data/position_info.json`
  - Underlying holdings use `web/data/position_holdings.json`; sector data uses `web/data/position_sectors.json`

## Common Tasks

### Add a New Chart

1. Create `web/js/chart-myChart.js` with a `createMyChart(canvasId, data, classified)` function
2. Add `<script src="js/chart-myChart.js"></script>` in `index.html` head (inline scripts are blocked)
3. Add canvas + section HTML in `index.html` — **at the bottom of the relevant section**
4. Add state variable in `dashboard()` (e.g. `myChartData: null`)
5. Compute data in `loadData()`, store in state
6. Call `createMyChart(...)` in `renderCharts()`
7. Always use `classified.*` colors — never hardcode hex

### Modify Data Processing

1. Update logic in `web/js/dataProcessing.js`
2. Validate with `just serve` and check browser console

### Add a New Data Source

1. Add path to `CONFIG.dataPaths` in `config.js`
2. Add to `Promise.all` in `dataLoader.js` and include in return object
3. Process in `loadData()` in `index.html`

### Add a New Theme Color (semantic mapping)

1. Add the key to every theme's `mapping` in `themes.js`, picking a palette color
2. It will automatically be available as `classified.myNewKey` everywhere

### Debug Data Issues

1. Check browser console for validation warnings
2. `validateData()` in `dataLoader.js` checks manifest completeness
3. Common issue: account in CSV not in manifest.csv

## Theme / Color System

Defined in `web/js/themes.js`. Each theme has:
- `palette`: color families with shades 100–900
- `mapping`: purpose → `'family.shade'` (e.g. `'pacific_cyan.600'`)

`getTheme(name)` resolves the mapping into `classified` — a flat object of resolved hex values.

**Always use `classified.*` in chart files.** Never hardcode colors.

Semantic mapping keys:
| Key | Purpose |
|-----|---------|
| `background` / `backgroundAlt` | Chart/tooltip backgrounds |
| `text` / `textSubtle` | Labels, ticks, legend |
| `textDark` / `textDarkSubtle` | Labels for use on light backgrounds (defined in themes, currently unused in charts) |
| `accent` / `accentAlt` | UI highlights |
| `chart1`–`chart5` | Primary chart series colors |
| `chartWarn` | Notable callouts (e.g. withdrawals) |
| `chartAlarm` | Negative/critical values |

## Design Principles

**Simplicity**: Clean code > exact Python replication
**No Build**: Plain scripts, no webpack/babel/etc
**Nothing from other sites**: the page's content policy blocks them. Libraries are copies in `web/vendor/`
**One file per chart**: Each `chart-*.js` is self-contained
**Lowercase UI text**: Chart labels, legends, tooltips — lowercase always (except section headers)
**Theme-aware**: All colors via `classified.*`, never hardcoded

## Edge Cases

**Missing months in data**: each account keeps its last balance (SnapshotData), also when only some accounts were updated
**Debt application**: Manifest's `debt_applies_to` links debt to assets
**Primary residence**: Takes precedence in categorization over property type
**Year boundaries**: Rolling avg may have nulls for first N-1 values
**Credit cards**: Excluded from net worth (tracked separately to avoid double-counting)
**Savings withdrawals**: Negative rows in savings.csv are split out *before* aggregation — they don't reduce the savings total, only appear as a negative bar

## Dependencies

Versions are in `package.json`, and the copies the page loads are in `web/vendor/`. After changing a version, **or using a Tailwind class the page didn't use before**, run `just libraries` and commit the result (CI checks it).

- Alpine.js 3.x and its focus plugin: Reactivity
- Chart.js 4.x, with the datalabels, treemap and sankey plugins: Charts
- Papa Parse 5.x: CSV parsing
- js-yaml 4.x: YAML parsing
- Tailwind CSS 3.x: Styles, built into `web/vendor/tailwind.css`

## Quick Start for New Agent

1. Read this file (you are here)
2. Read `web/index.html` — understand sections, state, `loadData()`, `renderCharts()`
3. Skim `web/js/dataProcessing.js` — understand data classes and key functions
4. Look at an existing `web/js/chart-*.js` for chart patterns
5. Validate changes: `just serve` and visit localhost:8000
