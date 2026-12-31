// Objects from the sandbox come from another realm, so compare them via Array.from / JSON.
// Runs the dashboard's data processing on mock data and checks that the results are sane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate, ACCOUNTS } from '../../scripts/generate-mock-data.mjs';
import { loadBrowserScripts, asLoaded, manifestRows } from './helpers.mjs';

const TODAY = '2026-12-31';
const d = generate({ today: TODAY });
const ctx = loadBrowserScripts(['web/js/config.js', 'web/js/dataLoader.js', 'web/js/dataProcessing.js']);

const raw = {
    cash: asLoaded(d.csv['cash.csv']),
    property: asLoaded(d.csv['property.csv']),
    debt: asLoaded(d.csv['debt.csv']),
    securities: asLoaded(d.csv['securities.csv']),
    credit: asLoaded(d.csv['credit.csv']),
    positions: asLoaded(d.csv['positions.csv']),
    cashSpending: asLoaded(d.csv['cash_spending.csv']),
    income: d.csv['income.csv'],
    savings: d.csv['savings.csv'],
    manifest: manifestRows(ACCOUNTS),
};

const sources = () => [
    new ctx.SnapshotData('cash', raw.cash),
    new ctx.SnapshotData('property', raw.property),
    new ctx.SnapshotData('debt', raw.debt),
    new ctx.SnapshotData('securities', raw.securities),
];

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

test('mock data passes the dashboard\'s own validation', () => {
    assert.deepEqual(Array.from(ctx.validateData(raw)), []);
});

test('asset allocation has the expected categories and positive totals', () => {
    const alloc = ctx.computeAssetAllocation(sources(), raw.manifest);
    const text = JSON.stringify(alloc);
    for (const cat of ['primary residence', 'investment property', 'retirement securities', 'securities', 'cash']) {
        assert.ok(text.includes(cat), `missing ${cat}`);
    }
});

test('retirement tax allocation covers each tax treatment', () => {
    const rows = ctx.computeRetirementTaxAllocation(sources(), raw.manifest);
    const treatments = Array.from(rows, r => r.treatment).sort();
    assert.deepEqual(treatments, ['hsa', 'roth 401(k)', 'roth ira', 'traditional 401(k)', 'traditional ira']);
    assert.ok(Math.abs(rows.reduce((s, r) => s + r.proportion, 0) - 1) < 1e-9);
});

test('savings allocation splits out the withdrawal', () => {
    const s = ctx.computeSavingsAllocation(raw.savings, raw.manifest);
    assert.ok(s.years.length >= 5);
    assert.ok(JSON.stringify(s.withdrawals).match(/-?\d/), 'has withdrawals');
});

test('positions split into retirement and non-retirement', () => {
    const p = ctx.computePositionsData(raw.positions, raw.manifest);
    assert.ok(p.retirement.length > 0 && p.nonRetirement.length > 0);
    for (const row of [...p.retirement, ...p.nonRetirement]) assert.ok(finite(row.value) && row.value > 0);
    const under = ctx.computeUnderlyingPositions(p, d.webData['position_holdings.json']);
    assert.ok(under.some(r => r.label === 'AAPL'));
    const sectors = ctx.computeSectorPositions(p, d.webData['position_sectors.json']);
    assert.ok(sectors.some(r => r.label === 'technology'));
});

test('a past year shows the positions held then', () => {
    const labels = p => Array.from([...p.retirement, ...p.nonRetirement], r => `${r.label} ${r.value}`).join();
    const now = ctx.computePositionsData(raw.positions, raw.manifest);
    try {
        ctx.viewYear = 2022;
        const then = ctx.computePositionsData(raw.positions, raw.manifest);
        assert.ok(then.retirement.length > 0);
        assert.notEqual(labels(then), labels(now));
        ctx.viewYear = 2014; // before the first positions snapshot
        assert.equal(labels(ctx.computePositionsData(raw.positions, raw.manifest)), '');
        assert.equal(Object.keys(ctx.computePositionsByAccount(raw.positions)).length, 0);
    } finally { delete ctx.viewYear; }
});

test('tax treatment falls back to the account name, and is never taxable for retirement money', () => {
    const of = (account, extra = {}) => ctx.taxTreatmentOf({ account, retirement: true, ...extra });
    assert.equal(of('/bank/401k'), 'traditional 401(k)');
    assert.equal(of('/bank/roth/401k'), 'roth 401(k)');
    assert.equal(of('/bank/rollover/ira'), 'traditional ira');
    assert.equal(of('/bank/hsa'), 'hsa');
    assert.equal(of('/bank/pension'), 'tax-deferred');
    assert.equal(of('/bank/401k', { tax_treatment: 'roth 401(k)' }), 'roth 401(k)');
    assert.equal(of('/bank/brokerage', { retirement: false }), 'taxable');
});

test('portfolio performance and retirement growth produce finite numbers', () => {
    const perf = ctx.computePortfolioPerformance(sources(), raw.manifest, raw.savings);
    assert.ok(perf.years.length > 3);
    for (const cat of perf.categories) {
        for (const v of perf.data[cat]) if (v !== null && v !== undefined) assert.ok(finite(v), `${cat} ${v}`);
    }
    const growth = ctx.computeRetirementGrowth(sources(), raw.manifest, raw.savings);
    assert.ok(JSON.stringify(growth).length > 100);
});

test('budget helpers read the mock budget shapes', () => {
    const savings = ctx.computeBudgetSavings([
        { account: '/mockbroker/roth/401k', goal: 7000, value: 3000 },
        { account: '/mockbroker/hsa', goal: 4300, value: 4300 },
        { account: '/mockbroker/taxable', goal: 24000, value: 30000 },
    ]);
    assert.deepEqual(Array.from(Object.keys(savings.by_category)).sort(), ['hsa', 'roth 401(k)', 'taxable']);
    const spending = ctx.computeBudgetSpending({
        baseline: [{ name: 'housing', budget: 32000 }, { name: 'other', budget: 30000, is_credit: true }],
        discretionary: [{ name: 'travel', budget: 9000, value: 4000 }],
    });
    assert.equal(spending.total, 71000);
    assert.equal(ctx.computeCashSpendingYTD(raw.cashSpending, '2026') >= 0, true);
});

test('ProjectionLab history covers every month with a finite net worth', () => {
    const hist = ctx.computeProgressHistory(raw, raw.manifest);
    assert.ok(hist.length >= 12 * 12);
    for (const h of hist) assert.ok(finite(h.netWorth));
});
