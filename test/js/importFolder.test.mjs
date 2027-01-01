// The checks on a data folder before it is encrypted and saved.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import { ACCOUNTS, generate, writeDataset } from '../../scripts/generate-mock-data.mjs';
import { loadBrowserScripts } from './helpers.mjs';

const page = loadBrowserScripts(['web/vendor/papaparse.js', 'web/vendor/js-yaml.js', 'web/js/importFolder.js'], { setTimeout });
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-import-'));
writeDataset(generate({ today: '2026-08-15' }), folder);
const mock = Object.fromEntries(fs.readdirSync(folder).filter(n => /\.(csv|yaml)$/.test(n)).map(n => [n, fs.readFileSync(path.join(folder, n), 'utf8')]));
fs.rmSync(folder, { recursive: true });

// Through JSON, because the sandbox has its own Array.
const check = (changes) => JSON.parse(JSON.stringify(page.checkDataFiles({ ...mock, ...changes })));

test('the mock data passes, also with windows line ends, blank lines and old months', () => {
    const { problems, warnings, rows } = check({});
    assert.deepEqual([problems, warnings], [[], []]);
    assert.ok(rows > 500);
    const cash = mock['cash.csv'].replace(/\n/g, '\r\n') + '\r\n\r\n';
    assert.deepEqual(check({ 'cash.csv': cash }).problems, []);
    const account = Object.keys(ACCOUNTS)[0];
    assert.deepEqual(check({ 'cash.csv': `date,account,value\n2014-01,${account},-1.5\n` }).problems, []);
});

test('problems say where, and never what', () => {
    const secret = '/mock/secret-account';
    const cases = [
        [`date,account,value\n\n2026-01-01,${secret},$98765`, 'cash.csv: line 3 has a value that is not a number'],
        [`date,account,value\n2026-01-01,${secret},"98,765"`, 'cash.csv: line 2 has a value that is not a number'],
        [`date,account,value\n2026-01-01,${secret},98,765`, 'cash.csv: line 2 has more fields than the header'],
        [`date,account,value\n2026-01-01,${secret}`, 'cash.csv: line 2 has fewer fields than the header'],
        [`date,account,value\n2026-01-01,${secret},`, 'cash.csv: line 2 has a value that is not a number'],
        [`date,account,value\n1/2/2026,${secret},98765`, 'cash.csv: line 2 has a date that is not YYYY-MM-DD'],
        [`date,account\n2026-01-01,${secret}`, 'cash.csv: missing column(s) value'],
        ['', 'cash.csv: missing column(s) date, account, value'],
    ];
    for (const [text, problem] of cases) {
        const result = check({ 'cash.csv': text });
        assert.deepEqual(result.problems, [problem]);
        assert.doesNotMatch(JSON.stringify(result), /secret|98/);
    }
    assert.deepEqual(check({ 'cash.csv': `date,account,value\n2026-01-01,${secret},98765` }).warnings, ['cash.csv: 1 account(s) not in manifest.yaml']);
    assert.match(check({ 'manifest.yaml': `accounts:\n  ${secret}: {type: cash\n  x` }).problems[0], /^manifest.yaml: not valid YAML$/);
    assert.deepEqual(check({ 'manifest.yaml': 'accounts:\n' }).problems, ['manifest.yaml: no "accounts" section']);
});

test('missing files', () => {
    const { 'debt.csv': _, 'budget.yaml': __, ...files } = mock;
    assert.deepEqual([...page.checkDataFiles(files).problems], ['debt.csv: missing']);
});

test('only data files directly in the picked folder are read', async () => {
    const file = (at) => ({ name: at.split('/').pop(), webkitRelativePath: at, text: async () => at });
    const files = await page.readPickedFiles(['data/cash.csv', 'data/old/debt.csv', 'data/passwords.txt', 'data/budget.yaml'].map(file));
    assert.deepEqual({ ...files }, { 'cash.csv': 'data/cash.csv', 'budget.yaml': 'data/budget.yaml' });
});
