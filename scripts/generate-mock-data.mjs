#!/usr/bin/env node
// Generate a complete, realistic, *fictional* data set for development and tests.
//
// Unlike scripts/generate-fake-data.js, this never touches data/ (the real-data folder):
// it writes to mock-data/ by default and refuses to write into data/.
// It is deterministic: the same --seed and --today always give the same files,
// so tests and screenshots are stable.
//
// Usage:
//   node scripts/generate-mock-data.mjs [--out mock-data] [--seed 42] [--today YYYY-MM-DD]
//
// Output (formats match what web/js/dataLoader.js and dashboard.js read):
//   <out>/cash.csv property.csv debt.csv securities.csv   snapshot rows: date,account,value
//   <out>/credit.csv cash_spending.csv                    event rows:    date,account,value
//                                                         (credit.csv = card bill payments)
//   <out>/positions.csv                                   date,account,position,value
//   <out>/income.csv  savings.csv                         annual rows
//   <out>/manifest.yaml  budget.yaml
//   <out>/web-data/*.json   stand-ins for the files the fetch-* scripts write to web/data/

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REAL_DATA_DIR = path.join(REPO_ROOT, 'data');

// ---------------------------------------------------------------------------
// Deterministic random numbers (mulberry32)
// ---------------------------------------------------------------------------

export function makeRng(seed) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        next,
        between: (lo, hi) => lo + (hi - lo) * next(),
        int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
        normal: (mean = 0, sd = 1) => {
            const u = Math.max(next(), 1e-12);
            const v = next();
            return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
        },
        pick: (arr) => arr[Math.floor(next() * arr.length)],
    };
}

// ---------------------------------------------------------------------------
// Date helpers (all dates are plain YYYY-MM-DD strings; no time zones involved)
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d = 1) => `${y}-${pad(m)}-${pad(d)}`;

function monthsBetween(startY, startM, endY, endM) {
    const out = [];
    let y = startY, m = startM;
    while (y < endY || (y === endY && m <= endM)) {
        out.push({ y, m });
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    return out;
}

const round2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------------------
// The fictional household
// ---------------------------------------------------------------------------

export const START = { y: 2014, m: 1 };

// Accounts, with the manifest fields the dashboard understands.
export const ACCOUNTS = {
    '/mockbank/checking':       { type: 'cash', retirement: false, title: 'Everyday Checking' },
    '/mockbank/savings':        { type: 'cash', retirement: false, title: 'Rainy Day Savings', opened: 2016 },
    '/mockcard/visa':           { type: 'debt', retirement: false, title: 'Mock Visa' },
    '/mockcard/amex':           { type: 'debt', retirement: false, title: 'Mock Amex', opened: 2019 },
    '/mockbroker/401k':         { type: 'securities', retirement: true, title: 'Workplace 401(k)' },
    '/mockbroker/roth/401k':    { type: 'securities', retirement: true, tax_treatment: 'roth 401(k)', title: 'Workplace Roth 401(k)', opened: 2020 },
    '/mockbroker/roth/ira':     { type: 'securities', retirement: true, tax_treatment: 'roth ira', title: 'Roth IRA' },
    '/mockbroker/rollover/ira': { type: 'securities', retirement: true, tax_treatment: 'traditional ira', title: 'Rollover IRA', opened: 2018 },
    '/mockbroker/hsa':          { type: 'securities', retirement: true, tax_treatment: 'hsa', title: 'HSA', opened: 2017 },
    '/mockbroker/taxable':      { type: 'securities', retirement: false, title: 'Taxable Brokerage' },
    '/property/condo':          { type: 'property', retirement: false, title: 'Maple Street Condo',
                                  primary_residence_since: '2014-01-01', primary_residence_until: '2019-05-31',
                                  investment_since: '2019-06-01' },
    '/property/house':          { type: 'property', retirement: false, title: 'Birch Lane House',
                                  primary_residence_since: '2019-06-01', opened: 2019, openedMonth: 6 },
    '/mocklender/condo-mortgage': { type: 'debt', retirement: false, debt_applies_to: '/property/condo', title: 'Condo Mortgage' },
    '/mocklender/house-mortgage': { type: 'debt', retirement: false, debt_applies_to: '/property/house', title: 'House Mortgage', opened: 2019, openedMonth: 6 },
};

// Fund tickers are public symbols, used only so the positions views have realistic labels.
const PORTFOLIOS = {
    '/mockbroker/401k':         { FXAIX: 0.6, FSMDX: 0.15, FTIHX: 0.15, FXNAX: 0.1 },
    '/mockbroker/roth/401k':    { FXAIX: 0.7, FTIHX: 0.3 },
    '/mockbroker/roth/ira':     { VTI: 0.8, VXUS: 0.2 },
    '/mockbroker/rollover/ira': { VTI: 0.5, BND: 0.5 },
    '/mockbroker/hsa':          { FZROX: 1.0 },
    '/mockbroker/taxable':      { VTI: 0.55, VXUS: 0.25, BND: 0.1, AAPL: 0.05, MSFT: 0.05 },
};

function opened(meta, y, m) {
    if (!meta.opened) return true;
    if (y > meta.opened) return true;
    return y === meta.opened && m >= (meta.openedMonth || 1);
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

export function generate({ seed = 42, today = new Date().toISOString().slice(0, 10) } = {}) {
    const rng = makeRng(seed);
    const [ty, tm] = today.split('-').map(Number);
    const months = monthsBetween(START.y, START.m, ty, tm);
    const currentYear = ty;

    // Market: one shared monthly return so accounts move together, like real markets.
    const marketReturn = {};
    for (const { y, m } of months) {
        marketReturn[`${y}-${m}`] = rng.normal(0.007, 0.035);
    }

    const cash = [], property = [], debt = [], securities = [], credit = [], cashSpending = [];

    // --- cash ---
    let checking = 4200, savings = 0;
    for (const { y, m } of months) {
        checking = Math.max(800, checking + rng.normal(250, 1800));
        cash.push({ date: ymd(y, m), account: '/mockbank/checking', value: round2(checking) });
        if (opened(ACCOUNTS['/mockbank/savings'], y, m)) {
            savings = Math.max(0, savings + rng.normal(450, 600) + savings * 0.002);
            if (y === 2019 && m === 6) savings = Math.max(0, savings - 25000); // house down payment
            cash.push({ date: ymd(y, m), account: '/mockbank/savings', value: round2(savings) });
        }
    }

    // --- securities (monthly contributions + shared market return + a little noise) ---
    const balances = {
        '/mockbroker/401k': 18000, '/mockbroker/roth/401k': 0, '/mockbroker/roth/ira': 9000,
        '/mockbroker/rollover/ira': 0, '/mockbroker/hsa': 0, '/mockbroker/taxable': 12000,
    };
    const monthlyContribution = {
        '/mockbroker/401k': 1200, '/mockbroker/roth/401k': 600, '/mockbroker/roth/ira': 500,
        '/mockbroker/rollover/ira': 0, '/mockbroker/hsa': 300, '/mockbroker/taxable': 900,
    };
    const securitiesHistory = {}; // `${account}|${y}-${m}` -> value, for positions
    for (const { y, m } of months) {
        const r = marketReturn[`${y}-${m}`];
        for (const account of Object.keys(balances)) {
            if (!opened(ACCOUNTS[account], y, m)) continue;
            if (account === '/mockbroker/rollover/ira' && y === 2018 && m === 1) {
                balances[account] += 31000; // old 401(k) rolled over
            }
            const bondHeavy = account === '/mockbroker/rollover/ira';
            const accountReturn = (bondHeavy ? r * 0.5 : r) + rng.normal(0, 0.004);
            balances[account] = Math.max(0, balances[account] * (1 + accountReturn) + monthlyContribution[account]);
            securities.push({ date: ymd(y, m), account, value: round2(balances[account]) });
            securitiesHistory[`${account}|${y}-${m}`] = balances[account];
        }
    }

    // --- property ---
    let condo = 210000, house = 0;
    for (const { y, m } of months) {
        condo *= 1 + rng.normal(0.003, 0.004);
        property.push({ date: ymd(y, m), account: '/property/condo', value: round2(condo) });
        if (opened(ACCOUNTS['/property/house'], y, m)) {
            if (house === 0) house = 465000;
            house *= 1 + rng.normal(0.0035, 0.004);
            property.push({ date: ymd(y, m), account: '/property/house', value: round2(house) });
        }
    }

    // --- debt: mortgages amortize, with rows filled forward to the payoff date,
    //     the way the real debt.csv is (see specs/01-projection-lab-sync.md) ---
    const amortize = (account, principal, annualRate, years, startY, startM) => {
        const n = years * 12;
        const r = annualRate / 12;
        const payment = principal * r / (1 - Math.pow(1 + r, -n));
        let bal = principal;
        let y = startY, mo = startM;
        for (let i = 0; i <= n; i++) {
            debt.push({ date: ymd(y, mo), account, value: round2(-Math.max(0, bal)) });
            bal = bal * (1 + r) - payment;
            mo += 1;
            if (mo > 12) { mo = 1; y += 1; }
        }
    };
    amortize('/mocklender/condo-mortgage', 168000, 0.0425, 15, 2014, 1);
    amortize('/mocklender/house-mortgage', 372000, 0.0375, 30, 2019, 6);

    // Credit cards are in the manifest (as debt, with no debt_applies_to) so validateData()
    // accepts credit.csv; they get no balance rows, and the dashboard leaves them out of net worth.

    // --- credit card bill payments (events; negative = paid). Spending is tracked by whole
    //     card bills, not by purchase: one payment per card per month, the full statement
    //     balance, with an occasional extra payment. A month's bill is only there once its
    //     payment date has passed. ---
    for (const { y, m } of months) {
        const seasonal = m === 12 ? 1.35 : m === 1 ? 1.2 : m === 7 ? 1.15 : 1.0;
        const cards = [['/mockcard/visa', 1900, 18]];
        if (opened(ACCOUNTS['/mockcard/amex'], y, m)) cards.push(['/mockcard/amex', 1100, 24]);
        for (const [card, typical, dueDay] of cards) {
            const date = ymd(y, m, dueDay);
            if (date > today) continue;
            const bill = Math.max(150, rng.normal(typical, typical * 0.25)) * seasonal;
            credit.push({ date, account: card, value: round2(-bill) });
            if (rng.next() < 0.08) {
                const extra = ymd(y, m, Math.min(28, dueDay + 3));
                if (extra <= today) credit.push({ date: extra, account: card, value: round2(-rng.between(100, 600)) });
            }
        }
    }
    credit.sort((a, b) => a.date.localeCompare(b.date));

    // --- cash spending: rare, large, free-text "accounts" ---
    const cashItems = ['contractor — deck repair', 'venmo — beach trip split', 'check — piano lessons',
                       'wire — furniture deposit', 'venmo — concert tickets', 'check — tree removal'];
    for (const { y, m } of months) {
        if (y < 2020) continue;
        if (rng.next() < 0.3) {
            const isCurrent = y === ty && m === tm;
            const lastDay = isCurrent ? Math.max(1, Number(today.slice(8, 10))) : 28;
            cashSpending.push({ date: ymd(y, m, rng.int(1, lastDay)), account: rng.pick(cashItems), value: round2(-rng.between(150, 4500)) });
        }
    }

    // --- positions: a snapshot each January plus the current month, splitting each
    //     account's balance across its funds ---
    const positions = [];
    const snapshotMonths = months.filter(({ y, m }) => (m === 1 && y >= 2020) || (y === ty && m === tm));
    for (const { y, m } of snapshotMonths) {
        for (const [account, weights] of Object.entries(PORTFOLIOS)) {
            const bal = securitiesHistory[`${account}|${y}-${m}`];
            if (!bal) continue;
            for (const [ticker, w] of Object.entries(weights)) {
                const drift = 1 + rng.normal(0, 0.03);
                positions.push({ date: ymd(y, m), account, position: ticker, value: round2(bal * w * drift) });
            }
        }
    }

    // --- income (completed years only; the current year comes from the budget) ---
    const income = [];
    let salary = 92000;
    for (let y = 2016; y < currentYear; y++) {
        salary *= 1 + rng.between(0.025, 0.08);
        const total = Math.round(salary * rng.between(1.05, 1.2));
        income.push({
            year: y,
            total_income: total,
            federal_income_tax: Math.round(total * rng.between(0.15, 0.19)),
            state_income_tax: Math.round(total * 0.0475),
            social_security: Math.round(Math.min(total, 160200) * 0.062),
            medicare: Math.round(total * 0.0145),
        });
    }

    // --- savings (annual contributions; one withdrawal year) ---
    const savingsRows = [];
    for (let y = 2016; y < currentYear; y++) {
        savingsRows.push({ year: y, account: '/mockbroker/401k', amount: Math.round(rng.between(14000, 19000)) });
        if (y >= 2020) savingsRows.push({ year: y, account: '/mockbroker/roth/401k', amount: Math.round(rng.between(6000, 8000)) });
        savingsRows.push({ year: y, account: '/mockbroker/roth/ira', amount: Math.round(rng.between(5500, 7000)) });
        if (y >= 2017) savingsRows.push({ year: y, account: '/mockbroker/hsa', amount: Math.round(rng.between(3400, 4150)) });
        savingsRows.push({ year: y, account: '/mockbroker/taxable', amount: Math.round(rng.between(6000, 15000)) });
        if (y === 2019) savingsRows.push({ year: y, account: '/mockbroker/taxable', amount: -Math.round(rng.between(18000, 22000)) });
    }

    const budgetYears = [currentYear - 1, currentYear, currentYear + 1];
    const { budgetYaml, budgetJson } = generateBudget(rng, budgetYears, today, salary);

    return {
        csv: {
            'cash.csv': cash,
            'property.csv': property,
            'debt.csv': debt,
            'securities.csv': securities,
            'credit.csv': credit,
            'cash_spending.csv': cashSpending,
            'positions.csv': positions,
            'income.csv': income,
            'savings.csv': savingsRows,
        },
        text: {
            'manifest.yaml': manifestYaml(),
            'budget.yaml': budgetYaml,
        },
        webData: {
            'budget.json': budgetJson,
            'sp500_returns.json': sp500Returns(rng, currentYear),
            'position_info.json': positionInfo(),
            'position_holdings.json': positionHoldings(),
            'position_sectors.json': positionSectors(),
        },
    };
}

function manifestYaml() {
    const lines = ['# Fictional accounts generated by scripts/generate-mock-data.mjs', 'accounts:'];
    for (const [name, meta] of Object.entries(ACCOUNTS)) {
        lines.push(`  ${name}:`);
        for (const key of ['type', 'retirement', 'tax_treatment', 'debt_applies_to', 'title',
                           'primary_residence_since', 'primary_residence_until',
                           'investment_since', 'investment_until']) {
            if (meta[key] === undefined) continue;
            const v = meta[key];
            const needsQuotes = typeof v === 'string' && /[:#()]/.test(v) && !/^\d{4}-\d{2}-\d{2}$/.test(v);
            lines.push(`    ${key}: ${needsQuotes ? JSON.stringify(v) : v}`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

function generateBudget(rng, years, today, lastSalary) {
    const yamlLines = ['# Fictional budget generated by scripts/generate-mock-data.mjs', 'budgets:'];
    const json = {};
    let salary = Math.round(lastSalary / 1000) * 1000;
    const isoToday = today;

    for (const year of years) {
        salary = Math.round(salary * 1.04 / 1000) * 1000;
        const isPastYear = `${year}-12-31` < isoToday;
        const isFuture = `${year}-01-01` > isoToday;
        // Fraction of the year elapsed, for year-to-date "value" fields.
        const elapsed = isPastYear ? 1 : isFuture ? 0 : (Number(isoToday.slice(5, 7)) - 1 + Number(isoToday.slice(8, 10)) / 31) / 12;

        const bonusPct = 0.1, bonusMod = round2(rng.between(0.9, 1.3));
        const rsuShares = [rng.int(20, 40), rng.int(20, 40)];
        const rsuPrice = round2(rng.between(80, 160));
        const espp = { grant: round2(rng.between(70, 120)), discount: 0.15, pct: 0.1 };
        const match = 0.04;

        yamlLines.push(`  ${year}:`);
        yamlLines.push('    income:');
        yamlLines.push('      salary:');
        yamlLines.push(`        - start: ${year}-01-01`);
        yamlLines.push(`          end: ${year + 1}-01-01`);
        yamlLines.push(`          value: ${salary}`);
        yamlLines.push('      bonus:');
        yamlLines.push(`        - date: ${year}-03-15`);
        yamlLines.push(`          percentage: ${bonusPct}`);
        yamlLines.push(`          modifier: ${bonusMod}`);
        yamlLines.push('      rsu:');
        yamlLines.push(`        - date: ${year}-05-20`);
        yamlLines.push('          ticker: MOCKCO');
        yamlLines.push(`          shares: ${rsuShares[0]}`);
        yamlLines.push(`        - date: ${year}-11-20`);
        yamlLines.push('          ticker: MOCKCO');
        yamlLines.push(`          shares: ${rsuShares[1]}`);
        yamlLines.push('      espp:');
        yamlLines.push(`        - date: ${year}-06-30`);
        yamlLines.push('          ticker: MOCKCO');
        yamlLines.push(`          grant_date_fmv: ${espp.grant}`);
        yamlLines.push(`          discount: ${espp.discount}`);
        yamlLines.push(`          salary_contributions: ${espp.pct}`);
        yamlLines.push(`      401k_match: ${match}`);

        const savingsGoals = [
            ['/mockbroker/401k', 23500], ['/mockbroker/roth/401k', 7000], ['/mockbroker/roth/ira', 7000],
            ['/mockbroker/hsa', 4300], ['/mockbroker/taxable', 24000],
        ];
        yamlLines.push('    savings:');
        for (const [account, goal] of savingsGoals) {
            const value = Math.round(goal * elapsed * rng.between(0.8, 1.15));
            yamlLines.push(`      - account: ${account}`);
            yamlLines.push(`        goal: ${goal}`);
            yamlLines.push(`        value: ${value}`);
        }

        yamlLines.push('    spending:');
        yamlLines.push('      baseline:');
        yamlLines.push('        - name: housing');
        yamlLines.push(`          budget: ${Math.round(rng.between(30000, 34000))}`);
        yamlLines.push('        - name: other');
        yamlLines.push(`          budget: ${Math.round(rng.between(28000, 36000))}`);
        yamlLines.push('          is_credit: true');
        yamlLines.push('      discretionary:');
        for (const [name, budget] of [['travel', 9000], ['home projects', 6000], ['gifts', 2500]]) {
            yamlLines.push(`        - name: ${name}`);
            yamlLines.push(`          budget: ${budget}`);
            yamlLines.push(`          value: ${Math.round(budget * elapsed * rng.between(0.6, 1.3))}`);
        }
        yamlLines.push('    taxes:');
        yamlLines.push(`      expected_rate: ${round2(rng.between(0.27, 0.31))}`);

        // budget.json mirrors scripts/fetch-budget-data.py's output shape, with a fixed mock price.
        const bonus = salary * bonusPct * bonusMod;
        const rsu = (rsuShares[0] + rsuShares[1]) * rsuPrice;
        const esppContrib = salary / 2 * espp.pct;
        const esppIncome = esppContrib / (Math.min(espp.grant, rsuPrice) * (1 - espp.discount)) * rsuPrice - esppContrib;
        const matchAmount = (salary + bonus) * match;
        const total = salary + bonus + rsu + esppIncome + matchAmount;
        json[String(year)] = {
            income: {
                salary: round2(salary), bonus: round2(bonus), RSU: round2(rsu), LTC: 0,
                ESPP: round2(esppIncome), '401k_match': round2(matchAmount), total: round2(total),
            },
        };
    }
    return { budgetYaml: yamlLines.join('\n') + '\n', budgetJson: json };
}

function sp500Returns(rng, currentYear) {
    const out = {};
    for (let y = 2020; y < currentYear; y++) out[String(y)] = Math.round(rng.normal(9, 15) * 10) / 10;
    return out;
}

function positionInfo() {
    const info = {
        FXAIX: ['Mock 500 Index Fund', 0.00015, 0.012], FSMDX: ['Mock Mid Cap Index', 0.00025, 0.011],
        FTIHX: ['Mock International Index', 0.0006, 0.028], FXNAX: ['Mock Bond Index', 0.00025, 0.035],
        FZROX: ['Mock Zero Total Market', 0, 0.011], VTI: ['Mock Total Stock Market ETF', 0.0003, 0.013],
        VXUS: ['Mock Total International ETF', 0.0005, 0.03], BND: ['Mock Total Bond ETF', 0.0003, 0.037],
        AAPL: ['Mock Apple Shares', null, 0.004], MSFT: ['Mock Microsoft Shares', null, 0.007],
    };
    return Object.fromEntries(Object.entries(info).map(([t, [name, er, dy]]) => [t, { name, expense_ratio: er, dividend_yield: dy }]));
}

function positionHoldings() {
    const usLarge = { AAPL: 0.07, MSFT: 0.065, NVDA: 0.06, AMZN: 0.04, GOOGL: 0.035, META: 0.025, BRKB: 0.017, JPM: 0.014 };
    return {
        FXAIX: usLarge, VTI: Object.fromEntries(Object.entries(usLarge).map(([k, v]) => [k, round2(v * 0.85 * 1000) / 1000])),
        FZROX: Object.fromEntries(Object.entries(usLarge).map(([k, v]) => [k, round2(v * 0.85 * 1000) / 1000])),
        VXUS: { TSM: 0.025, ASML: 0.012, NESN: 0.009, SAP: 0.009 }, FTIHX: { TSM: 0.022, ASML: 0.011, NOVO: 0.009 },
        FSMDX: { MOCKMID1: 0.006, MOCKMID2: 0.005 }, BND: {}, FXNAX: {}, AAPL: {}, MSFT: {},
    };
}

function positionSectors() {
    const equity = { technology: 0.31, financials: 0.13, healthcare: 0.11, 'consumer cyclical': 0.1,
                     industrials: 0.09, communication: 0.09, other: 0.17 };
    const bonds = { 'government bonds': 0.65, 'corporate bonds': 0.35 };
    return { FXAIX: equity, VTI: equity, FZROX: equity, FSMDX: { industrials: 0.2, financials: 0.18, technology: 0.15, other: 0.47 },
             VXUS: { financials: 0.21, industrials: 0.15, technology: 0.14, other: 0.5 },
             FTIHX: { financials: 0.2, industrials: 0.16, technology: 0.13, other: 0.51 },
             BND: bonds, FXNAX: bonds, AAPL: { technology: 1 }, MSFT: { technology: 1 } };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export function toCSV(rows) {
    if (rows.length === 0) return '';
    const headers = Object.keys(rows[0]);
    const esc = (v) => {
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n') + '\n';
}

export function writeDataset(dataset, outDir) {
    const resolved = path.resolve(outDir);
    if (resolved === REAL_DATA_DIR || resolved.startsWith(REAL_DATA_DIR + path.sep)) {
        throw new Error(`refusing to write mock data into ${REAL_DATA_DIR}: that folder is for real data`);
    }
    fs.mkdirSync(path.join(resolved, 'web-data'), { recursive: true });
    for (const [name, rows] of Object.entries(dataset.csv)) {
        fs.writeFileSync(path.join(resolved, name), toCSV(rows));
    }
    for (const [name, text] of Object.entries(dataset.text)) {
        fs.writeFileSync(path.join(resolved, name), text);
    }
    for (const [name, obj] of Object.entries(dataset.webData)) {
        fs.writeFileSync(path.join(resolved, 'web-data', name), JSON.stringify(obj, null, 2) + '\n');
    }
    fs.writeFileSync(path.join(resolved, 'MOCK_DATA'), 'Fictional data from scripts/generate-mock-data.mjs. Safe to delete.\n');
    return resolved;
}

function parseArgs(argv) {
    const args = { out: path.join(REPO_ROOT, 'mock-data'), seed: 42, today: undefined };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--out') args.out = argv[++i];
        else if (a === '--seed') args.seed = Number(argv[++i]);
        else if (a === '--today') args.today = argv[++i];
        else if (a === '-h' || a === '--help') {
            console.log('usage: generate-mock-data.mjs [--out DIR] [--seed N] [--today YYYY-MM-DD]');
            process.exit(0);
        } else {
            throw new Error(`unknown argument: ${a}`);
        }
    }
    if (args.today && !/^\d{4}-\d{2}-\d{2}$/.test(args.today)) throw new Error('--today must be YYYY-MM-DD');
    return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseArgs(process.argv.slice(2));
    const dataset = generate({ seed: args.seed, ...(args.today ? { today: args.today } : {}) });
    const out = writeDataset(dataset, args.out);
    for (const [name, rows] of Object.entries(dataset.csv)) console.log(`  ${name.padEnd(18)} ${rows.length} rows`);
    console.log(`mock data written to ${out}`);
}
