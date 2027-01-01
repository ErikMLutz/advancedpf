// Adding rows to the data files, and sorting the card payments from the inbox. Mock data only.
import assert from 'assert/strict';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import { generate, writeDataset } from '../../scripts/generate-mock-data.mjs';
import { loadBrowserScripts } from './helpers.mjs';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-entries-'));
writeDataset(generate({ today: '2026-08-15' }), folder);
const mock = Object.fromEntries(fs.readdirSync(folder).filter(n => /\.(csv|yaml)$/.test(n)).map(n => [n, fs.readFileSync(path.join(folder, n), 'utf8')]));
fs.rmSync(folder, { recursive: true });

const page = loadBrowserScripts(['web/vendor/papaparse.js', 'web/vendor/js-yaml.js', 'web/js/vault.js', 'web/js/importFolder.js',
    'web/js/editFiles.js', 'web/js/inbox.js', 'web/js/entries.js'],
{ setTimeout, TextEncoder, TextDecoder, crypto, btoa, atob, document: { addEventListener() {} }, dataSource: { files: mock } });
const plain = (value) => JSON.parse(JSON.stringify(value)); // the sandbox has its own Array and Object

test('a row is added, or replaces the one for the same day, and the rest stays as it was', () => {
    const cash = 'account,date,value,note\n/mock/a,2026-01-01,1.50,"x, y"\n/mock/b,2026-01-01,007,\n';
    const added = page.putCsvRow('cash.csv', cash, { date: '2026-02-01', account: '/mock/a', value: 2 }, ['date', 'account']);
    assert.deepEqual(plain(added), { text: `${cash}/mock/a,2026-02-01,2,\n`, replaced: false });
    const changed = page.putCsvRow('cash.csv', cash, { date: '2026-01-01', account: '/mock/b', value: -3.25 }, ['date', 'account']);
    assert.deepEqual(plain(changed), { text: cash.replace('007', '-3.25'), replaced: true });
    assert.equal(page.putCsvRow('positions.csv', undefined, { date: '2026-01-01', account: 'a', position: 'X', value: 1 }).text, 'date,account,position,value\n2026-01-01,a,X,1\n');
    for (const name of Object.keys(mock).filter(n => n.endsWith('.csv'))) {
        const [row] = page.Papa.parse(mock[name], { header: true }).data;
        const text = page.putCsvRow(name, mock[name], { ...row, year: row.year }).text;
        assert.ok(text.startsWith(mock[name].trimEnd()), `${name} changed`);
    }
});

test('amounts as people type them', () => {
    for (const [typed, amount] of [['1,234.56', 1234.56], ['$5', 5], [' -.5 ', -0.5], ['0', 0], ['', null], ['1.2.3', null], ['abc', null], ['1e5', null], [undefined, null]]) {
        assert.equal(page.parseAmount(typed), amount, typed);
    }
});

test('typed entries become rows with the signs the files use', () => {
    const read = (kind, typed) => plain(page.readEntry(kind, typed));
    const date = '2026-08-15';
    assert.deepEqual(read('card payment', { date, account: '/mockcard/visa', amount: '1,200.50' }), { date, account: '/mockcard/visa', value: -1200.5 });
    assert.deepEqual(read('cash spending', { date, account: 'venmo, dinner', amount: '40' }), { date, account: 'venmo, dinner', value: -40 });
    assert.deepEqual(read('position', { date, account: '/mockbroker/taxable', position: 'aapl', amount: '0' }), { date, account: '/mockbroker/taxable', position: 'AAPL', value: 0 });
    assert.deepEqual(read('savings', { year: '2026', account: '/mockbroker/taxable', amount: '-500' }), { year: '2026', account: '/mockbroker/taxable', amount: -500 });
    assert.deepEqual(read('income and taxes', { year: '2026', medicare: '10' }), { year: '2026', medicare: 10 });
    for (const [kind, typed, message] of [
        ['card payment', { date: '2026-02-30', account: 'a', amount: '1' }, /not a date/],
        ['card payment', { date, account: '', amount: '1' }, /pick the card/],
        ['card payment', { date, account: 'a', amount: '-1' }, /below zero/],
        ['card payment', { date, account: 'a', amount: '0' }, /zero/],
        ['position', { date, account: 'a', position: '$$', amount: '1' }, /ticker/],
        ['income and taxes', { year: '2026' }, /at least one/],
        ['savings', { year: '26', account: 'a', amount: '1' }, /4 digits/],
    ]) assert.throws(() => page.readEntry(kind, typed), { message });
});

test('the balance list has every open account, with what is owed above zero and no cards', () => {
    const list = plain(page.balanceAccounts('2026-08-15'));
    const loan = list.find(b => b.name === '/mocklender/house-mortgage');
    assert.ok(loan.last.value > 0 && loan.sign === -1 && loan.last.date <= '2026-08-15');
    assert.ok(list.some(b => b.name === '/mockbank/checking') && !list.some(b => b.name.startsWith('/mockcard')));
    assert.deepEqual(plain(page.cardAccounts()), ['/mockcard/amex', '/mockcard/visa']);
});

// --- The inbox ---

const CREDIT = 'date,account,value\n2026-06-18,/mockcard/visa,-900\n2026-07-18,/mockcard/visa,-1000\n';
const CARD = { 'mock bank|4321': '/mockcard/visa' };
const payment = (changes) => ({ payment_date: '2026-08-15', amount: 1100.5, issuer: 'Mock Bank', card_digits: '4321', card_name: '', confirmation_id: 'c1', email_id: 'e1', ...changes });
const sort = (payments, { cards = CARD, handled = {}, credit = CREDIT } = {}) => plain(page.sortPayments(
    payments.map((p, i) => ({ id: `id${i}`, at: '2026-08-16T00:00:00Z', payment: p })), { cards, handled }, credit, ['/mockcard/visa', '/mockcard/amex']));

test('a clear payment on a known card is added', () => {
    const { credit, state, review, changed } = sort([payment()]);
    assert.equal(credit, `${CREDIT}2026-08-15,/mockcard/visa,-1100.5\n`);
    assert.deepEqual([review, changed, state.handled.id0.outcome], [[], true, 'added']);
    assert.equal(sort([payment({ issuer: 'MOCK  bank.' })]).review.length, 0); // the same card, written differently
    assert.equal(sort([payment()], { handled: { id0: { outcome: 'dismissed' } } }).changed, false);
});

test('anything unclear waits, and changes nothing', () => {
    for (const [p, options, reason] of [
        [payment({ card_digits: '9999' }), {}, /which card/],
        [payment(), { cards: { 'mock bank|4321': '/mock/closed' } }, /which card/],
        [payment({ payment_date: '2026-07-20', amount: 1000 }), {}, /already there on 2026-07-18/],
        [payment({ amount: 2000.01 }), {}, /twice/],
        [null, {}, /can't be read/],
    ]) {
        const { credit, review, changed } = sort([p], options);
        assert.match(review[0].reason, reason);
        assert.deepEqual([credit, changed], [CREDIT, false]);
    }
});

test('repeats are left out, whatever became of the first one', () => {
    const twice = sort([payment(), payment()]);
    assert.equal(twice.state.handled.id1.outcome, 'repeat');
    assert.equal(twice.credit.match(/1100.5/g).length, 1);
    assert.equal(sort([payment({ card_digits: '9999' }), payment({ card_digits: '9999' })]).review.length, 1);
    const dismissed = { old: { outcome: 'dismissed', ...payment() } };
    assert.equal(sort([payment()], { handled: dismissed }).state.handled.id0.outcome, 'repeat');
    // Two emails about one payment aren't a sure repeat, so the owner is asked.
    assert.match(sort([payment(), payment({ confirmation_id: '', email_id: 'e2' })]).review[0].reason, /already there/);
    // The same confirmation number a month later is another payment.
    assert.equal(sort([payment(), payment({ payment_date: '2026-09-15' })]).credit.match(/1100.5/g).length, 2);
});

test('entries that are not payments are not trusted', () => {
    const good = { kind: 'card_bill_payment', ...payment() };
    assert.deepEqual(plain(page.readPayment(JSON.stringify(good))), payment());
    for (const bad of ['', 'null', '[]', ...[{ kind: 'x' }, { amount: -1 }, { amount: '5' }, { payment_date: '2026-13-01' }, { issuer: 5 }].map(c => JSON.stringify({ ...good, ...c }))]) {
        assert.equal(page.readPayment(bad), null, bad);
    }
});

test('the zip file opens elsewhere', () => {
    const zip = path.join(os.tmpdir(), `apf-${process.pid}.zip`);
    fs.writeFileSync(zip, page.zipFiles({ 'a.csv': 'x,y\n1,é\n', 'empty.yaml': '' }));
    const read = execFileSync('python3', ['-c', 'import json, sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({n: z.read(n).decode() for n in z.namelist()}))', zip], { encoding: 'utf8' });
    fs.rmSync(zip);
    assert.deepEqual(JSON.parse(read), { 'a.csv': 'x,y\n1,é\n', 'empty.yaml': '' });
});
