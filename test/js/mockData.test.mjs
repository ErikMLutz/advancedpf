import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { generate, writeDataset, toCSV, ACCOUNTS } from '../../scripts/generate-mock-data.mjs';
import { REPO_ROOT, parseCSV } from './helpers.mjs';

const TODAY = '2026-12-31';

// Column order the dashboard and the fetch scripts expect (from AGENTS.md, README and the code).
const EXPECTED_HEADERS = {
    'cash.csv': ['date', 'account', 'value'],
    'property.csv': ['date', 'account', 'value'],
    'debt.csv': ['date', 'account', 'value'],
    'securities.csv': ['date', 'account', 'value'],
    'credit.csv': ['date', 'account', 'value'],
    'cash_spending.csv': ['date', 'account', 'value'],
    'positions.csv': ['date', 'account', 'position', 'value'],
    'income.csv': ['year', 'total_income', 'federal_income_tax', 'state_income_tax', 'social_security', 'medicare'],
    'savings.csv': ['year', 'account', 'amount'],
};

test('same seed and date give identical data', () => {
    const a = generate({ seed: 7, today: TODAY });
    const b = generate({ seed: 7, today: TODAY });
    assert.deepEqual(a, b);
    const c = generate({ seed: 8, today: TODAY });
    assert.notDeepEqual(a.csv['cash.csv'], c.csv['cash.csv']);
});

test('every data file the dashboard reads is generated, with the expected columns', () => {
    const d = generate({ today: TODAY });
    for (const [name, headers] of Object.entries(EXPECTED_HEADERS)) {
        assert.ok(d.csv[name], `${name} missing`);
        assert.ok(d.csv[name].length > 0, `${name} empty`);
        assert.deepEqual(parseCSV(toCSV(d.csv[name])).headers, headers, name);
    }
    assert.ok(d.text['manifest.yaml'].startsWith('#') && d.text['manifest.yaml'].includes('\naccounts:\n'));
    assert.ok(d.text['budget.yaml'].includes('\nbudgets:\n'));
    for (const name of ['budget.json', 'sp500_returns.json', 'position_info.json', 'position_holdings.json', 'position_sectors.json']) {
        assert.ok(d.webData[name], `${name} missing`);
    }
});

test('dates are well formed and nothing after today except mortgage payoff rows', () => {
    const d = generate({ today: TODAY });
    for (const [name, rows] of Object.entries(d.csv)) {
        for (const r of rows) {
            if (!('date' in r)) continue;
            assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/, name);
            if (r.date > TODAY) {
                assert.equal(name, 'debt.csv', `${name} has a future row`);
                assert.match(r.account, /mortgage/);
            }
        }
    }
});

test('every account used in snapshot and credit files is in the manifest', () => {
    const d = generate({ today: TODAY });
    for (const name of ['cash.csv', 'property.csv', 'debt.csv', 'securities.csv', 'credit.csv', 'positions.csv', 'savings.csv']) {
        for (const r of d.csv[name]) assert.ok(ACCOUNTS[r.account], `${r.account} in ${name} not in manifest`);
    }
    for (const meta of Object.values(ACCOUNTS)) {
        if (meta.debt_applies_to) assert.ok(ACCOUNTS[meta.debt_applies_to]);
    }
});

test('values have the signs the dashboard expects', () => {
    const d = generate({ today: TODAY });
    assert.ok(d.csv['debt.csv'].every(r => r.value <= 0), 'debt is negative');
    assert.ok(d.csv['cash_spending.csv'].every(r => r.value < 0), 'cash spending is negative');
    assert.ok(d.csv['credit.csv'].every(r => r.value < 0), 'card bill payments are negative');
    assert.ok(d.csv['savings.csv'].some(r => r.amount < 0), 'one withdrawal year');
    for (const name of ['cash.csv', 'property.csv', 'securities.csv', 'positions.csv']) {
        assert.ok(d.csv[name].every(r => r.value >= 0), `${name} non-negative`);
    }
});

test('credit.csv holds card bill payments: about one per card per month', () => {
    const d = generate({ today: TODAY });
    const perCardMonth = {};
    for (const r of d.csv['credit.csv']) {
        const key = `${r.account}|${r.date.slice(0, 7)}`;
        perCardMonth[key] = (perCardMonth[key] || 0) + 1;
    }
    const counts = Object.values(perCardMonth);
    assert.ok(counts.every(n => n <= 2), 'at most a bill and one extra payment');
    assert.ok(counts.filter(n => n === 1).length > counts.length * 0.8, 'mostly one payment');
    assert.ok(perCardMonth['/mockcard/visa|2026-12'], 'this month\'s bill is there once paid');
    const early = generate({ today: '2026-12-10' });
    assert.ok(!early.csv['credit.csv'].some(r => r.date > '2026-12-10'), 'no bill before its date');
});

test('budget covers last, current and next year, and budget.json matches', () => {
    const d = generate({ today: TODAY });
    assert.deepEqual(Object.keys(d.webData['budget.json']), ['2025', '2026', '2027']);
    for (const y of ['2025', '2026', '2027']) {
        assert.match(d.text['budget.yaml'], new RegExp(`\\n  ${y}:\\n`));
        const inc = d.webData['budget.json'][y].income;
        const sum = inc.salary + inc.bonus + inc.RSU + inc.LTC + inc.ESPP + inc['401k_match'];
        assert.ok(Math.abs(sum - inc.total) < 0.05, `income parts add up for ${y}`);
    }
});

test('refuses to write into the real data folder', () => {
    const d = generate({ today: TODAY });
    assert.throws(() => writeDataset(d, path.join(REPO_ROOT, 'data')), /refusing/);
    assert.throws(() => writeDataset(d, path.join(REPO_ROOT, 'data', 'sub')), /refusing/);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'data', 'MOCK_DATA')), false);
});

test('writes a marked, complete folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-mock-'));
    writeDataset(generate({ today: TODAY }), dir);
    assert.ok(fs.existsSync(path.join(dir, 'MOCK_DATA')));
    for (const name of Object.keys(EXPECTED_HEADERS)) assert.ok(fs.existsSync(path.join(dir, name)));
    assert.ok(fs.existsSync(path.join(dir, 'web-data', 'budget.json')));
    fs.rmSync(dir, { recursive: true });
});
