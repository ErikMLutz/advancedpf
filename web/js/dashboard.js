document.addEventListener('alpine:init', () => {
    Alpine.data('dashboard', () => {
        // themes.js pre-loads the default theme synchronously, so getTheme() works here
        // before the async initThemes() call in init() has resolved.
        const DEFAULT_SCHEME = 'pacificMist_dark';
        const _initial = getTheme(DEFAULT_SCHEME);
        // Cache of parsed/fetched inputs so switching years doesn't re-download and re-parse everything.
        // (Plain closure object — deliberately not reactive.)
        const cache = {};
        const cached = async (key, load) => (key in cache ? cache[key] : (cache[key] = await load()));
        const cachedJson = (url, fallback = null) => cached(url, async () => {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            return resp.json();
        }).catch(e => { delete cache[url]; throw e; });

        return {
        currentScheme: DEFAULT_SCHEME,
        backgroundColor: _initial.classified.background,
        textColor: _initial.classified.text,
        theme: {
            name: _initial.name,
            colors: _initial.colors,
            classified: { ..._initial.classified }
        },
        settingsOpen: false,
        usesVault: false,
        entriesOpen: false,
        reviewCount: 0, // card payments waiting for the owner
        printMode: false,
        loading: true,
        loadingProgress: 0,
        netWorthData: null,
        netWorthProjectionEnabled: false,
        netWorth12MonthsData: null,
        assetAllocationData: null,
        netWorthGrowthData: null,
        netWorthGrowthSince: 2016,
        portfolioPerformanceSince: 2022,
        savingsSince: 2022,
        portfolioPerformanceData: null,
        indexReturnsData: null,
        incomeData: null,
        creditSpendingData: null,
        creditByYearData: null,
        savingsData: null,
        retirementTaxData: null,
        retirementGrowthData: null,
        positionsData: null,
        positionInfoData: null,
        positionHoldingsData: null,
        positionSectorsData: null,
        underlyingPositionsData: null,
        sectorPositionsData: null,
        positionsView: 'overall',
        accountsData: null,
        budgetData: null,
        cashSpendingData: null,
        rawData: null,
        selectedYear: String(new Date().getFullYear()),
        availableYears: [],
        dataLoadError: null,
        allThemes: {},
        themeMapping: {},
        themePalette: {},
        newColorName: '',
        newColorHex: '#808080',
        newColorNameError: '',
        themeCopied: false,
        themeApplied: false,

        get hasError() {
            return this.dataLoadError !== null && this.dataLoadError !== undefined && this.dataLoadError !== '';
        },

        // Page-selector style window: up to 2 years either side of the selected year,
        // with '…' markers when more years exist beyond the window.
        get yearPages() {
            const years = this.availableYears;
            const idx = years.indexOf(this.selectedYear);
            if (idx === -1) return [];
            const lo = Math.max(0, idx - 2), hi = Math.min(years.length - 1, idx + 2);
            const pages = [];
            if (lo > 0) pages.push({ ellipsis: true, key: 'l' });
            for (let i = lo; i <= hi; i++) pages.push({ year: years[i], key: years[i] });
            if (hi < years.length - 1) pages.push({ ellipsis: true, key: 'r' });
            return pages;
        },

        // The year shown in the budget section; null when that year has no budget data.
        get budgetYear() {
            return this.budgetData?.[this.selectedYear] ? this.selectedYear : null;
        },

        // Budget years not yet settled in income.csv, ascending — drawn as projections on the
        // year-axis charts regardless of which year is being viewed.
        projectedYears() {
            if (!this.budgetData) return [];
            const incomeYears = this.incomeData?.years || [];
            return Object.keys(this.budgetData).filter(y => !incomeYears.includes(y)).sort();
        },

        // Overlay a centered "no data" label on a chart's container (created on demand,
        // toggled by `empty`). The container must be position:relative, as the budget ones are.
        setNoData(canvasId, empty, why = 'no data') {
            const canvas = document.getElementById(canvasId);
            if (!canvas?.parentElement) return;
            const id = `${canvasId}-nodata`;
            let el = document.getElementById(id);
            if (!el) {
                el = document.createElement('div');
                el.id = id;
                el.className = 'font-light';
                el.setAttribute('role', 'status');
                el.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;pointer-events:none;';
                canvas.parentElement.appendChild(el);
            }
            el.textContent = empty ? why : '';
            el.style.color = this.theme.classified.textSubtle;
            el.style.display = empty ? 'flex' : 'none';
        },

        async setYear(year) {
            if (!year || year === this.selectedYear) return;
            await this.reload(year);
        },

        /** Draw the charts again if something was saved since. */
        async showChanges() {
            if (!dataSource.changed || this.loading) return;
            dataSource.changed = false;
            for (const key of ['rawData', 'budgetConfig', 'budgetIncome']) delete cache[key];
            await this.reload(this.selectedYear);
        },

        /** Wait until the budget section is shown or hidden as it should be: a chart drawn in a hidden one has no size, and can stay blank. */
        async sectionsShown() {
            await this.$nextTick();
            // Alpine hides at once, but reveals on a timer that can fire after $nextTick. Look, rather than count on an order.
            const section = document.getElementById('budget-section');
            const ready = () => (section.offsetHeight > 0) === (!this.hasError && !!this.budgetYear);
            for (let i = 0; i < 100 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 10));
        },

        async reload(year) {
            // Update the button and show the loading screen immediately, then yield two
            // frames so the browser paints both before the heavy reload blocks the thread.
            this.selectedYear = year;
            window.viewYear = parseInt(year);
            this.loadingProgress = 0;
            this.loading = true;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            await this.loadData();
            await this.sectionsShown();
            this.renderCharts();
            this.loadingProgress = 100;
            this.loading = false;
        },

        async init() {
            this.loading = true;
            this.loadingProgress = 0;

            await initThemes();
            this.allThemes = getAllThemes();
            this.loadTheme();

            // Keep --theme-bg in sync for the @media print html/body background rule,
            // which fills the page canvas below the last content element.
            const syncBgColor = (val) => {
                document.documentElement.style.setProperty('--theme-bg', val);
            };
            syncBgColor(this.backgroundColor);
            this.$watch('backgroundColor', syncBgColor);

            await dataSource.ready; // on the server, the data has to be unlocked first
            this.usesVault = dataSource.mode === 'vault';
            this.reviewCount = inbox.review.length;
            dataSource.changed = false; // the charts are about to be drawn from the newest data
            for (const page of ['entriesOpen', 'settingsOpen']) this.$watch(page, open => open || this.showChanges());
            const settings = await readPrivateSettings();
            this.plApiKey = settings.plApiKey || '';
            this.plTodayMeta = settings.plTodayMeta || null;

            await this.loadData();
            await this.sectionsShown();
            this.renderCharts();

            this.loadingProgress = 100;
            await new Promise(resolve => setTimeout(resolve, 200));
            this.loading = false;
        },

        loadTheme() {
            // Mutate in-place rather than replacing this.theme entirely.
            // Replacing the reactive object causes Alpine to temporarily strip all
            // inline styles (including the loading overlay's display:none) while
            // it re-creates the reactive proxy — which briefly shows the loading screen.
            const newTheme = getTheme(this.currentScheme);
            this.theme.classified = newTheme.classified;
            this.theme.name = newTheme.name;
            this.theme.colors = newTheme.colors;
            this.backgroundColor = newTheme.classified.background;
            this.textColor = newTheme.classified.text;

            // Initialize theme mapping and palette for editing
            // Palette must be set before mapping: Alpine re-renders between assignments,
            // and the mapping editor template looks up getThemePalette()[family]. If mapping
            // is updated first with new family names while palette still has old families,
            // every swatch expression crashes with "undefined is not an object".
            const themeObj = THEMES[this.currentScheme];
            this.themePalette = JSON.parse(JSON.stringify(themeObj.palette));
            this.themeMapping = { ...themeObj.mapping };
            this.newColorName = '';
            this.newColorHex = '#808080';
            this.newColorNameError = '';
        },

        async loadData() {
            try {
                // Load all CSV files
                const rawData = await cached('rawData', loadAllData);
                this.rawData = rawData;

                // Create data source objects (matching main.py structure)
                const cash = new SnapshotData('cash', rawData.cash);
                const property = new SnapshotData('property', rawData.property);
                const debt = new SnapshotData('debt', rawData.debt);
                const securities = new SnapshotData('securities', rawData.securities);
                const credit = new EventData('credit', rawData.credit);

                // Combine sources (exclude credit from net worth)
                const sources = [cash, property, debt, securities];

                // Find the actual date range from the data
                const allDates = [
                    ...rawData.cash.map(d => d.date),
                    ...rawData.property.map(d => d.date),
                    ...rawData.debt.map(d => d.date),
                    ...rawData.securities.map(d => d.date)
                ];

                if (allDates.length === 0) {
                    throw new Error('No data found in CSV files');
                }

                const minDate = new Date(Math.min(...allDates));
                const maxDate = new Date(Math.max(...allDates));

                // Calculate months between min and max
                const monthsDiff = (maxDate.getFullYear() - minDate.getFullYear()) * 12 +
                                  (maxDate.getMonth() - minDate.getMonth()) + 1;

                // Get data for all months in the actual range
                const monthSkeleton = createMonthSkeleton(monthsDiff);
                const monthValues = monthSkeleton.map(month => {
                    let total = 0;
                    sources.forEach(source => {
                        const monthData = source.valueByMonth(monthsDiff);
                        const dataPoint = monthData.find(d => d.month === month);
                        if (dataPoint) {
                            if (!isFinite(dataPoint.value)) {
                                console.warn(`[net worth] non-finite value in source "${source.sourceName}" for ${month}`);
                            }
                            total += dataPoint.value;
                        }
                    });
                    if (!isFinite(total)) {
                        // Names of the sources only: the console is no place for real balances.
                        const broken = sources.filter(source =>
                            !isFinite(source.valueByMonth(monthsDiff).find(d => d.month === month)?.value ?? 0));
                        console.error(`[net worth] total for ${month} is not a number, because of:`, broken.map(b => b.sourceName).join(', '));
                    }
                    return { month, value: total };
                });

                // Filter to remove leading and trailing zeros, but keep zeros in the middle
                // Find first and last non-zero values
                const firstNonZeroIndex = monthValues.findIndex(d => d.value !== 0);
                const lastNonZeroIndex = monthValues.map(d => d.value !== 0).lastIndexOf(true);

                if (firstNonZeroIndex === -1) {
                    throw new Error('No non-zero data found');
                }

                // Keep data from first to last non-zero value (inclusive)
                const filteredData = monthValues.slice(firstNonZeroIndex, lastNonZeroIndex + 1);

                // Compute categorized breakdowns for verbose mode
                // Get all account-level data with categorization
                const accountsWithMetadata = getAccountsWithMetadata(sources, rawData.manifest, false, monthsDiff);

                // Group by month and category
                const categoryBreakdowns = {};
                filteredData.forEach(monthData => {
                    const month = monthData.month;
                    const breakdown = {};

                    // Get all accounts for this month
                    const monthAccounts = accountsWithMetadata.filter(a => a.month === month);

                    // Sum by category
                    monthAccounts.forEach(account => {
                        if (!breakdown[account.category]) {
                            breakdown[account.category] = 0;
                        }
                        breakdown[account.category] += account.value;
                    });

                    categoryBreakdowns[month] = breakdown;
                });

                const nwMonths = filteredData.map(d => d.month);
                const nwValues = filteredData.map(d => d.value);

                // Projection is computed after budget loads (needs savings goal)
                const projection = null;

                this.netWorthData = {
                    months: nwMonths,
                    values: nwValues,
                    categoryBreakdowns: categoryBreakdowns,
                    projection
                };

                // Compute YoY net worth growth % by month
                const monthValueMap = {};
                filteredData.forEach(d => { monthValueMap[d.month] = d.value; });
                this.netWorthGrowthData = filteredData
                    .map(d => {
                        const [year, mon] = d.month.split('-');
                        const prevMonth = `${parseInt(year) - 1}-${mon}`;
                        if (!(prevMonth in monthValueMap)) return null;
                        const prevValue = monthValueMap[prevMonth];
                        if (prevValue === 0) return null;
                        return { month: d.month, growth: (d.value - prevValue) / prevValue * 100 };
                    })
                    .filter(d => d !== null);

                // Calculate 12-month net worth with year-over-year comparison
                this.netWorth12MonthsData = computeValueOverLast12Months(sources);

                // Calculate asset allocation
                this.assetAllocationData = computeAssetAllocation(sources, rawData.manifest);

                // Process income data (already in year/value format, just sort by year)
                // Schema: year, total_income, federal_income_tax, state_income_tax
                const sortedIncome = [...rawData.income].sort((a, b) => a.year - b.year);
                this.incomeData = {
                    years: sortedIncome.map(d => String(d.year)),
                    values: sortedIncome.map(d => d.total_income),
                    federalTax: sortedIncome.map(d => d.federal_income_tax),
                    stateTax: sortedIncome.map(d => d.state_income_tax),
                    socialSecurity: sortedIncome.map(d => d.social_security),
                    medicare: sortedIncome.map(d => d.medicare)
                };

                // Credit card spending: last 12 months with trailing averages
                this.creditSpendingData = computeValueOverLast12Months([credit]);

                // Credit card spending summed by calendar year (negative values = spending)
                const creditByYear = {};
                rawData.credit.forEach(row => {
                    const year = String(row.date.getFullYear());
                    creditByYear[year] = (creditByYear[year] || 0) + row.value;
                });
                this.creditByYearData = creditByYear;

                // Cash spending (checks, Venmo, etc.) as EventData for budget baseline chart
                this.cashSpendingData = new EventData('cashSpending', rawData.cashSpending);

                // Savings by year and category
                this.savingsData = computeSavingsAllocation(rawData.savings, rawData.manifest);

                // Portfolio performance by category (estimated yearly rate of return)
                this.portfolioPerformanceData = computePortfolioPerformance(sources, rawData.manifest, rawData.savings);

                // S&P 500 monthly YoY data (pre-generated by scripts/fetch-prices.py)
                try {
                    this.indexReturnsData = await cachedJson('data/sp500_returns.json');
                } catch (e) {
                    console.warn('Could not load S&P 500 index data:', e);
                    this.indexReturnsData = null;
                }

                // Retirement accounts by tax treatment
                this.retirementTaxData = computeRetirementTaxAllocation(sources, rawData.manifest);

                // Retirement growth: cumulative contributions vs total balance
                this.retirementGrowthData = computeRetirementGrowth(sources, rawData.manifest, rawData.savings);

                // Positions treemap (latest forward-filled values, split by retirement)
                this.positionsData = computePositionsData(rawData.positions, rawData.manifest);

                // Position info (pre-generated by scripts/fetch-position-info.py)
                try {
                    this.positionInfoData = await cachedJson('data/position_info.json');
                } catch (e) {
                    console.warn('Could not load position info data:', e);
                    this.positionInfoData = null;
                }

                // Position holdings + sectors (pre-generated by scripts/fetch-position-holdings.py)
                try {
                    [this.positionHoldingsData, this.positionSectorsData] = await Promise.all([
                        cachedJson('data/position_holdings.json').catch(() => null),
                        cachedJson('data/position_sectors.json').catch(() => null),
                    ]);
                } catch (e) {
                    console.warn('Could not load position holdings/sectors data:', e);
                    this.positionHoldingsData = null;
                    this.positionSectorsData = null;
                }

                if (this.positionsData) {
                    // Without the lists of what funds hold, these views would only repeat the funds.
                    // A download in which every lookup failed leaves a file with nothing in it.
                    const hasAny = lists => Object.values(lists ?? {}).some(list => Object.keys(list ?? {}).length);
                    this.underlyingPositionsData = hasAny(this.positionHoldingsData) && computeUnderlyingPositions(
                        this.positionsData, this.positionHoldingsData
                    );
                    this.sectorPositionsData = hasAny(this.positionSectorsData) && computeSectorPositions(
                        this.positionsData, this.positionSectorsData
                    );
                }

                // Accounts table (current balances, split by retirement)
                this.accountsData = computeAccountsTable(sources, rawData.manifest, rawData.positions);

                // Budget: budget.yaml, plus the share prices its stock income depends on
                try {
                    const budgetConfig = await cached('budgetConfig', async () =>
                        jsyaml.load(await readDataFile(CONFIG.dataPaths.budgetConfig))).catch(() => null);
                    const budgetIncome = await cached('budgetIncome', async () => {
                        const prices = Object.fromEntries(await Promise.all(stockIncomeTickers(budgetConfig).map(async ticker =>
                            [ticker, await cachedJson(`${CONFIG.dataPaths.prices}${encodeURIComponent(ticker)}.json`).catch(() => null)])));
                        return computeBudgetIncome(budgetConfig, prices, new Date().toLocaleDateString('en-CA'));
                    });

                    if (budgetConfig) {
                        const allYears = new Set([
                            ...Object.keys(budgetIncome || {}),
                            ...Object.keys((budgetConfig?.budgets) || {})
                        ]);
                        this.budgetData = {};
                        const realYear = String(new Date().getFullYear());

                        // Once a year's taxes are recorded in income.csv, use them instead of
                        // the expected-rate estimate.
                        const actualTaxes = (year) => {
                            const i = this.incomeData.years.indexOf(year);
                            if (i < 0) return null;
                            const total = (this.incomeData.federalTax[i] || 0)
                                + (this.incomeData.stateTax[i] || 0)
                                + (this.incomeData.socialSecurity[i] || 0)
                                + (this.incomeData.medicare[i] || 0);
                            if (!(total > 0)) return null;
                            const gross = this.incomeData.values[i] || budgetIncome?.[year]?.income?.total || 0;
                            return { total, rate: gross > 0 ? total / gross : 0 };
                        };
                        for (const year of allYears) {
                            const cfg = budgetConfig?.budgets?.[year];
                            // Past years are settled: planned = what actually happened.
                            // Current/future years: planned = max(goal, actual), so overruns count
                            // but goals that haven't been hit yet still hold their full amount.
                            const isPast = year < realYear;

                            // Actual credit + cash spending for this calendar year
                            const creditYTD = rawData.credit
                                .filter(r => String(r.date.getFullYear()) === year)
                                .reduce((sum, r) => sum + Math.abs(r.value), 0);
                            const cashSpendingYTD = computeCashSpendingYTD(rawData.cashSpending, year);

                            const spending = computeBudgetSpending(cfg?.spending, isPast);
                            const discSpent = Object.values(spending.sections.discretionary?.items || {})
                                .reduce((sum, i) => sum + (i.spent || 0), 0);
                            applyBaselineActual(spending, creditYTD + cashSpendingYTD - discSpent, isPast);

                            this.budgetData[year] = {
                                income: budgetIncome?.[year]?.income || null,
                                missingPrice: !!budgetIncome?.[year]?.missingPrice,
                                savings: cfg?.savings ? computeBudgetSavings(cfg.savings, isPast) : null,
                                spending,
                                taxes: actualTaxes(year) || computeBudgetTaxes(
                                    cfg?.taxes,
                                    budgetIncome?.[year]?.income?.total || 0
                                ),
                                creditYTD,
                                cashSpendingYTD
                            };
                        }
                    } else {
                        this.budgetData = null;
                    }
                } catch (e) {
                    console.warn('Could not load budget data:', e);
                    this.budgetData = null;
                }

                // Compute net worth projection now that budget savings goal is available.
                // Build a per-year map of remaining savings so each projected month uses its own year's goal.
                {
                    const budgetSavingsByYear = {};
                    if (this.budgetData) {
                        Object.entries(this.budgetData).forEach(([year, data]) => {
                            if (data?.savings) {
                                budgetSavingsByYear[year] = (data.savings.totalPlanned ?? data.savings.totalGoal ?? 0) - (data.savings.total || 0);
                            }
                        });
                    }
                    this.netWorthData.projection = computeNetWorthProjection(
                        nwMonths, nwValues, rawData.savings,
                        Object.keys(budgetSavingsByYear).length > 0 ? budgetSavingsByYear : null
                    );
                }

                // Years with data: net worth history, income, savings, and budgets
                const yearSet = new Set([
                    ...nwMonths.map(m => m.split('-')[0]),
                    ...this.incomeData.years,
                    ...this.savingsData.years,
                    ...Object.keys(this.budgetData || {})
                ]);
                const realYear = String(new Date().getFullYear());
                // Computed once (at the real current year) so it doesn't shrink when viewing a past year
                if (this.availableYears.length === 0) {
                    const years = new Set([...yearSet].filter(y => /^\d{4}$/.test(y)));
                    years.add(realYear);
                    this.availableYears = [...years].sort();
                }

                this.dataLoadError = null;

            } catch (error) {
                console.error('Failed to load data:', error);
                this.dataLoadError = error.message;
                this.netWorthData = null;
            }
        },

        renderCharts() {
            try {
                // Only render if data loaded successfully
                if (this.netWorthData && this.dataLoadError === null) {
                    createAllTimeNetWorthChart(
                        'netWorthChart',
                        this.netWorthData,
                        this.theme.classified,
                        this.netWorthData.categoryBreakdowns,
                        this.netWorthProjectionEnabled ? this.netWorthData.projection : null
                    );
                }

                if (this.netWorth12MonthsData && this.dataLoadError === null) {
                    create12MonthNetWorthChart(
                        'netWorth12MonthsChart',
                        this.netWorth12MonthsData,
                        this.theme.classified
                    );
                }

                if (this.assetAllocationData && this.dataLoadError === null) {
                    createAssetAllocationChart(
                        'assetAllocationChart',
                        this.assetAllocationData,
                        this.theme.classified,
                        this.printMode
                    );
                }

                if (this.incomeData && this.dataLoadError === null) {
                    const projectedIncomes = this.budgetData
                        ? Object.keys(this.budgetData)
                            .filter(y => !this.incomeData.years.includes(y))
                            .sort()
                            .map(y => ({ year: y, value: this.budgetData[y]?.income?.total || 0 }))
                        : [];
                    createIncomeChart(
                        'incomeChart',
                        this.incomeData,
                        this.theme.classified,
                        projectedIncomes
                    );
                }

                if (this.creditSpendingData && this.dataLoadError === null) {
                    createCreditSpendingChart(
                        'creditSpendingChart',
                        this.creditSpendingData,
                        this.theme.classified
                    );
                }

                if (this.incomeData && this.dataLoadError === null) {
                    const effectiveRates = this.incomeData.years.map((_, i) => {
                        const income = this.incomeData.values[i];
                        if (!income) return null;
                        const totalTax = (this.incomeData.federalTax[i] || 0)
                            + (this.incomeData.stateTax[i] || 0)
                            + (this.incomeData.socialSecurity[i] || 0)
                            + (this.incomeData.medicare[i] || 0);
                        return Math.round(totalTax / income * 100);
                    });

                    const projectedTax = this.projectedYears()
                        .filter(y => this.budgetData[y]?.taxes?.total)
                        .map(y => ({
                            year: y,
                            total: this.budgetData[y].taxes.total,
                            rate: this.budgetData[y].taxes.rate
                        }));

                    createTaxesChart(
                        'taxesChart',
                        this.incomeData,
                        this.theme.classified,
                        effectiveRates,
                        projectedTax
                    );
                }

                if (this.retirementTaxData && this.retirementTaxData.length > 0 && this.dataLoadError === null) {
                    createRetirementTaxAllocationChart(
                        'retirementTaxAllocationChart',
                        this.retirementTaxData,
                        this.theme.classified
                    );
                }

                if (this.retirementGrowthData && this.dataLoadError === null) {
                    createRetirementGrowthChart(
                        'retirementGrowthChart',
                        this.retirementGrowthData,
                        this.theme.classified
                    );
                }

                if (this.savingsData && this.dataLoadError === null) {
                    const since = String(this.savingsSince || 0);
                    const indices = this.savingsData.years
                        .map((y, i) => ({ y, i }))
                        .filter(({ y }) => y >= since);
                    let filteredSavings = {
                        years: indices.map(({ y }) => y),
                        datasets: this.savingsData.datasets.map(ds => ({
                            ...ds,
                            data: indices.map(({ i }) => ds.data[i])
                        })),
                        withdrawals: indices.map(({ i }) => this.savingsData.withdrawals[i])
                    };

                    // Projected savings from budget config (every year not yet in income.csv)
                    const projectedSavings = this.projectedYears()
                        .filter(y => this.budgetData[y]?.savings)
                        .map(y => {
                            const yearData = this.budgetData[y];
                            return {
                                year: y,
                                by_category: yearData.savings.by_category,
                                total: yearData.savings.totalPlanned ?? yearData.savings.totalGoal,
                                projectedIncome: yearData.income?.total || null
                            };
                        });
                    // Ensure projected years appear in filteredSavings (they may have no savings.csv data yet)
                    projectedSavings.forEach(p => {
                        if (!filteredSavings.years.includes(p.year) && p.year >= since) {
                            filteredSavings = {
                                years: [...filteredSavings.years, p.year],
                                datasets: filteredSavings.datasets.map(ds => ({
                                    ...ds, data: [...ds.data, 0]
                                })),
                                withdrawals: [...filteredSavings.withdrawals, 0]
                            };
                        }
                    });

                    const incomeByYear = {};
                    if (this.incomeData) {
                        this.incomeData.years.forEach((year, i) => {
                            incomeByYear[year] = this.incomeData.values[i];
                        });
                    }
                    const savingsRates = filteredSavings.years.map((year, yearIdx) => {
                        // For the projected year use planned totals / projected income
                        const proj = projectedSavings.find(p => p.year === year);
                        if (proj) {
                            if (!proj.projectedIncome || !proj.total) return null;
                            // Target + any oversave: each category counts as max(goal, saved so far)
                            const csvByCategory = {};
                            filteredSavings.datasets.forEach(ds => { csvByCategory[ds.category] = ds.data[yearIdx] || 0; });
                            const projectedTotal = Object.entries(proj.by_category).reduce((sum, [cat, e]) => {
                                const goal = e?.goal ?? (typeof e === 'number' ? e : 0);
                                const saved = Math.max(csvByCategory[cat] || 0, (e && typeof e === 'object' ? e.value : 0) || 0);
                                return sum + Math.max(goal, saved);
                            }, 0);
                            return Math.round(projectedTotal / proj.projectedIncome * 100);
                        }
                        const income = incomeByYear[year];
                        if (!income) return null;
                        const positive = filteredSavings.datasets.reduce(
                            (sum, ds) => sum + (ds.data[yearIdx] || 0), 0
                        );
                        return Math.round(positive / income * 100);
                    });

                    createSavingsChart(
                        'savingsChart',
                        filteredSavings,
                        this.theme.classified,
                        savingsRates,
                        projectedSavings
                    );
                }

                // Drawn even when empty (the first year has nothing to compare with), so that switching
                // years doesn't leave the previous year's line behind.
                if (this.netWorthGrowthData && this.dataLoadError === null) {
                    const since = String(this.netWorthGrowthSince || 0);
                    const filtered = this.netWorthGrowthData.filter(d => d.month.split('-')[0] >= since);
                    createNetWorthGrowthChart(
                        'netWorthGrowthChart',
                        filtered,
                        this.theme.classified
                    );
                    this.setNoData('netWorthGrowthChart', filtered.length === 0);
                }

                this.drawPositions();

                if (this.portfolioPerformanceData && this.portfolioPerformanceData.years.length > 0 && this.dataLoadError === null) {
                    const since = String(this.portfolioPerformanceSince || 0);
                    const indices = this.portfolioPerformanceData.years
                        .map((y, i) => ({ y, i }))
                        .filter(({ y }) => y >= since);
                    const filteredPerf = {
                        years: indices.map(({ y }) => y),
                        categories: this.portfolioPerformanceData.categories,
                        data: Object.fromEntries(
                            this.portfolioPerformanceData.categories.map(cat => [
                                cat,
                                indices.map(({ i }) => this.portfolioPerformanceData.data[cat][i])
                            ])
                        ),
                        debug: this.portfolioPerformanceData.debug
                            ? Object.fromEntries(
                                this.portfolioPerformanceData.categories.map(cat => [
                                    cat,
                                    indices.map(({ i }) => this.portfolioPerformanceData.debug[cat]?.[i])
                                ])
                            )
                            : undefined
                    };
                    createPortfolioPerformanceChart(
                        'portfolioPerformanceChart',
                        filteredPerf,
                        this.theme.classified,
                        this.indexReturnsData
                    );
                }
                // Budget section — shows the selected year only; clears when that year has no budget
                if (this.budgetData && this.dataLoadError === null) {
                    const latestYear = this.budgetYear;
                    const latestData = latestYear ? this.budgetData[latestYear] : null;
                    if (latestData?.income) {
                        createBudgetIncomeSankeyChart(
                            'budgetIncomeSankeyChart',
                            latestData.income,
                            latestData.savings,
                            latestData.spending,
                            latestData.taxes,
                            this.theme.classified
                        );
                    } else if (window.budgetIncomeSankeyChart?.destroy) {
                        window.budgetIncomeSankeyChart.destroy();
                        window.budgetIncomeSankeyChart = null;
                    }
                    this.setNoData('budgetIncomeSankeyChart', !latestData?.income, !latestData ? undefined : latestData.missingPrice
                        ? 'a share price your stock income needs is missing. after an import this can take 15 minutes; then reload the page. '
                            + 'if it stays like this, check the tickers in budget.yaml.'
                        : 'could not work out the income in budget.yaml for this year.');

                    // Savings progress chart (empty rows just clears the chart)
                    const savingsRows = Object.entries(latestData?.savings?.by_category || {}).map(([category, item]) => ({
                        label: category,
                        annualBudget: item.goal  || 0,
                        actual:       item.value || 0,
                        type: 'savings',
                    }));
                    createBudgetProgressChart('budgetSavingsProgressChart', savingsRows, this.theme.classified);
                    this.setNoData('budgetSavingsProgressChart', savingsRows.length === 0);

                    // Spending progress chart
                    const discItems = latestData?.spending?.sections?.discretionary?.items || {};
                    const spendingRows = Object.entries(discItems).map(([label, item]) => ({
                        label, annualBudget: item.budget || 0, actual: item.spent || 0, type: 'discretionary'
                    }));
                    createBudgetProgressChart('budgetSpendingProgressChart', spendingRows, this.theme.classified);
                    this.setNoData('budgetSpendingProgressChart', spendingRows.length === 0);

                    // Budget baseline chart (single horizontal bar: YTD actual vs annual baseline budget)
                    const baselineTotal = latestData?.spending?.sections?.baseline?.total;
                    this.setNoData('budgetBaselineChart', !(baselineTotal > 0));
                    if (!(baselineTotal > 0)) {
                        createBudgetProgressChart('budgetBaselineChart', [], this.theme.classified);
                    } else {
                        const totalDiscretionaryActual = Object.values(
                            latestData?.spending?.sections?.discretionary?.items || {}
                        ).reduce((sum, item) => sum + (item.spent || 0), 0) || 0;
                        const baselineActual = Math.round(
                            (latestData?.creditYTD || 0) + (latestData?.cashSpendingYTD || 0) - totalDiscretionaryActual
                        );
                        const credit = Math.round(latestData?.creditYTD || 0);
                        const cash = Math.round(latestData?.cashSpendingYTD || 0);
                        const disc = Math.round(totalDiscretionaryActual);
                        // expected spend to date: straight-line, through the end of the current month
                        const now = new Date();
                        const yr = parseInt(latestYear);
                        const monthsElapsed = now.getFullYear() > yr ? 12 : now.getFullYear() < yr ? 0 : now.getMonth() + 1;
                        const expected = Math.round(baselineTotal / 12 * monthsElapsed);
                        const diff = baselineActual - expected;
                        const diffStr = (diff >= 0 ? '+' : '−') + '$' + fmtK(Math.abs(diff)) + 'k';
                        createBudgetProgressChart('budgetBaselineChart', [{
                            label: 'baseline', annualBudget: baselineTotal, actual: baselineActual, type: 'discretionary',
                            marker: { value: expected, label: 'target' },
                            details: [
                                `credit: $${fmtK(credit)}k`,
                                `cash: $${fmtK(cash)}k`,
                                `− discretionary: $${fmtK(disc)}k`,
                                `total: $${fmtK(baselineActual)}k`,
                                `target: $${fmtK(expected)}k (${diffStr})`,
                                `annual budget: $${fmtK(baselineTotal)}k`,
                            ]
                        }], this.theme.classified);
                    }
                }

            } catch (error) {
                console.error('Error rendering charts:', error);
            }
        },

        setPositionsView(view) {
            this.positionsView = view;
            // Defer to next tick so Alpine has shown/hidden the canvases before rendering
            this.$nextTick(() => this.drawPositions());
        },

        drawPositions() {
            if (!this.positionsData || this.dataLoadError !== null) return;
            const { retirement, nonRetirement } = this.positionsData;
            const args = {
                data: this.positionsData,
                classified: this.theme.classified,
                positionInfo: this.positionInfoData,
                underlyingData: this.underlyingPositionsData,
                sectorData: this.sectorPositionsData,
                view: this.positionsView,
            };
            window._positionsArgs = args; // for the print handlers in index.html
            const view = this.printMode ? 'all' : args.view;
            createPositionsChart(args.data, args.classified, args.positionInfo, args.underlyingData, args.sectorData, view);

            // A year from before the first positions snapshot has nothing to show
            const all = [...retirement, ...nonRetirement];
            const byView = {
                overall: all, retirement, 'non-retirement': nonRetirement,
                underlying: this.underlyingPositionsData, sectors: this.sectorPositionsData,
            };
            const isEmpty = rows => !rows || rows.length === 0;
            const why = view => !isEmpty(all) && ['underlying', 'sectors'].includes(view)
                ? 'what your funds hold has not been downloaded yet. after an import this can take half an hour; then reload the page.' : undefined;
            this.setNoData('positionsSingleChart', isEmpty(byView[args.view]), why(args.view));
            this.setNoData('allPositionsChart', isEmpty(all));
            this.setNoData('retirementPositionsChart', isEmpty(retirement));
            this.setNoData('nonRetirementPositionsChart', isEmpty(nonRetirement));
            this.setNoData('positionsUnderlyingPrintChart', isEmpty(byView.underlying), why('underlying'));
            this.setNoData('positionsSectorsPrintChart', isEmpty(byView.sectors), why('sectors'));
        },

        switchScheme(schemeName) {
            this.currentScheme = schemeName;
            this.loadTheme();
            this.renderCharts(); // Re-render charts with new colors
            this.updatePreviewChartColors(); // Update live preview with new theme
        },

        applyThemeChanges() {
            if (!THEMES[this.currentScheme]) return;

            // Commit pending palette and mapping back to THEMES (in-memory)
            THEMES[this.currentScheme].palette = JSON.parse(JSON.stringify(this.themePalette));
            THEMES[this.currentScheme].mapping = { ...this.themeMapping };

            // Rebuild classified colors from the updated palette and mapping
            const classified = {};
            for (const [purpose, path] of Object.entries(this.themeMapping)) {
                const [colorFamily, shade] = path.split('.');
                classified[purpose] = this.themePalette[colorFamily]?.[shade] || '#ff00ff';
            }

            // Update theme with new classified colors
            this.theme.classified = classified;
            this.backgroundColor = classified.background;
            this.textColor = classified.text;

            // Re-render all charts with new colors
            this.renderCharts();

            // Show "Applied!" feedback
            this.themeApplied = true;
            setTimeout(() => {
                this.themeApplied = false;
            }, 2000);
        },

        getAllThemes() {
            // Read this.theme to create a reactive dependency.
            // When loadTheme() updates this.theme after initThemes() resolves,
            // Alpine will re-run this expression and pick up the full THEMES data.
            void this.theme;
            return getAllThemes();
        },

        getThemePalette() {
            return this.themePalette;
        },

        formatColorName(name) {
            return name.replace(/_/g, ' ');
        },

        formatPurposeLabel(purpose) {
            // Convert camelCase to lowercase with spaces
            // e.g., backgroundAlt -> background alt
            // Also handle chartN -> chart N
            return purpose
                .replace(/([A-Z])/g, ' $1')
                .replace(/chart(\d)/g, 'chart $1')
                .toLowerCase()
                .trim();
        },

        getMappingPurposes() {
            return Object.keys(this.themeMapping);
        },

        getMappingColor(purpose) {
            const path = this.themeMapping[purpose];
            if (!path) return '#ff00ff';
            const [family, shade] = path.split('.');
            return this.themePalette[family]?.[shade] || '#ff00ff';
        },

        updateMapping(purpose, family, shade) {
            this.themeMapping[purpose] = `${family}.${shade}`;
            // Update preview chart only (not the whole app theme)
            this.updatePreviewChartColors();
        },

        updatePreviewChartColors() {
            const chart = window._previewChartInstance;
            if (!chart) return;

            // Get colors from current pending palette and mapping
            const getColor = (purpose) => {
                const path = this.themeMapping[purpose];
                if (!path) return '#ff00ff';
                const [family, shade] = path.split('.');
                return this.themePalette[family]?.[shade] || '#ff00ff';
            };

            // Update chart dataset colors (bars and lines)
            chart.data.datasets[0].backgroundColor = getColor('chart1');  // Assets bar
            chart.data.datasets[1].backgroundColor = getColor('chart2');  // Income bar

            // Net Worth line
            chart.data.datasets[2].borderColor = getColor('chart3');
            chart.data.datasets[2].pointBackgroundColor = getColor('chart3');
            chart.data.datasets[2].pointBorderColor = getColor('chart3');

            // Target line
            chart.data.datasets[3].borderColor = getColor('chart4');
            chart.data.datasets[3].pointBackgroundColor = getColor('chart4');
            chart.data.datasets[3].pointBorderColor = getColor('chart4');

            // Savings line
            chart.data.datasets[4].borderColor = getColor('chart5');
            chart.data.datasets[4].pointBackgroundColor = getColor('chart5');
            chart.data.datasets[4].pointBorderColor = getColor('chart5');

            // Update axis and legend colors
            const textColor = getColor('text');
            const gridColor = getColor('backgroundAlt');

            chart.options.scales.x.grid.color = gridColor;
            chart.options.scales.x.ticks.color = textColor;
            chart.options.scales.y.grid.color = gridColor;
            chart.options.scales.y.ticks.color = textColor;
            chart.options.plugins.legend.labels.color = textColor;

            // Trigger preview panel color update via callback
            if (window._updatePreviewColors) {
                window._updatePreviewColors();
            }

            // Update chart (use default mode to ensure all properties update)
            chart.update();
        },

        async copyMappingToClipboard() {
            const themeJson = JSON.stringify({
                name: this.theme.name,
                palette: this.themePalette,
                mapping: this.themeMapping
            }, null, 4);

            try {
                await navigator.clipboard.writeText(themeJson);
                this.themeCopied = true;
                setTimeout(() => {
                    this.themeCopied = false;
                }, 2000);
            } catch (err) {
                console.error('Failed to copy:', err);
            }
        },

        deletePaletteColor(familyName) {
            const families = Object.keys(this.themePalette);
            if (families.length <= 1) return; // must keep at least one color

            // Determine fallback: first remaining family after deletion
            const remaining = families.filter(f => f !== familyName);
            const fallback = `${remaining[0]}.100`;

            // Remap any mappings pointing to the deleted family
            for (const purpose of Object.keys(this.themeMapping)) {
                if (this.themeMapping[purpose].startsWith(familyName + '.')) {
                    this.themeMapping[purpose] = fallback;
                }
            }

            // Remove from palette (Alpine reactivity requires reassignment)
            const updated = { ...this.themePalette };
            delete updated[familyName];
            this.themePalette = updated;
        },

        formatAccountCurrency(value) {
            if (value === null || value === undefined) return '—';
            const sign = value < 0 ? '-' : '';
            const abs = Math.abs(value);
            if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
            if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}k`;
            return `${sign}$${Math.round(abs)}`;
        },

        addPaletteColor() {
            const name = this.newColorName.trim();
            if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) {
                this.newColorNameError = 'must be snake_case (e.g. my_color)';
                return;
            }
            if (this.themePalette[name]) {
                this.newColorNameError = 'color name already exists';
                return;
            }
            this.newColorNameError = '';

            const shades = generateColorShades(this.newColorHex);
            this.themePalette = { ...this.themePalette, [name]: shades };
            this.newColorName = '';
            this.newColorHex = '#808080';
        },

        // ProjectionLab sync state
        plApiKey: '',
        plTodayMeta: null,
        plPastedMeta: '',
        plCurrentSnippet: '',
        plHistoricalSnippet: '',
        plCombinedSnippet: '',
        plCurrentCopied: false,
        plHistoricalCopied: false,
        plCombinedCopied: false,
        plDiscoveryCopied: false,

        get plIsReady() { return !!(this.plApiKey && this.plTodayMeta); },

        get plDiscoverySnippet() {
            const key = this.plApiKey || 'YOUR_KEY';
            return [
                '(async () => {',
                `  const d = await window.projectionlabPluginAPI.exportData({ key: '${key}' });`,
                '  const { savingsAccounts, investmentAccounts, assets, debts, ...meta } = d.today;',
                '  console.log(JSON.stringify(meta));',
                '})();'
            ].join('\n');
        },

        plSave() {
            savePrivateSettings({ plApiKey: this.plApiKey, plTodayMeta: this.plTodayMeta && JSON.parse(JSON.stringify(this.plTodayMeta)) })
                .catch(e => alert(`could not save: ${e.message}`));
        },

        plSaveApiKey() {
            this.plSave();
        },

        plSaveMeta() {
            try {
                const parsed = JSON.parse(this.plPastedMeta);
                this.plTodayMeta = parsed;
                this.plSave();
                this.plPastedMeta = '';
            } catch(e) {
                alert('invalid json — paste the raw console output from the discovery snippet');
            }
        },

        plResetMeta() {
            this.plTodayMeta = null;
            this.plSave();
        },

        plCopyToClipboard(text, field) {
            navigator.clipboard.writeText(text);
            this[field] = true;
            setTimeout(() => { this[field] = false; }, 2000);
        },

        plDeterministicId(name) {
            return btoa(unescape(encodeURIComponent(name))).replace(/[^a-zA-Z0-9]/g, '').substring(0, 16);
        },

        plLatestBalance(source, accountName) {
            const today = new Date();
            const rows = (source || []).filter(r => r.account === accountName && r.date <= today);
            if (!rows.length) return 0;
            rows.sort((a, b) => b.date - a.date);
            return rows[0].value;
        },

        plBuildToday() {
            const rd = this.rawData;
            const manifest = rd ? rd.manifest : [];
            const meta = this.plTodayMeta || {};
            const savingsAccounts = [];
            const investmentAccounts = [];
            const assets = [];
            const debts = [];
            manifest.forEach(m => {
                const name = m.account;
                const title = m.title || name;
                const id = this.plDeterministicId(name);
                if (m.type === 'cash') {
                    const balance = this.plLatestBalance(rd.cash, name);
                    savingsAccounts.push({
                        type: 'savings', investmentGrowthType: 'none', dividendType: 'plan',
                        investmentGrowthRate: 0, dividendRate: 0, liquid: true, withdraw: true,
                        repurpose: true, icon: 'mdi-piggy-bank', color: 'teal-lighten-1', owner: 'me',
                        withdrawAge: { value: 'now', modifier: 'include', type: 'keyword' },
                        name, title, balance, id
                    });
                } else if (m.type === 'securities') {
                    const balance = this.plLatestBalance(rd.securities, name);
                    let type = 'taxable';
                    if (m.retirement === true) {
                        const tt = (m.tax_treatment || '').toLowerCase();
                        if (tt === 'roth 401(k)') type = 'roth-401k';
                        else if (tt === 'roth ira') type = 'roth-ira';
                        else type = '401k';
                    }
                    investmentAccounts.push({
                        type, investmentGrowthType: 'plan', dividendType: 'plan',
                        investmentGrowthRate: 0, dividendRate: 0, yearlyFee: 0, yearlyFeeType: '%',
                        liquid: true, withdraw: true, withdrawContribsFree: true, isPassiveIncome: true,
                        hasEWPenalty: true, EWPenaltyRate: 10, EWAge: 60, country: 'US',
                        costBasis: 0, icon: 'mdi-finance', color: 'blue-darken-1', owner: 'me',
                        withdrawAge: { value: 'now', modifier: 'include', type: 'keyword' },
                        name, title, balance, id
                    });
                } else if (m.type === 'property') {
                    const amount = this.plLatestBalance(rd.property, name);
                    assets.push({
                        type: 'real-estate', classification: 'residential', interestType: 'compound',
                        interestRate: 0, generateIncome: false, isPassiveIncome: false,
                        maintenanceRate: 0, insuranceRate: 0, managementRate: 0,
                        yearlyChange: { amount: 0, amountType: 'today$', type: 'appreciate', limit: 0, limitType: 'today$', limitEnabled: false },
                        icon: 'mdi-home', color: 'indigo-lighten-1', owner: 'me',
                        amountType: 'today$',
                        start: { value: 'beforeCurrentYear', type: 'keyword' },
                        end: { type: 'keyword', modifier: 'exclude', value: 'never' },
                        name, title, amount, id
                    });
                } else if (m.type === 'debt') {
                    const rawBalance = this.plLatestBalance(rd.debt, name);
                    debts.push({
                        type: 'debt', amountType: 'today$', interestRate: 0, interestType: 'compound',
                        frequency: 'monthly', monthlyPayment: 0, monthlyPaymentType: 'today$',
                        hasForgiveness: false, compounding: 'monthly',
                        icon: 'mdi-credit-card', color: 'orange-lighten-1', owner: 'me',
                        start: { value: 'now', modifier: 'include', type: 'keyword' },
                        end: { type: 'keyword', modifier: 'exclude', value: 'never' },
                        name, title, amount: Math.abs(rawBalance), id
                    });
                }
            });
            // Drop zero-balance accounts — PL ignores them and they create noise
            const nonZero = arr => arr.filter(a => (a.balance ?? a.amount ?? 0) !== 0);
            return {
                ...meta,
                savingsAccounts: nonZero(savingsAccounts),
                investmentAccounts: nonZero(investmentAccounts),
                assets: nonZero(assets),
                debts: nonZero(debts),
            };
        },

        plGenerateCurrentSnippet() {
            const today = this.plBuildToday();
            const key = this.plApiKey;
            this.plCurrentSnippet = [
                '(async () => {',
                `  const key = '${key}';`,
                `  const today = ${JSON.stringify(today, null, 2)};`,
                `  await window.projectionlabPluginAPI.restoreCurrentFinances(today, { key });`,
                `  console.log('current balances synced');`,
                '})();'
            ].join('\n');
        },

        plGenerateHistoricalSnippet() {
            const rd = this.rawData;
            const manifest = rd ? rd.manifest : [];
            const history = computeProgressHistory(rd, manifest);
            const key = this.plApiKey;
            const dateNow = new Date().toISOString().split('T')[0];
            this.plHistoricalSnippet = [
                '(async () => {',
                `  const key = '${key}';`,
                `  const progress = {`,
                `    data: ${JSON.stringify(history)},`,
                `    lastUpdated: '${dateNow}'`,
                `  };`,
                `  await window.projectionlabPluginAPI.restoreProgress(progress, { key });`,
                `  console.log('historical data synced (${history.length} months)');`,
                '})();'
            ].join('\n');
        },

        plGenerateCombinedSnippet() {
            const today = this.plBuildToday();
            const rd = this.rawData;
            const manifest = rd ? rd.manifest : [];
            const history = computeProgressHistory(rd, manifest);
            const key = this.plApiKey;
            const dateNow = new Date().toISOString().split('T')[0];
            this.plCombinedSnippet = [
                '(async () => {',
                `  const key = '${key}';`,
                `  const today = ${JSON.stringify(today, null, 2)};`,
                `  await window.projectionlabPluginAPI.restoreCurrentFinances(today, { key });`,
                `  console.log('current balances synced');`,
                `  const progress = {`,
                `    data: ${JSON.stringify(history)},`,
                `    lastUpdated: '${dateNow}'`,
                `  };`,
                `  await window.projectionlabPluginAPI.restoreProgress(progress, { key });`,
                `  console.log('historical data synced (${history.length} months)');`,
                '})();'
            ].join('\n');
        }
        };
    });
});
