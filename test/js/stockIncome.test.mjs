// Budget income from salary, bonus and stock (web/js/stockIncome.js), with sums done by hand.
import assert from 'assert/strict';
import test from 'node:test';
import { loadBrowserScripts } from './helpers.mjs';

const s = loadBrowserScripts(['web/js/stockIncome.js'], { console: { warn() {} } });
const plain = (value) => JSON.parse(JSON.stringify(value)); // objects from the sandbox have another prototype
const PRICES = { AAA: { '2025-05-16': 100, '2025-06-30': 50, '2025-12-30': 80 } };
const income = (data, today = '2025-12-31') => plain(s.computeBudgetIncome({ budgets: { 2025: { income: data } } }, PRICES, today))['2025'].income;

test('salary is paid every two weeks, at the rate of the day', () => {
    // From Jan 3: 26 paydays. The first 13 are up to Jun 20.
    const salary = [{ start: '2025-01-03', end: '2025-07-01', value: 26000 }, { start: '2025-07-01', end: '2026-01-01', value: 52000 }];
    const r = income({ salary, bonus: [{ date: '2025-03-15', percentage: 0.1, modifier: 1.5 }], '401k_match': 0.05 });
    assert.equal(r.salary, 13 * 1000 + 13 * 2000);
    assert.equal(r.bonus, 3900);
    assert.equal(r['401k_match'], (39000 + 3900) * 0.05);
    assert.equal(r.total, 39000 + 3900 + 2145);
});

test('stock counts at the last close on or before its day; stock still to come at the latest price', () => {
    const rsu = [{ ticker: 'AAA', shares: 10, date: '2025-05-18' }, { ticker: 'AAA', shares: 1, date: new Date('2025-06-30') }];
    assert.equal(income({ rsu }).RSU, 1050);
    assert.equal(income({ RSU: [{ ticker: 'AAA', shares: 2, date: '2026-03-01' }] }).RSU, 160);
    assert.equal(income({ ltc: [{ value: 500 }] }).LTC, 500);
});

test('ESPP income is the profit from the discount', () => {
    // 26 paydays of 1000; 13 of them in January to June, so 10% is 1300 paid in.
    const salary = [{ start: '2025-01-03', end: '2026-01-01', value: 26000 }];
    const espp = { ticker: 'AAA', date: '2025-06-30', salary_contributions: 0.1 };
    // Bought at 15% off the lower of 40 and 50, sold at 50
    assert.equal(income({ salary, espp: [{ ...espp, grant_date_fmv: 40, discount: 0.15 }] }).ESPP, Math.round((1300 / 34 * 50 - 1300) * 100) / 100);
    assert.equal(income({ salary, espp: [{ ...espp, grant_date_fmv: 60, discout: 0.5 }] }).ESPP, 1300);
});

test('a missing price leaves that year out, and only that year', () => {
    const rsu = (date) => ({ income: { rsu: [{ ticker: 'AAA', shares: 1, date }] } });
    const r = plain(s.computeBudgetIncome({ budgets: { 2024: rsu('2024-05-01'), 2025: rsu('2025-05-16') } }, PRICES, '2025-12-31'));
    assert.equal(r['2024'].income, null);
    assert.equal(r['2025'].income.RSU, 100);
    assert.deepEqual(plain(s.stockIncomeTickers({ budgets: { 2024: rsu('2024-05-01'), 2025: {} } })), ['AAA']);
    assert.deepEqual(plain(s.computeBudgetIncome(null, {}, '2025-12-31')), {});
});
