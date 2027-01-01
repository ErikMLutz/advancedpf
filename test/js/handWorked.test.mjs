// Money calculations against answers worked out by hand on a few made-up rows.
// The mock data is tidy (every account, every month), so it can't show mistakes like the ones these look for.
// The expected numbers come from the comments, never from running the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserScripts } from './helpers.mjs';

// "Today" is March 15, 2026.
const now = new Date(2026, 2, 15, 12);
class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
}
const ctx = loadBrowserScripts(['web/js/config.js', 'web/js/dataLoader.js', 'web/js/dataProcessing.js'], { Date: FixedDate });

const row = (day, account, value) => {
    const [y, m, d] = day.split('-').map(Number);
    return { date: new FixedDate(y, m - 1, d), account, value };
};
const snapshot = (...rows) => new ctx.SnapshotData('mock', rows.map(r => row(...r)));
const plain = x => JSON.parse(JSON.stringify(x));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const inYear = (year, run) => {
    ctx.viewYear = year;
    try { return run(); } finally { delete ctx.viewYear; }
};

const MANIFEST = [
    { account: 'bank', type: 'cash' },
    { account: 'broker', type: 'securities' },
    { account: 'ira', type: 'securities', retirement: true, tax_treatment: 'roth ira' },
    { account: '401k', type: 'securities', retirement: true, tax_treatment: 'traditional 401(k)' },
    { account: 'house', type: 'property', primary_residence_since: '2020-01-01' },
    { account: 'mortgage', type: 'debt', debt_applies_to: 'house' },
];

test('a month with no entries keeps the last balance; the newest entry in a month wins', () => {
    const s = snapshot(['2026-01-05', 'bank', 100], ['2026-01-28', 'bank', 130]);
    assert.deepEqual(plain(s.valueByMonth(3)).map(m => m.value), [130, 130, 130]);
    assert.deepEqual(plain(s.valueByAccount()), [{ account: 'bank', value: 130, asOf: '2026-01' }]);
});

// January 100 + 50. In February only the bank was updated, to 110; the broker still has its 50.
test('an account that was not updated this month still counts', () => {
    const s = snapshot(['2026-01-10', 'bank', 100], ['2026-01-10', 'broker', 50], ['2026-02-10', 'bank', 110]);
    assert.deepEqual(plain(s.valueByMonth(3)).map(m => m.value), [150, 160, 160]);
});

// At the end of 2025 the last known balance was October's 100. January's 120 came later.
test('a past year shows the last balance known then', () => {
    const s = snapshot(['2025-10-10', 'bank', 100], ['2026-01-10', 'bank', 120]);
    assert.deepEqual(inYear(2025, () => plain(s.valueByAccount())), [{ account: 'bank', value: 100, asOf: '2025-10' }]);
});

// 100 until it was closed in February with a 0; the broker's 50 is from before the months asked for.
test('a closed account stops counting; an entry from long ago still does', () => {
    const s = snapshot(['2026-01-10', 'bank', 100], ['2026-02-10', 'bank', 0], ['2024-05-10', 'broker', 50]);
    assert.deepEqual(plain(s.valueByMonth(3)).map(m => m.value), [150, 50, 50]);
    assert.deepEqual(plain(s.valueByAccount()), [{ account: 'broker', value: 50, asOf: '2024-05' }]);
    assert.deepEqual(plain(s.changeByMonth(2)).map(m => m.change), [-100, 0]);
});

// Entries after the month being viewed, such as a planned mortgage payoff, don't count yet.
test('an entry for a later month waits for that month', () => {
    const s = snapshot(['2026-01-10', 'mortgage', -100], ['2026-06-01', 'mortgage', 0]);
    assert.deepEqual(plain(s.valueByMonth(3)).map(m => m.value), [-100, -100, -100]);
    assert.equal(plain(s.valueByAccount())[0].value, -100);
});

// In March, a balance from December is 3 months old; one from January isn't.
test('the accounts table says which balances are old', () => {
    const table = ctx.computeAccountsTable([snapshot(['2026-01-31', 'bank', 1], ['2025-12-31', 'broker', 2], ['2026-03-01', 'house', 9], ['2025-06-30', 'mortgage', -3])], MANIFEST, []);
    assert.deepEqual(plain(table.nonRetirement).map(r => [r.account, r.oldBalance]),
        [['house', null], ['mortgage', '2025-06'], ['broker', '2025-12'], ['bank', null]]);
});

// House 500 - 300 owed = 200. With 100 in the bank and 100 in the IRA: 200 + 100 + 100 = 400.
test('a mortgage comes off the house, once', () => {
    const sources = [snapshot(['2026-03-01', 'bank', 100], ['2026-03-01', 'ira', 100], ['2026-03-01', 'house', 500], ['2026-03-01', 'mortgage', -300])];
    const accounts = plain(ctx.getAccountsWithMetadata(sources, MANIFEST));
    assert.equal(accounts.find(a => a.account === 'house').value, 200);
    assert.equal(accounts.reduce((sum, a) => sum + a.value, 0), 400);
    const table = ctx.computeAccountsTable(sources, MANIFEST, []);
    assert.equal(table.nonRetirementTotal, 300);
    assert.equal(table.retirementTotal, 100);
});

// 300 of 400 is 75%.
test('retirement money splits by tax treatment', () => {
    const sources = [snapshot(['2026-03-01', 'ira', 300], ['2026-03-01', '401k', 100], ['2026-03-01', 'bank', 999])];
    assert.deepEqual(plain(ctx.computeRetirementTaxAllocation(sources, MANIFEST)), [
        { treatment: 'roth ira', value: 300, proportion: 0.75 }, { treatment: 'traditional 401(k)', value: 100, proportion: 0.25 }]);
});

// 1000 grew to 1300 with 200 put in, so 100 was earned. On the average balance, 1150, that is 8.7%.
test('money put in is not counted as return', () => {
    const sources = [snapshot(['2024-12-31', 'broker', 1000], ['2025-12-31', 'broker', 1300])];
    const perf = ctx.computePortfolioPerformance(sources, MANIFEST, [
        { year: 2024, account: 'broker', amount: 50 }, { year: 2025, account: 'broker', amount: 200 }]);
    assert.deepEqual(plain(perf.years), ['2025']);
    assert.deepEqual(plain(perf.data.securities), [8.7]);
});

// 500 + 100 saved and 50 taken out in one year: 600 in, -50 out, not 550.
test('a withdrawal does not hide savings', () => {
    const s = plain(ctx.computeSavingsAllocation([
        { year: 2025, account: 'broker', amount: 500 }, { year: 2025, account: 'broker', amount: 100 },
        { year: 2025, account: 'broker', amount: -50 }], MANIFEST));
    assert.deepEqual(s, { years: ['2025'], datasets: [{ category: 'securities', data: [600] }], withdrawals: [-50] });
});

// Goal 100 with 150 saved plans 150; goal 100 with 40 saved still plans 100. A finished year counts what was saved.
test('planned savings', () => {
    const entries = [{ account: '/b/ira', goal: 100, value: 150 }, { account: '/b/taxable', goal: 100, value: 40 }];
    assert.equal(ctx.computeBudgetSavings(entries).totalPlanned, 250);
    assert.equal(ctx.computeBudgetSavings(entries, true).totalPlanned, 190);
});

// 1000 in a fund that is all AAA and BBB, and 200 of AAA itself.
test('shares held directly are added to the same shares inside funds', () => {
    const positions = { retirement: [{ label: 'FUND', value: 1000 }], nonRetirement: [{ label: 'AAA', value: 200 }] };
    const rows = plain(ctx.computeUnderlyingPositions(positions, { FUND: { AAA: 0.3, BBB: 0.7 }, AAA: {} }));
    near(rows.find(r => r.label === 'AAA').value, 500);
    near(rows.find(r => r.label === 'BBB').value, 700);
});

// 1000 in a fund that is 30% AAA, and 200 of AAA itself: 300 + 200 = 500 AAA. The other 700 must not vanish.
test('money inside funds adds up', () => {
    const positions = { retirement: [{ label: 'FUND', value: 1000 }], nonRetirement: [{ label: 'AAA', value: 200 }] };
    const rows = plain(ctx.computeUnderlyingPositions(positions, { FUND: { AAA: 0.3 }, AAA: {} }));
    near(rows.find(r => r.label === 'AAA').value, 500);
    near(rows.reduce((sum, r) => sum + r.value, 0), 1200);
});

// The year so far counts only its own entries, as amounts spent.
test('cash spending this year', () => {
    assert.equal(ctx.computeCashSpendingYTD([row('2025-12-31', 'x', -10), row('2026-01-01', 'x', -20), row('2026-03-01', 'x', -5)], '2026'), 25);
});

test('file order does not matter; the last of two same-day rows wins', () => {
    const s = snapshot(['2026-02-10', 'bank', 3], ['2026-01-10', 'bank', 1], ['2026-02-10', 'bank', 4]);
    assert.deepEqual(plain(s.valueByMonth(3)).map(m => m.value), [1, 4, 4]);
});

test('a past year ends in its own December', () => {
    const s = snapshot(['2025-10-10', 'bank', 100], ['2026-01-10', 'bank', 120]);
    assert.deepEqual(inYear(2025, () => plain(s.valueByMonth(2))), [{ month: '2025-11', value: 100 }, { month: '2025-12', value: 100 }]);
});

// 1000 + 100: the cut-off is 5.5, so B (5) is in other: 595 + 5
test('the cut-off for naming a company counts the whole portfolio', () => {
    const p = { retirement: [{ label: 'F', value: 1000 }], nonRetirement: [{ label: 'C', value: 100 }] };
    const rows = plain(ctx.computeUnderlyingPositions(p, { F: { A: 0.4, B: 0.005 } }));
    assert.deepEqual(rows.map(r => r.label), ['A', 'C', 'other']);
    near(rows[2].value, 600);
});

test('a list of holdings that adds up to more than the fund takes nothing away', () => {
    const rows = plain(ctx.computeUnderlyingPositions({ retirement: [{ label: 'F', value: 100 }], nonRetirement: [] }, { F: { A: 0.6, B: 0.5 } }));
    near(rows.reduce((sum, r) => sum + r.value, 0), 110);
});

test('what the sectors of a fund do not cover is other', () => {
    const sectors = tech => plain(ctx.computeSectorPositions({ retirement: [{ label: 'F', value: 1000 }], nonRetirement: [] }, { F: { tech } }));
    assert.deepEqual(sectors(0.4), [{ label: 'other', value: 600 }, { label: 'tech', value: 400 }]);
    near(sectors(0.99).find(r => r.label === 'other').value, 10);
});

// Bank 100, a forgotten account 70, and -300 still owed on a house that was sold: the page shows all three, as net worth does.
test('every balance in net worth is somewhere in the accounts table', () => {
    const table = plain(ctx.computeAccountsTable([snapshot(['2026-03-01', 'bank', 100], ['2023-05-01', 'forgotten', 70],
        ['2026-03-01', 'house', 0], ['2026-03-01', 'mortgage', -300])], MANIFEST, []));
    assert.deepEqual(table.other.map(r => [r.account, r.value, r.oldBalance]), [['forgotten', 70, '2023-05'], ['mortgage', -300, null]]);
    assert.equal(table.nonRetirementTotal + table.retirementTotal + table.otherTotal, -130);
    const owned = plain(ctx.computeAccountsTable([snapshot(['2026-03-01', 'house', 500], ['2026-03-01', 'mortgage', -300])], MANIFEST, []));
    assert.deepEqual(owned.other, []); // the mortgage is already under its house
});

test('planned payments are not sent to ProjectionLab as history', () => {
    const raw = { cash: [row('2026-02-01', 'bank', 100)], debt: [row('2040-01-01', 'mortgage', 0)] };
    assert.equal(plain(ctx.computeProgressHistory(raw, MANIFEST)).length, 1);
    assert.equal(plain(ctx.computeProgressHistory({ cash: [row('2026-03-31', 'bank', 1)] }, MANIFEST)).length, 1); // this month is
});
