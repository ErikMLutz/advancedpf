// Finance Dashboard - Data Processing
// Replicates pandas operations from Python version

/**
 * Helper: Group array by key function
 * @param {Array} array - Array to group
 * @param {Function} keyFn - Function that returns grouping key
 * @returns {Map} Map of key => array of items
 */
function groupBy(array, keyFn) {
    const groups = new Map();
    array.forEach(item => {
        const key = keyFn(item);
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key).push(item);
    });
    return groups;
}

/**
 * Helper: "today" as seen by the dashboard. For the current (or a future) year this is the
 * real date; for a past year selected in the year switcher it is Dec 31 of that year, so every
 * "current month" computation shows the dashboard as it stood at the end of that year.
 * @returns {Date}
 */
function getReferenceDate() {
    const now = new Date();
    const y = window.viewYear;
    if (y && y < now.getFullYear()) return new Date(y, 11, 31);
    return now;
}

/**
 * Helper: the latest value of each (account, position) as of the year being viewed. Later snapshots
 * are ignored, so a past year shows what was held then.
 * @param {Array} rawPositions - Raw positions CSV rows ({date, account, position, value})
 * @returns {Array<{account, position, value}>} Positions with a value above zero
 */
function latestPositions(rawPositions) {
    const month = formatMonth(getReferenceDate());
    const latest = new Map();
    for (const row of rawPositions || []) {
        if (formatMonth(row.date) > month) continue;
        const key = `${row.account}|||${row.position}`;
        if (!latest.has(key) || row.date >= latest.get(key).date) latest.set(key, row);
    }
    return [...latest.values()].filter(row => row.value > 0);
}

/**
 * Helper: Create skeleton of months
 * @param {number} months - Number of months to generate
 * @returns {Array<string>} Array of month strings in YYYY-MM format
 */
function createMonthSkeleton(months) {
    const result = [];
    const today = getReferenceDate();

    for (let i = 0; i < months; i++) {
        const date = new Date(today.getFullYear(), today.getMonth() - i, 1);
        const yearMonth = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        result.unshift(yearMonth);
    }

    return result;
}

/**
 * Helper: Format date to YYYY-MM
 * @param {Date} date - Date object
 * @returns {string} Formatted month string
 */
function formatMonth(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Helper: Check if an account was a primary residence for a given month.
 * Uses manifest's primary_residence_since / primary_residence_until (YYYY-MM-DD strings).
 * Comparison is at month granularity (YYYY-MM), inclusive on both ends.
 * Falls back to current month when monthStr is undefined (for current-state charts).
 * @param {Object} meta - Manifest row
 * @param {string|undefined} monthStr - Month in YYYY-MM format
 * @returns {boolean}
 */
function isPrimaryResidence(meta, monthStr) {
    const since = meta.primary_residence_since;
    const until = meta.primary_residence_until;
    if (!since && !until) return false;

    const month = monthStr || formatMonth(getReferenceDate());
    const sinceMonth = since ? since.substring(0, 7) : null;
    const untilMonth = until ? until.substring(0, 7) : null;

    if (sinceMonth && untilMonth) return month >= sinceMonth && month <= untilMonth;
    if (sinceMonth) return month >= sinceMonth;
    if (untilMonth) return month <= untilMonth;
    return false;
}

/**
 * Helper: Check if an account was an investment property for a given month.
 * Uses manifest's investment_since / investment_until (YYYY-MM-DD strings).
 * Comparison is at month granularity (YYYY-MM), inclusive on both ends.
 * Falls back to current month when monthStr is undefined (for current-state charts).
 * @param {Object} meta - Manifest row
 * @param {string|undefined} monthStr - Month in YYYY-MM format
 * @returns {boolean}
 */
function isInvestmentProperty(meta, monthStr) {
    const since = meta.investment_since;
    const until = meta.investment_until;
    if (!since && !until) return false;

    const month = monthStr || formatMonth(getReferenceDate());
    const sinceMonth = since ? since.substring(0, 7) : null;
    const untilMonth = until ? until.substring(0, 7) : null;

    if (sinceMonth && untilMonth) return month >= sinceMonth && month <= untilMonth;
    if (sinceMonth) return month >= sinceMonth;
    if (untilMonth) return month <= untilMonth;
    return false;
}

/**
 * Helper: Forward fill missing values
 * @param {Array} data - Array of {month, value} objects
 * @returns {Array} Data with forward-filled values
 */
function forwardFill(data) {
    let lastValue = 0;
    return data.map(item => {
        if (item.value !== null && item.value !== undefined) {
            lastValue = item.value;
        }
        return { ...item, value: item.value ?? lastValue };
    });
}

/**
 * Helper: Calculate trailing rolling average
 * @param {Array<number>} values - Array of values
 * @param {number} window - Window size
 * @returns {Array<number|null>} Rolling averages (null for insufficient data)
 */
function rollingAverage(values, window = 6) {
    return values.map((_, i) => {
        if (i < window - 1) return null;
        const slice = values.slice(i - window + 1, i + 1);
        return slice.reduce((a, b) => a + b, 0) / window;
    });
}

/**
 * Helper: Calculate centered rolling average
 * Returns null at edges where the full window isn't available on both sides.
 * @param {Array<number>} values - Array of values
 * @param {number} window - Total window size (half = floor(window/2) on each side)
 * @returns {Array<number|null>} Rolling averages (null for edge points)
 */
function rollingAverageCentered(values, window = 12) {
    const half = Math.floor(window / 2);
    return values.map((_, i) => {
        if (i < half || i + half >= values.length) return null;
        const slice = values.slice(i - half, i + half + 1);
        return slice.reduce((a, b) => a + b, 0) / slice.length;
    });
}

/**
 * SnapshotData class - Replicates Python SnapshotData
 */
class SnapshotData {
    constructor(sourceName, data) {
        this.sourceName = sourceName;
        this.data = data;

        // Add month column to each row
        this.data.forEach(row => {
            row.month = formatMonth(row.date);
        });
    }

    /**
     * Get value by month (replicates Python value_by_month)
     * @param {number} months - Number of months to return
     * @returns {Array} Array of {month, value} objects
     */
    valueByMonth(months = 12) {
        // Group by month and account, take first value (like pandas .first())
        const grouped = groupBy(this.data, row => `${row.month}|${row.account}`);
        const monthAccountValues = Array.from(grouped.entries()).map(([key, rows]) => {
            const [month, account] = key.split('|');
            // Sort descending by full date so the latest snapshot in the month wins
            const sorted = [...rows].sort((a, b) => b.date - a.date);
            return { month, account, value: sorted[0].value };
        });

        // Group by month only and sum values
        const monthGroups = groupBy(monthAccountValues, row => row.month);
        const rawData = Array.from(monthGroups.entries()).map(([month, rows]) => ({
            month,
            value: rows.reduce((sum, row) => sum + row.value, 0)
        }));

        // Create month skeleton
        const skeleton = createMonthSkeleton(months).map(month => ({ month, value: null }));

        // Merge raw data into skeleton (outer join)
        const merged = [...skeleton];
        rawData.forEach(row => {
            const existing = merged.find(m => m.month === row.month);
            if (existing) {
                existing.value = row.value;
            } else {
                merged.push(row);
            }
        });

        // Sort by month
        merged.sort((a, b) => a.month.localeCompare(b.month));

        // Forward fill and fill nulls with 0
        const filled = forwardFill(merged).map(row => ({
            month: row.month,
            value: row.value ?? 0
        }));

        // Return only requested months
        const requestedMonths = new Set(skeleton.map(s => s.month));
        return filled.filter(row => requestedMonths.has(row.month));
    }

    /**
     * Get value by account for current month
     * @returns {Array} Array of {account, value} objects
     */
    valueByAccount() {
        const today = getReferenceDate();
        const currentMonth = formatMonth(today);

        // Group by month and account
        const grouped = groupBy(this.data, row => `${row.month}|${row.account}`);

        // Get all unique accounts
        const accounts = [...new Set(this.data.map(row => row.account))];

        // For each account, forward fill to current month
        const result = accounts.map(account => {
            // Sort descending by full date so latest snapshot wins within a month
            const accountData = this.data
                .filter(row => row.account === account)
                .sort((a, b) => b.date - a.date);

            if (accountData.length === 0) {
                return { account, value: 0 };
            }

            // Find value for current month — first match after descending sort is the latest
            const currentMonthData = accountData.find(row => row.month === currentMonth);
            if (currentMonthData) {
                return { account, value: currentMonthData.value };
            }

            // Forward fill from most recent month — first entry is the latest after descending sort
            const mostRecent = accountData[0];
            if (mostRecent.month <= currentMonth) {
                return { account, value: mostRecent.value };
            }

            return { account, value: 0 };
        });

        // Filter out zero values and sort
        return result
            .filter(row => row.value !== 0)
            .sort((a, b) => a.account.localeCompare(b.account));
    }

    /**
     * Get value by account and month with forward-filling per account.
     * Mirrors valueByMonth but preserves account identity instead of summing.
     * @param {number} months - Number of months (same skeleton as valueByMonth)
     * @returns {Array} Array of {month, account, value} objects
     */
    valueByAccountByMonth(months) {
        const skeleton = createMonthSkeleton(months);
        const accounts = [...new Set(this.data.map(row => row.account))];
        const result = [];

        accounts.forEach(account => {
            // Sort descending by full date so latest snapshot wins within a month
            const accountRows = this.data
                .filter(row => row.account === account)
                .sort((a, b) => b.date - a.date);

            let lastValue = 0;
            skeleton.forEach(month => {
                const match = accountRows.find(row => row.month === month);
                if (match) {
                    lastValue = match.value;
                }
                result.push({ month, account, value: lastValue });
            });
        });

        return result;
    }

    /**
     * Get change by month
     * @param {number} months - Number of months
     * @returns {Array} Array of {month, change} objects
     */
    changeByMonth(months = 12) {
        const values = this.valueByMonth(months + 1);

        const changes = [];
        for (let i = 1; i < values.length; i++) {
            changes.push({
                month: values[i].month,
                change: values[i].value - values[i - 1].value
            });
        }

        return changes;
    }
}

/**
 * EventData class - Replicates Python EventData
 */
class EventData {
    constructor(sourceName, data) {
        this.sourceName = sourceName;
        this.data = data;

        // Add month column to each row
        this.data.forEach(row => {
            row.month = formatMonth(row.date);
        });
    }

    /**
     * Get value by month (sum of events in each month)
     * @param {number} months - Number of months to return
     * @returns {Array} Array of {month, value} objects
     */
    valueByMonth(months = 12) {
        // Group by month and sum values
        const grouped = groupBy(this.data, row => row.month);
        const rawData = Array.from(grouped.entries()).map(([month, rows]) => ({
            month,
            value: rows.reduce((sum, row) => sum + row.value, 0)
        }));

        // Create month skeleton
        const skeleton = createMonthSkeleton(months).map(month => ({ month, value: 0 }));

        // Merge raw data into skeleton
        skeleton.forEach(skeletonRow => {
            const dataRow = rawData.find(r => r.month === skeletonRow.month);
            if (dataRow) {
                skeletonRow.value = dataRow.value;
            }
        });

        return skeleton;
    }

    /**
     * Get value by account for current month
     * @returns {Array} Array of {account, value} objects
     */
    valueByAccount() {
        const today = getReferenceDate();
        const currentMonth = formatMonth(today);

        // Filter to current month and group by account
        const currentMonthData = this.data.filter(row => row.month === currentMonth);
        const grouped = groupBy(currentMonthData, row => row.account);

        const result = Array.from(grouped.entries()).map(([account, rows]) => ({
            account,
            value: rows.reduce((sum, row) => sum + row.value, 0)
        }));

        // Filter out zero values and sort
        return result
            .filter(row => row.value !== 0)
            .sort((a, b) => a.account.localeCompare(b.account));
    }

    /**
     * Get change by month (same as valueByMonth for event data)
     * @param {number} months - Number of months
     * @returns {Array} Array of {month, change} objects
     */
    changeByMonth(months = 12) {
        return this.valueByMonth(months).map(row => ({
            month: row.month,
            change: row.value
        }));
    }
}

/**
 * Compute value over last 12 months with year-over-year comparison
 * Replicates Python compute_value_over_last_12_months
 * @param {Array<SnapshotData|EventData>} sources - Data sources to combine
 * @returns {Array} Array with month, value, last_year_value, and rolling averages
 */
function computeValueOverLast12Months(sources) {
    // Generate 36 months of data (need history for rolling averages)
    const skeleton = createMonthSkeleton(36).map(month => ({
        month,
        value: 0
    }));

    // Sum all sources
    sources.forEach(source => {
        const sourceData = source.valueByMonth(36);
        sourceData.forEach(row => {
            const skeletonRow = skeleton.find(s => s.month === row.month);
            if (skeletonRow) {
                skeletonRow.value += row.value;
            }
        });
    });

    // Create year-over-year comparison
    const withYoY = skeleton.map(row => {
        // Find last year's month
        const [year, month] = row.month.split('-');
        const lastYearMonth = `${parseInt(year) - 1}-${month}`;
        const lastYearRow = skeleton.find(s => s.month === lastYearMonth);

        return {
            month: row.month,
            value: row.value,
            last_year_value: lastYearRow ? lastYearRow.value : 0
        };
    });

    // Calculate 6-month rolling averages
    const values = withYoY.map(row => row.value);
    const lastYearValues = withYoY.map(row => row.last_year_value);

    const valueRolling = rollingAverage(values, 6);
    const lastYearRolling = rollingAverage(lastYearValues, 6);

    const result = withYoY.map((row, i) => ({
        ...row,
        value_6_month_rolling_average: valueRolling[i],
        last_year_value_6_month_rolling_average: lastYearRolling[i]
    }));

    // Return only last 12 months
    return result.slice(-12);
}

/**
 * Categorize an account based on its metadata
 * Shared categorization logic used across charts and tooltips
 * @param {Object} account - Account object with type, retirement, primary_residence (boolean, already date-resolved)
 * @returns {string} Category name
 */
function categorizeAccount(account) {
    if (account.primary_residence === true) {
        return 'primary residence';
    } else if (account.investment_property === true) {
        return 'investment property';
    } else if (account.retirement === true) {
        return `retirement ${account.type}`;
    }
    return account.type;
}

/**
 * Tax treatment of an account. A retirement account with no tax_treatment in the manifest is worked
 * out from its name (like the budget's savings), and is pre-tax unless the name says roth or hsa.
 * @param {Object} meta - Manifest row
 * @returns {string} e.g. 'traditional 401(k)'; 'taxable' for accounts that aren't for retirement
 */
function taxTreatmentOf(meta) {
    if (meta.tax_treatment) return meta.tax_treatment;
    if (meta.retirement !== true) return 'taxable';
    const parts = meta.account.toLowerCase().split('/');
    if (parts.includes('hsa')) return 'hsa';
    const kind = parts.includes('roth') ? 'roth' : 'traditional';
    if (parts.includes('401k')) return `${kind} 401(k)`;
    if (parts.includes('ira')) return `${kind} ira`;
    return kind === 'roth' ? 'roth' : 'tax-deferred';
}

/**
 * Compute planned savings by category from budget.yaml savings entries.
 * Uses the already-loaded manifest to categorize each account.
 * @param {Array} savingsEntries - Array of { account, value } from budget.yaml
 * @param {Array} manifest - Loaded manifest rows
 * @returns {{ total: number, by_category: Object }}
 */
function computeBudgetSavings(savingsEntries, isPast = false) {
    const byCategory = {};
    let total = 0;
    let totalGoal = 0;
    let totalPlanned = 0;

    for (const entry of savingsEntries) {
        const path = (entry.account || '').trim();
        const value = entry.value || 0;
        const goal  = entry.goal  || 0;
        // planned: past years are settled (= actual); otherwise overruns count but unmet goals hold
        const planned = isPast ? value : Math.max(goal, value);
        total        += value;
        totalGoal    += goal;
        totalPlanned += planned;

        const parts = path.toLowerCase().replace(/^\//, '').split('/');
        const hasRoth = parts.includes('roth');
        let category;
        if (parts.includes('hsa'))       category = 'hsa';
        else if (parts.includes('401k')) category = hasRoth ? 'roth 401(k)' : '401(k)';
        else if (parts.includes('ira'))  category = hasRoth ? 'roth ira' : 'ira';
        else                             category = 'taxable';

        if (!byCategory[category]) byCategory[category] = { goal: 0, value: 0, planned: 0 };
        byCategory[category].value   += value;
        byCategory[category].goal    += goal;
        byCategory[category].planned += planned;
    }

    return { total, totalGoal, totalPlanned, by_category: byCategory };
}

/**
 * Compute expected tax liability from budget.yaml taxes section.
 * @param {Object} taxesData - e.g. { expected_rate: 0.31 }
 * @param {number} grossIncome - total projected income
 * @returns {{ total: number, rate: number }}
 */
function computeBudgetTaxes(taxesData, grossIncome) {
    const rate = taxesData?.expected_rate || 0;
    return { rate, total: Math.round(grossIncome * rate) };
}

/**
 * Compute planned spending from budget.yaml spending section.
 * Handles two item shapes:
 *   baseline   — flat dict:  { credit_card: 90000, mortgage: 31000 }
 *   discretionary — array:  [{ name, budget, value }, ...]
 *
 * @param {Object} spendingData
 * @returns {{ total: number, sections: Object }}
 *   sections: { <name>: { total, spent, items: { <label>: { budget, spent } } } }
 */
function computeBudgetSpending(spendingData, isPast = false) {
    let total = 0;
    let planned = 0;
    const sections = {};

    for (const [sectionName, raw] of Object.entries(spendingData || {})) {
        let sectionTotal = 0;
        let sectionSpent = 0;
        let sectionPlanned = 0;
        const items = {};

        if (typeof raw === 'number') {
            // Scalar form: baseline: 90000 — single budget, no line items
            sectionTotal = raw;
            sectionPlanned = raw;
        } else if (Array.isArray(raw)) {
            // Array form: [{ name, budget, value? }]
            for (const entry of raw) {
                const label  = entry.name || '';
                const budget = entry.budget || 0;
                const spent  = entry.value || 0;
                const itemPlanned = isPast ? spent : Math.max(budget, spent);
                items[label] = { budget, spent, planned: itemPlanned };
                sectionPlanned += itemPlanned;
                sectionTotal += budget;
                sectionSpent += spent;
            }
        } else {
            // Flat dict form (legacy): { key: value } — fully committed
            for (const [key, value] of Object.entries(raw || {})) {
                const label = key.replace(/_/g, ' ');
                items[label] = { budget: value, spent: value, planned: value };
                sectionPlanned += value;
                sectionTotal += value;
                sectionSpent += value;
            }
        }

        sections[sectionName] = { total: sectionTotal, spent: sectionSpent, planned: sectionPlanned, items };
        total += sectionTotal;
        planned += sectionPlanned;
    }

    return { total, planned, sections };
}

/**
 * Fold actual baseline spending (credit + cash − discretionary) into a computeBudgetSpending result.
 * Past years: planned = actual. Otherwise: planned = max(budget, actual).
 * @param {{ total: number, planned: number, sections: Object }} spending - mutated in place
 * @param {number} baselineActual
 * @param {boolean} isPast
 */
function applyBaselineActual(spending, baselineActual, isPast) {
    const section = spending?.sections?.baseline;
    // With line items the sankey needs children to sum to the section, so leave those alone
    if (!section || !(section.total > 0) || Object.keys(section.items).length > 0) return;
    const newPlanned = isPast ? Math.max(0, baselineActual) : Math.max(section.total, baselineActual);
    spending.planned += newPlanned - section.planned;
    section.planned = newPlanned;
}

/**
 * Compute 24-month net worth projection.
 *
 * Goals-based path (when budgetSavings is provided):
 *   1. Derive implied annual return rate from the last 3 completed calendar years:
 *      returnRate(Y) = (NW[end of Y] - NW[end of Y-1] - netSavings(Y)) / NW[end of Y-1]
 *   2. Project: NW[m+1] = NW[m] × monthlyFactor + monthlyContrib
 *      where monthlyContrib = budgetSavings.remaining / remainingMonths for months in the
 *      budget year, 0 thereafter.
 *
 * Fallback (budgetSavings is null or insufficient history for return rate):
 *   Uses last 12 months blended YoY growth rate with no separate contribution term.
 *
 * @param {string[]} nwMonths - Monthly labels ascending (YYYY-MM)
 * @param {number[]} nwValues - Net worth values parallel to nwMonths
 * @param {Array} savingsRows - rawData.savings rows: { year, account, amount }
 * @param {Object<string, number> | null} budgetSavingsByYear
 *   Map of year → remaining savings (totalGoal − totalValue). Each projected month
 *   uses the contribution from its own year; years not in the map contribute 0.
 * @returns {{ months: string[], values: number[], annualRate: number } | null}
 */
function computeNetWorthProjection(nwMonths, nwValues, savingsRows, budgetSavingsByYear = null) {
    if (nwMonths.length < 2) return null;

    const lastValue = nwValues[nwValues.length - 1];
    const lastMonth = nwMonths[nwMonths.length - 1];
    const [lastYear, lastMon] = lastMonth.split('-').map(Number);

    // Always compute blended 12mo rate — used for years without savings goals
    let blendedAnnualRate = null;
    if (nwMonths.length >= 13) {
        const value12moAgo = nwValues[nwValues.length - 13];
        if (value12moAgo > 0) blendedAnnualRate = lastValue / value12moAgo - 1;
    }

    // getMonthlyFactor/getMonthlyContrib are per-month functions to allow mixed rates
    function buildProjection(getMonthlyFactor, getMonthlyContrib, meta = {}) {
        const projMonths = [lastMonth];
        const projValues = [lastValue];
        for (let i = 1; i <= 24; i++) {
            const d = new Date(lastYear, lastMon - 1 + i, 1);
            const projMonth = formatMonth(d);
            projMonths.push(projMonth);
            projValues.push(projValues[i - 1] * getMonthlyFactor(projMonth) + getMonthlyContrib(projMonth));
        }
        const effectiveAnnualRate = projValues.length > 12
            ? (projValues[12] / projValues[0]) - 1
            : (meta.returnRate ?? blendedAnnualRate ?? 0);
        return { months: projMonths, values: projValues, annualRate: effectiveAnnualRate, ...meta };
    }

    if (budgetSavingsByYear !== null) {
        // Build year → last known NW value (ascending months means last write per year = latest month)
        const yearEndNW = {};
        nwMonths.forEach((month, i) => {
            yearEndNW[month.split('-')[0]] = nwValues[i];
        });

        // Build year → net savings (positive contributions + negative withdrawals)
        const annualNetSavings = {};
        (savingsRows || []).forEach(row => {
            const y = String(row.year);
            annualNetSavings[y] = (annualNetSavings[y] || 0) + (row.amount || 0);
        });

        const currentYear = String(new Date().getFullYear());
        const completedYears = Object.keys(yearEndNW).sort().filter(y => y < currentYear);

        const rates = [];
        for (let i = completedYears.length - 1; i >= 1 && rates.length < 3; i--) {
            const year = completedYears[i];
            const prevYear = String(parseInt(year) - 1);
            if (!yearEndNW[prevYear]) continue;
            const nwStart = yearEndNW[prevYear];
            if (nwStart <= 0) continue;
            const nwEnd = yearEndNW[year];
            const impliedReturns = nwEnd - nwStart - (annualNetSavings[year] || 0);
            rates.push(impliedReturns / nwStart);
        }

        if (rates.length > 0) {
            const returnAnnualRate = rates.reduce((a, b) => a + b, 0) / rates.length;
            const returnFactor = Math.pow(1 + returnAnnualRate, 1 / 12);
            // Fall back to return rate if blended isn't available (shouldn't happen in practice)
            const blendedFactor = blendedAnnualRate !== null
                ? Math.pow(1 + blendedAnnualRate, 1 / 12)
                : returnFactor;

            // For each budget year with goals, spread remaining evenly across its projected months
            const monthlyContribByYear = {};
            Object.keys(budgetSavingsByYear).forEach(year => {
                let count = 0;
                for (let i = 1; i <= 24; i++) {
                    if (String(new Date(lastYear, lastMon - 1 + i, 1).getFullYear()) === year) count++;
                }
                monthlyContribByYear[year] = count > 0 ? budgetSavingsByYear[year] / count : 0;
            });

            // Years with goals: use decomposed return rate + explicit contribution
            // Years without goals: use blended rate (already includes historical savings behavior)
            const getMonthlyFactor = projMonth =>
                budgetSavingsByYear[projMonth.split('-')[0]] !== undefined ? returnFactor : blendedFactor;
            const getMonthlyContrib = projMonth =>
                monthlyContribByYear[projMonth.split('-')[0]] || 0;

            return buildProjection(getMonthlyFactor, getMonthlyContrib, {
                returnRate: returnAnnualRate,
                blendedRate: blendedAnnualRate,
                returnRateYears: rates.length,
                monthlyContribByYear,
                budgetSavingsByYear
            });
        }
    }

    // Fallback: blended YoY growth rate for all months
    if (blendedAnnualRate !== null) {
        const factor = Math.pow(1 + blendedAnnualRate, 1 / 12);
        return buildProjection(() => factor, () => 0, { fallback: true });
    }

    return null;
}

/**
 * Sum absolute spending values from cash_spending.csv for the given calendar year.
 * @param {Array} cashSpendingRows - Raw cash_spending CSV rows (date already parsed to Date)
 * @param {string} year - Four-digit year string, e.g. "2026"
 * @returns {number}
 */
function computeCashSpendingYTD(cashSpendingRows, year) {
    return (cashSpendingRows || [])
        .filter(row => row.date && String(row.date.getFullYear()) === year)
        .reduce((sum, row) => sum + Math.abs(row.value || 0), 0);
}

/**
 * Get accounts with metadata and applied debt
 * Shared logic for getting account-level data with categorization
 * @param {Array} sources - Array of SnapshotData sources
 * @param {Object} manifest - Manifest data with account metadata
 * @param {boolean} currentMonthOnly - If true, use valueByAccount (current month), else use all data
 * @param {number|null} months - When provided (and currentMonthOnly=false), use forward-filled per-account data
 * @returns {Array} Array of accounts with metadata and debt applied
 */
function getAccountsWithMetadata(sources, manifest, currentMonthOnly = true, months = null) {
    // Get values by account from all sources
    const accountValues = [];

    sources.forEach(source => {
        let byAccount;
        if (currentMonthOnly) {
            byAccount = source.valueByAccount();
        } else if (months !== null) {
            byAccount = source.valueByAccountByMonth(months);
        } else {
            byAccount = source.data;
        }
        byAccount.forEach(row => {
            accountValues.push({
                account: row.account,
                value: row.value,
                month: row.month,
                sourceType: source.sourceName
            });
        });
    });

    // Merge with manifest metadata
    const assetsWithMetadata = accountValues.map(row => {
        const meta = manifest.find(m => m.account === row.account);

        if (!meta) {
            console.warn(`Account "${row.account}" not found in manifest`);
            return null;
        }

        return {
            account: row.account,
            value: row.value,
            month: row.month,
            type: meta.type || row.sourceType,
            retirement: meta.retirement === true,
            primary_residence: isPrimaryResidence(meta, row.month),
            investment_property: isInvestmentProperty(meta, row.month),
            debt_applies_to: meta.debt_applies_to || ''
        };
    }).filter(row => row !== null);

    // Apply debt to applicable accounts
    const assets = assetsWithMetadata.map(row => {
        let applicableDebt = 0;

        if (row.type !== 'debt') {
            // Find debt that applies to this account
            const debts = assetsWithMetadata.filter(d =>
                d.type === 'debt' &&
                d.debt_applies_to === row.account &&
                (!row.month || d.month === row.month) // Match month if available
            );
            applicableDebt = debts.reduce((sum, d) => sum + d.value, 0);
        }

        return {
            ...row,
            value: row.value + applicableDebt,
            category: categorizeAccount(row)
        };
    });

    // Filter out debt accounts (they've been applied)
    return assets.filter(a => a.type !== 'debt');
}

/**
 * Compute savings by year and category (stacked bar chart data)
 * Schema: year, account, amount — multiple rows per year+account are summed.
 * Positive and negative rows are split BEFORE aggregation so that a deposit
 * and a withdrawal for the same account in the same year remain independent.
 * @param {Array} savingsRows - Raw savings CSV rows
 * @param {Array} manifest - Manifest data (already parsed booleans)
 * @returns {{ years: string[], datasets: Array<{category: string, data: number[]}>, withdrawals: number[] }}
 */
function computeSavingsAllocation(savingsRows, manifest) {
    // Split raw rows by sign first — before any summation
    const positiveRows = savingsRows.filter(row => row.amount > 0);
    const negativeRows = savingsRows.filter(row => row.amount < 0);

    // Sum positive rows by year+account, then categorize
    const posTotals = {};
    positiveRows.forEach(row => {
        const key = `${row.year}|${row.account}`;
        posTotals[key] = (posTotals[key] || 0) + row.amount;
    });

    const positiveEntries = Object.entries(posTotals).map(([key, amount]) => {
        const [year, account] = key.split('|');
        const meta = manifest.find(m => m.account === account);
        if (!meta) {
            console.warn(`Account "${account}" in savings.csv not found in manifest`);
            return null;
        }
        return { year, amount, category: categorizeAccount(meta) };
    }).filter(d => d !== null);

    // Sum negative rows by year only (withdrawals don't need category breakdown)
    const negTotals = {};
    negativeRows.forEach(row => {
        const year = String(row.year);
        negTotals[year] = (negTotals[year] || 0) + row.amount;
    });

    // Sorted unique years across both sides
    const years = [...new Set([
        ...positiveEntries.map(d => d.year),
        ...Object.keys(negTotals)
    ])].sort();

    const categories = [...new Set(positiveEntries.map(d => d.category))].sort();

    const datasets = categories.map(category => ({
        category,
        data: years.map(year =>
            positiveEntries
                .filter(d => d.year === year && d.category === category)
                .reduce((sum, d) => sum + d.amount, 0)
        )
    }));

    // One negative total per year
    const withdrawals = years.map(year => negTotals[year] || 0);

    return { years, datasets, withdrawals };
}

/**
 * Compute accounts table data for current-month balances
 * Returns raw per-account values (no debt netting), with debt accounts that apply to
 * a property attached as sub-rows. Debt with no debt_applies_to (e.g. credit cards) is excluded.
 * Results are split into non-retirement and retirement groups, each sorted by value descending.
 * @param {Array} sources - Array of SnapshotData sources (cash, property, debt, securities)
 * @param {Array} manifest - Manifest data with account metadata
 * @param {Array|null} rawPositions - Optional raw positions data for per-account holdings
 * @returns {{ nonRetirement: Array, retirement: Array }}
 *   Each row: { account, value, netValue, category, debtRows, isSubRow, positions }
 *   Sub-rows (isSubRow=true): { account, value, netValue, category, debtRows: [], isSubRow: true }
 */
function computePositionsByAccount(rawPositions) {
    const latestByAccountPosition = {};
    for (const { account, position, value } of latestPositions(rawPositions)) {
        if (!latestByAccountPosition[account]) latestByAccountPosition[account] = {};
        latestByAccountPosition[account][position] = value;
    }

    const result = {};
    for (const [account, positions] of Object.entries(latestByAccountPosition)) {
        const total = Object.values(positions).reduce((s, v) => s + v, 0);
        result[account] = Object.entries(positions)
            .map(([ticker, value]) => ({ ticker, proportion: Math.round(value / total * 1000) / 10 }))
            .sort((a, b) => b.proportion - a.proportion);
    }
    return result;
}

function computeAccountsTable(sources, manifest, rawPositions) {
    const positionsByAccount = computePositionsByAccount(rawPositions);

    // Collect current-month values for every account across all sources
    const accountValues = {};
    sources.forEach(source => {
        source.valueByAccount().forEach(row => {
            accountValues[row.account] = (accountValues[row.account] || 0) + row.value;
        });
    });

    // Index debt accounts that are linked to a specific asset (e.g. mortgages)
    const debtByAppliesTo = {};
    manifest.forEach(meta => {
        if (meta.type !== 'debt' || !meta.debt_applies_to) return;
        const value = accountValues[meta.account];
        if (!value || value === 0) return;
        if (!debtByAppliesTo[meta.debt_applies_to]) {
            debtByAppliesTo[meta.debt_applies_to] = [];
        }
        debtByAppliesTo[meta.debt_applies_to].push({ account: meta.account, title: meta.title || meta.account, value });
    });

    const nonRetirement = [];
    const retirement = [];

    manifest.forEach(meta => {
        if (meta.type === 'debt') return; // debt shown only as sub-rows
        const value = accountValues[meta.account];
        if (!value || value === 0) return;

        const debtRows = debtByAppliesTo[meta.account] || [];
        const netValue = value + debtRows.reduce((sum, d) => sum + d.value, 0);
        const category = categorizeAccount({
            ...meta,
            primary_residence: isPrimaryResidence(meta, undefined),
            investment_property: isInvestmentProperty(meta, undefined)
        });

        const taxTreatment = taxTreatmentOf(meta);
        const positions = positionsByAccount[meta.account] || [];
        const row = { account: meta.account, title: meta.title || meta.account, value, netValue, category, taxTreatment, debtRows, positions };
        if (meta.retirement === true) {
            retirement.push(row);
        } else {
            nonRetirement.push(row);
        }
    });

    nonRetirement.sort((a, b) => b.netValue - a.netValue);
    retirement.sort((a, b) => b.netValue - a.netValue);

    const nonRetirementTotal = nonRetirement.reduce((sum, r) => sum + r.netValue, 0);
    const retirementTotal = retirement.reduce((sum, r) => sum + r.netValue, 0);

    // Flatten each group: interleave parent rows with their debt sub-rows
    const flatten = (rows) => {
        const flat = [];
        rows.forEach(row => {
            flat.push({ account: row.account, title: row.title, value: row.value, netValue: row.netValue, category: row.category, taxTreatment: row.taxTreatment, debtRows: row.debtRows, positions: row.positions, isSubRow: false });
            row.debtRows.forEach(debt => {
                flat.push({ account: debt.account, title: debt.title, value: debt.value, netValue: debt.value, category: 'debt', taxTreatment: 'taxable', debtRows: [], isSubRow: true });
            });
        });
        return flat;
    };

    return { nonRetirement: flatten(nonRetirement), retirement: flatten(retirement), nonRetirementTotal, retirementTotal };
}

/**
 * Compute retirement account balances grouped by tax treatment
 * @param {Array} sources - Array of SnapshotData sources (cash, property, debt, securities)
 * @param {Array} manifest - Manifest data with account metadata
 * @returns {Array} Array of {treatment, value, proportion} sorted by value descending
 */
function computeRetirementTaxAllocation(sources, manifest) {
    // Get current-month values per account
    const accountValues = {};
    sources.forEach(source => {
        source.valueByAccount().forEach(row => {
            accountValues[row.account] = (accountValues[row.account] || 0) + row.value;
        });
    });

    // Filter to retirement accounts only (exclude debt)
    const retirementAccounts = manifest.filter(meta => meta.retirement === true && meta.type !== 'debt');

    // Group by tax treatment
    const byTreatment = {};
    retirementAccounts.forEach(meta => {
        const value = accountValues[meta.account] || 0;
        if (value === 0) return;
        const treatment = taxTreatmentOf(meta);
        byTreatment[treatment] = (byTreatment[treatment] || 0) + value;
    });

    const total = Object.values(byTreatment).reduce((sum, v) => sum + v, 0);

    return Object.entries(byTreatment)
        .map(([treatment, value]) => ({
            treatment,
            value,
            proportion: total > 0 ? value / total : 0
        }))
        .sort((a, b) => b.value - a.value);
}

/**
 * Compute estimated yearly rate of return for investment categories.
 * Return % = (end value - start value - savings contributions) / |average of the start and end values|
 * Categories: 'retirement securities', 'investment property', 'securities'
 * Investment property values are netted against linked debt.
 * Starts from the second year present in the data (needs prior year as baseline).
 * @param {Array} sources - Array of SnapshotData sources (cash, property, debt, securities)
 * @param {Array} manifest - Manifest data with account metadata
 * @param {Array} savingsRows - Raw savings CSV rows
 * @returns {{ years: string[], categories: string[], data: Object }}
 */
function computePortfolioPerformance(sources, manifest, savingsRows) {
    const TARGET_CATEGORIES = ['retirement securities', 'investment property', 'securities'];

    // Build per-account timeline: account → [{month, value}] sorted ascending
    // Last snapshot within each month wins
    const accountSnaps = {};
    sources.forEach(source => {
        source.data.forEach(row => {
            if (!accountSnaps[row.account]) accountSnaps[row.account] = {};
            const existing = accountSnaps[row.account][row.month];
            if (!existing || row.date >= existing.date) {
                accountSnaps[row.account][row.month] = { date: row.date, value: row.value };
            }
        });
    });
    const accountTimeline = {};
    Object.entries(accountSnaps).forEach(([account, monthMap]) => {
        accountTimeline[account] = Object.entries(monthMap)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, { value }]) => ({ month, value }));
    });

    // Forward-fill: last known value for an account at or before targetMonth
    function valueAt(account, targetMonth) {
        const timeline = accountTimeline[account];
        if (!timeline || timeline.length === 0) return null;
        let result = null;
        for (const row of timeline) {
            if (row.month <= targetMonth) result = row.value;
            else break;
        }
        return result;
    }

    // Debt linkage: propertyAccount → [debtAccount, ...]
    const linkedDebt = {};
    manifest.forEach(meta => {
        if (meta.type === 'debt' && meta.debt_applies_to) {
            if (!linkedDebt[meta.debt_applies_to]) linkedDebt[meta.debt_applies_to] = [];
            linkedDebt[meta.debt_applies_to].push(meta.account);
        }
    });

    // Savings index: year → account → net contributions
    const savingsIndex = {};
    savingsRows.forEach(row => {
        const y = String(row.year);
        if (!savingsIndex[y]) savingsIndex[y] = {};
        savingsIndex[y][row.account] = (savingsIndex[y][row.account] || 0) + row.amount;
    });

    // Years bounded by savings data — only show years we have savings records for
    const savingsYearsSet = new Set(savingsRows.map(r => String(r.year)));
    if (savingsYearsSet.size === 0) {
        return { years: [], categories: TARGET_CATEGORIES, data: {} };
    }
    const sortedYears = [...savingsYearsSet].sort();
    if (sortedYears.length < 1) {
        return { years: [], categories: TARGET_CATEGORIES, data: {} };
    }

    const resultYears = [];
    const resultData = {};
    const resultDebug = {};
    TARGET_CATEGORIES.forEach(c => { resultData[c] = []; resultDebug[c] = []; });

    const currentYear = String(new Date().getFullYear());
    for (let i = 1; i < sortedYears.length; i++) {
        const year = sortedYears[i];
        if (year === currentYear) continue;
        const prevYear = String(parseInt(year) - 1);
        const startMonth = `${prevYear}-12`;
        const endMonth = `${year}-12`;
        const midYear = `${year}-06`;

        // Categorize non-debt accounts using mid-year context for time-aware properties
        const categoryAccounts = {};
        TARGET_CATEGORIES.forEach(c => { categoryAccounts[c] = []; });
        manifest.forEach(meta => {
            if (meta.type === 'debt') return;
            const cat = categorizeAccount({
                ...meta,
                primary_residence: isPrimaryResidence(meta, midYear),
                investment_property: isInvestmentProperty(meta, midYear)
            });
            if (TARGET_CATEGORIES.includes(cat)) categoryAccounts[cat].push(meta.account);
        });

        resultYears.push(year);

        TARGET_CATEGORIES.forEach(category => {
            const accounts = categoryAccounts[category];
            let startTotal = 0, endTotal = 0, contributions = 0;
            let hasData = false;
            const accountRows = [];

            accounts.forEach(account => {
                const sv = valueAt(account, startMonth);
                const ev = valueAt(account, endMonth);
                if (sv === null && ev === null) return;
                hasData = true;
                const accStart = sv || 0;
                const accEnd = ev || 0;
                let debtStart = 0, debtEnd = 0;

                // Net linked debt against any asset category (debt values are negative)
                let mortgagePaydown = 0;
                const debtRows = [];
                (linkedDebt[account] || []).forEach(debtAcc => {
                    const ds = valueAt(debtAcc, startMonth) || 0;
                    const de = valueAt(debtAcc, endMonth) || 0;
                    debtStart += ds;
                    debtEnd += de;
                    const paydown = de - ds;
                    mortgagePaydown += paydown;
                    debtRows.push({ account: debtAcc, start: ds, end: de, paydown });
                });

                const accContributions = savingsIndex[year]?.[account] || 0;
                startTotal += accStart + debtStart;
                endTotal += accEnd + debtEnd;
                contributions += accContributions;

                accountRows.push({
                    account,
                    start: accStart + debtStart,
                    end: accEnd + debtEnd,
                    contributions: accContributions,
                    debtRows: debtRows.length ? debtRows : null
                });
            });

            if (!hasData || startTotal === 0) {
                resultData[category].push(null);
                resultDebug[category].push(null);
                return;
            }

            const gain = endTotal - startTotal - contributions;
            const avgTotal = (startTotal + endTotal) / 2;
            const returnPct = gain / Math.abs(avgTotal) * 100;
            resultData[category].push(Math.round(returnPct * 10) / 10);
            resultDebug[category].push({ startTotal, endTotal, contributions, gain, avgTotal, accountRows });
        });
    }

    return { years: resultYears, categories: TARGET_CATEGORIES, data: resultData, debug: resultDebug };
}

/**
 * Compute asset allocation by category (replicates Python asset categorization logic)
 * @param {Array} sources - Array of SnapshotData sources (cash, property, debt, securities)
 * @param {Object} manifest - Manifest data with account metadata
 * @returns {Array} Array of {category, value, proportion} sorted by value descending
 */
function computeAssetAllocation(sources, manifest) {
    // Get accounts with metadata and debt applied using shared logic
    const accountsWithMetadata = getAccountsWithMetadata(sources, manifest, true);

    // Group by category and sum
    const categoryGroups = groupBy(accountsWithMetadata, item => item.category);
    const aggregated = Array.from(categoryGroups.entries()).map(([category, items]) => ({
        category,
        value: items.reduce((sum, item) => sum + item.value, 0)
    }));

    // Calculate proportions
    const total = aggregated.reduce((sum, item) => sum + item.value, 0);
    const withProportions = aggregated.map(item => ({
        ...item,
        proportion: total > 0 ? item.value / total : 0
    }));

    // Sort by value descending
    return withProportions.sort((a, b) => b.value - a.value);
}

/**
 * Compute retirement account growth: cumulative contributions vs total balance over time.
 * Contributions (from savings.csv) are credited at December of each year.
 * The gap between balance and cumulative contributions represents market gains.
 * @param {Array} sources - Array of SnapshotData sources
 * @param {Array} manifest - Manifest data with account metadata
 * @param {Array} savingsRows - Raw savings CSV rows
 * @returns {{ months: string[], balances: number[], cumulativeContributions: number[] } | null}
 */
function computeRetirementGrowth(sources, manifest, savingsRows) {
    const retirementSet = new Set(
        manifest
            .filter(m => m.retirement === true && m.type !== 'debt')
            .map(m => m.account)
    );

    // Latest snapshot value per retirement account per month
    const rawByMonth = {};
    sources.forEach(source => {
        source.data.forEach(row => {
            if (!retirementSet.has(row.account)) return;
            if (!rawByMonth[row.month]) rawByMonth[row.month] = {};
            const existing = rawByMonth[row.month][row.account];
            if (!existing || row.date >= existing.date) {
                rawByMonth[row.month][row.account] = { value: row.value, date: row.date };
            }
        });
    });

    const rawMonths = Object.keys(rawByMonth).sort();
    if (rawMonths.length === 0) return null;

    // Build complete month range and forward-fill balances
    const [fy, fm] = rawMonths[0].split('-').map(Number);
    const [ly, lm] = rawMonths[rawMonths.length - 1].split('-').map(Number);
    const months = [];
    for (let y = fy, m = fm; y < ly || (y === ly && m <= lm); ) {
        months.push(`${y}-${String(m).padStart(2, '0')}`);
        if (++m > 12) { m = 1; y++; }
    }

    // Sum accounts per month, forward-filling with last known value per account
    const lastKnown = {};
    const balances = months.map(month => {
        if (rawByMonth[month]) {
            Object.entries(rawByMonth[month]).forEach(([acct, e]) => {
                lastKnown[acct] = e.value;
            });
        }
        return Object.values(lastKnown).reduce((sum, v) => sum + v, 0);
    });

    // Cumulative retirement contributions by year (positive only, retirement accounts only)
    const contribByYear = {};
    savingsRows.forEach(row => {
        if (row.amount <= 0) return;
        const meta = manifest.find(m => m.account === row.account);
        if (!meta || !meta.retirement) return;
        const year = String(row.year);
        contribByYear[year] = (contribByYear[year] || 0) + row.amount;
    });

    // Running cumulative per month: credit year Y contributions at December of year Y
    const sortedContribYears = Object.keys(contribByYear).sort();
    let running = 0;
    // Pre-credit any years that ended before our data starts
    sortedContribYears.forEach(year => {
        if (year < String(fy) || (year === String(fy) && fm > 12)) {
            running += contribByYear[year];
        }
    });

    const cumulativeContributions = months.map(month => {
        const [year, mon] = month.split('-');
        if (mon === '12' && contribByYear[year]) {
            running += contribByYear[year];
            delete contribByYear[year]; // prevent double-counting
        }
        return running;
    });

    return { months, balances, cumulativeContributions };
}

/**
 * Compute latest positions data split by retirement vs non-retirement.
 * Forward-fills per (account, position): the last known value as of the viewed year is used.
 * @param {Array} rawPositions - Raw positions CSV rows ({date, account, position, value})
 * @param {Array} manifest - Manifest data with account metadata
 * @returns {{ retirement: Array<{label, value}>, nonRetirement: Array<{label, value}> }}
 */
function computePositionsData(rawPositions, manifest) {
    const manifestMap = Object.fromEntries(manifest.map(m => [m.account, m]));

    const retirementMap = {};
    const nonRetirementMap = {};

    for (const { account, position, value } of latestPositions(rawPositions)) {
        const meta = manifestMap[account];
        const isRetirement = meta?.retirement ?? false;
        const target = isRetirement ? retirementMap : nonRetirementMap;
        target[position] = (target[position] || 0) + value;
    }

    const toArray = (map) => Object.entries(map)
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value);

    return {
        retirement: toArray(retirementMap),
        nonRetirement: toArray(nonRetirementMap)
    };
}

/**
 * Expand positions into their underlying fund constituents across all accounts.
 * For funds/ETFs with holdings data, each position's value is distributed
 * proportionally to its constituents. For direct stocks or funds with no
 * holdings data, the position itself is treated as the underlying.
 * @param {{ retirement: Array<{label, value}>, nonRetirement: Array<{label, value}> }} positionsData
 * @param {Object|null} positionHoldings - Map of ticker → {symbol: holdingPercent}
 * @returns {Array<{label, value}>} Sorted descending by value
 */
function computeUnderlyingPositions(positionsData, positionHoldings) {
    const underlyingMap = {};
    const allPositions = [...positionsData.retirement, ...positionsData.nonRetirement];

    allPositions.forEach(({ label: ticker, value }) => {
        const holdings = positionHoldings?.[ticker];
        if (holdings && Object.keys(holdings).length > 0) {
            Object.entries(holdings).forEach(([symbol, pct]) => {
                underlyingMap[symbol] = (underlyingMap[symbol] || 0) + value * pct;
            });
        } else {
            underlyingMap[ticker] = (underlyingMap[ticker] || 0) + value;
        }
    });

    const entries = Object.entries(underlyingMap)
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value);

    const total = entries.reduce((s, e) => s + e.value, 0);
    const threshold = total * 0.005;
    const significant = entries.filter(e => e.value >= threshold);
    const otherValue = entries.filter(e => e.value < threshold).reduce((s, e) => s + e.value, 0);
    if (otherValue > 0) significant.push({ label: 'other', value: otherValue });
    return significant;
}

/**
 * Compute monthly aggregate snapshots for ProjectionLab's restoreProgress() API.
 * Covers the full CSV history across all snapshot sources, forward-filling per account.
 * @param {Object} rawData - Object returned by dataLoader (keys: cash, securities, property, debt, manifest)
 * @param {Array} manifest - Manifest data with account metadata (same as rawData.manifest)
 * @returns {Array} Array of monthly progress entries sorted ascending by date:
 *   { date, savings, taxDeferred, taxFree, taxable, assets, debt, loans, crypto, netWorth }
 *   date is a Unix ms timestamp for the 1st of the month.
 */
function computeProgressHistory(rawData, manifest) {
    const sources = [
        { rows: rawData.cash || [], sourceType: 'cash' },
        { rows: rawData.securities || [], sourceType: 'securities' },
        { rows: rawData.property || [], sourceType: 'property' },
        { rows: rawData.debt || [], sourceType: 'debt' }
    ];

    // Collect all months that appear in any source
    const allMonthsSet = new Set();
    sources.forEach(({ rows }) => {
        rows.forEach(row => {
            allMonthsSet.add(formatMonth(row.date));
        });
    });

    if (allMonthsSet.size === 0) return [];

    const allMonths = [...allMonthsSet].sort();

    // Build per-account timeline: account → [{month, value}] sorted ascending (latest wins per month)
    const accountSnaps = {};
    sources.forEach(({ rows }) => {
        rows.forEach(row => {
            const month = formatMonth(row.date);
            if (!accountSnaps[row.account]) accountSnaps[row.account] = {};
            const existing = accountSnaps[row.account][month];
            if (!existing || row.date >= existing.date) {
                accountSnaps[row.account][month] = { date: row.date, value: row.value };
            }
        });
    });

    // Forward-fill helper: last known value for an account at or before targetMonth
    const accountTimelines = {};
    Object.entries(accountSnaps).forEach(([account, monthMap]) => {
        accountTimelines[account] = Object.entries(monthMap)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, { value }]) => ({ month, value }));
    });

    function valueAt(account, targetMonth) {
        const timeline = accountTimelines[account];
        if (!timeline || timeline.length === 0) return 0;
        let result = 0;
        for (const row of timeline) {
            if (row.month <= targetMonth) result = row.value;
            else break;
        }
        return result;
    }

    // Index manifest by account name for fast lookup
    const manifestMap = Object.fromEntries(manifest.map(m => [m.account, m]));

    // Build result: one entry per month
    return allMonths.map(month => {
        let savings = 0;
        let taxDeferred = 0;
        let taxFree = 0;
        let taxable = 0;
        let assets = 0;
        let debt = 0;

        Object.keys(accountTimelines).forEach(account => {
            const meta = manifestMap[account];
            if (!meta) return;

            const value = valueAt(account, month);
            const accountType = meta.type;

            if (accountType === 'cash') {
                savings += value;
            } else if (accountType === 'securities') {
                if (meta.retirement === true) {
                    const treatment = (meta.tax_treatment || '').toLowerCase();
                    if (treatment === 'roth ira' || treatment === 'roth 401(k)') {
                        taxFree += value;
                    } else {
                        taxDeferred += value;
                    }
                } else {
                    taxable += value;
                }
            } else if (accountType === 'property') {
                assets += value;
            } else if (accountType === 'debt') {
                debt += Math.abs(value);
            }
        });

        const netWorth = savings + taxDeferred + taxFree + taxable + assets - debt;

        // Unix ms timestamp for the 1st of the month
        const [year, mon] = month.split('-').map(Number);
        const date = Date.UTC(year, mon - 1, 1);

        return {
            date,
            savings,
            taxDeferred,
            taxFree,
            taxable,
            assets,
            debt,
            loans: 0,
            crypto: 0,
            netWorth
        };
    });
}

/**
 * Aggregate positions by sector using per-fund sector weightings.
 * Each position's value is distributed across sectors proportionally.
 * @param {{ retirement: Array<{label, value}>, nonRetirement: Array<{label, value}> }} positionsData
 * @param {Object|null} positionSectors - Map of ticker → {sector_name: weight} (fractions)
 * @returns {Array<{label, value}>} Sorted descending by value
 */
function computeSectorPositions(positionsData, positionSectors) {
    const sectorMap = {};
    const allPositions = [...positionsData.retirement, ...positionsData.nonRetirement];

    allPositions.forEach(({ label: ticker, value }) => {
        const sectors = positionSectors?.[ticker];
        if (sectors && Object.keys(sectors).length > 0) {
            Object.entries(sectors).forEach(([sector, pct]) => {
                sectorMap[sector] = (sectorMap[sector] || 0) + value * pct;
            });
        } else {
            sectorMap['other'] = (sectorMap['other'] || 0) + value;
        }
    });

    return Object.entries(sectorMap)
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value);
}
