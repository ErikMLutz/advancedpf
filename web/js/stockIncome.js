// Finance Dashboard - Income for a budget year
// Works out income from budget.yaml: salary, bonus, 401(k) match, and the stock income (RSU and ESPP),
// which depends on the share price of the day. It runs here because only the browser can read the
// budget; the server just keeps price histories.
//
// Assumes stock is sold the day it is received. ESPP income is the profit, not the money put in.

/** js-yaml turns unquoted dates into UTC Date objects; compare dates as YYYY-MM-DD text. */
function budgetDay(value) {
    return value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
}

function addDays(day, n) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + n);
    return date.toISOString().slice(0, 10);
}

const incomeEntries = (income, name) => income?.[name] ?? income?.[name.toUpperCase()] ?? [];

/** Every ticker whose prices the budget needs. */
function stockIncomeTickers(budgetConfig) {
    const tickers = Object.values(budgetConfig?.budgets ?? {}).flatMap(({ income } = {}) =>
        [...incomeEntries(income, 'rsu'), ...incomeEntries(income, 'espp')].map(e => e.ticker));
    return [...new Set(tickers)].sort();
}

/**
 * The closing price on a day, or on the last trading day before it. For a day still to come, the latest price.
 * @param {Object<string, number>} history - YYYY-MM-DD -> price as traded that day, oldest first
 */
function priceOn(history, day, today) {
    const days = Object.keys(history ?? {});
    const from = addDays(day, -7); // long enough for any holiday, short enough to notice missing data
    const match = day > today ? days.at(-1) : days.findLast(d => d <= day && d >= from);
    if (match === undefined) throw Object.assign(new Error('a share price needed for the budget is missing'), { missingPrice: true });
    return history[match];
}

/**
 * Income per year, in the shape the budget charts use. `prices` is ticker -> history.
 * A year that needs a price that is missing gets no income, rather than a wrong one.
 */
function computeBudgetIncome(budgetConfig, prices, today) {
    const years = Object.entries(budgetConfig?.budgets ?? {});
    return Object.fromEntries(years.map(([year, data]) => {
        try {
            return [year, { income: incomeForYear(year, data?.income ?? {}, prices, today) }];
        } catch (e) {
            console.warn(`Could not work out the budget income for ${year}:`, e.message);
            return [year, { income: null, missingPrice: !!e.missingPrice }];
        }
    }));
}

function incomeForYear(year, income, prices, today) {
    const sum = (values) => values.reduce((a, b) => a + b, 0);
    const salaries = (income.salary ?? []).map(s => ({ start: budgetDay(s.start), end: budgetDay(s.end), value: Number(s.value) }));
    const salaryOn = (day) => salaries.find(s => s.start <= day && day < s.end)?.value ?? 0;
    const paydays = [];
    if (salaries.length) {
        // Paid every two weeks, counted from the first salary's start
        for (let day = salaries.map(s => s.start).sort()[0]; day <= `${year}-12-31`; day = addDays(day, 14)) {
            if (day >= `${year}-01-01`) paydays.push(day);
        }
    }

    const salary = sum(paydays.map(day => salaryOn(day) / 26));
    const bonus = sum((income.bonus ?? []).map(b => salaryOn(budgetDay(b.date)) * b.percentage * b.modifier));
    const rsu = sum(incomeEntries(income, 'rsu').map(r => Math.trunc(r.shares) * priceOn(prices[r.ticker], budgetDay(r.date), today)));
    const ltc = sum(incomeEntries(income, 'ltc').map(e => Number(e.value)));

    const espp = sum(incomeEntries(income, 'espp').map((e) => {
        const bought = budgetDay(e.date);
        const periodStart = Number(bought.slice(5, 7)) <= 6 ? `${year}-01-01` : `${year}-07-01`;
        const paidIn = sum(paydays.filter(day => day >= periodStart && day <= bought)
            .map(day => salaryOn(day) / 26 * e.salary_contributions));
        const price = priceOn(prices[e.ticker], bought, today);
        const discount = Number(e.discount || e.discout || 0); // the real file has had it misspelled
        const cost = Math.min(Number(e.grant_date_fmv), price) * (1 - discount);
        return cost > 0 ? paidIn / cost * price - paidIn : 0;
    }));

    const match = (salary + bonus) * (income['401k_match'] ?? 0);
    const cents = (v) => Math.round(v * 100) / 100;
    return {
        salary: cents(salary), bonus: cents(bonus), RSU: cents(rsu), LTC: cents(ltc), ESPP: cents(espp),
        '401k_match': cents(match), total: cents(salary + bonus + rsu + ltc + espp + match),
    };
}
