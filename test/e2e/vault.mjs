// Browser test for the encrypted data: first setup, import, unlocking, the recovery key, a second
// passkey, locking, card payments from the write-only MCP, and adding and editing entries. Mock data, on a phone-sized screen, with Chromium's stand-in for a passkey app.
// Afterwards it looks for private data and keys in everything that was sent, stored or logged.
//
//   node test/e2e/vault.mjs     screenshots go to $SCREENSHOT_DIR (default ./screenshots)
import assert from 'assert/strict';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';
import { ACCOUNTS, generate, writeDataset } from '../../scripts/generate-mock-data.mjs';
import { REPO_ROOT } from '../js/helpers.mjs';

const PORT = Number(process.env.PORT || 8767);
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const shots = path.resolve(process.env.SCREENSHOT_DIR || 'screenshots');
const url = `http://localhost:${PORT}/`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-vault-'));
const [data, broken, db] = ['data', 'broken', 'db'].map(d => path.join(work, d));
const env = { ...process.env, PYTHONPATH: path.join(REPO_ROOT, 'server') };
const python = (...args) => ['python3', ['-m', 'advancedpf_server', ...args], { env }];
const sent = [], logged = [], secrets = [];
const PL_KEY = 'mock-projectionlab-key';
const MCP_PORT = PORT + 1;
const TOKEN = 'mock-token-0123456789-0123456789-0123456789';
const ISSUER = 'Mock Issuer Bank';

/** Record a payment the way Claude does. */
async function sendPayment(payment) {
    const response = await fetch(`http://127.0.0.1:${MCP_PORT}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'record_card_bill_payment',
            arguments: { payment_date: new Date().toLocaleDateString('en-CA'), issuer: ISSUER, ...payment } } }),
    });
    assert.equal((await response.json()).result.content[0].text, 'accepted');
}

/** A new browser with its own passkey app. `prf: false` is an app that gives no secrets. */
async function openBrowser(browser, { prf = true } = {}) {
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('request', r => sent.push(`${r.method()} ${decodeURIComponent(r.url())} ${r.postData() ?? ''}`));
    page.on('console', m => logged.push(m.text()));
    page.on('pageerror', e => logged.push(`PAGE ERROR ${e.message}`));
    const devtools = await context.newCDPSession(page);
    await devtools.send('WebAuthn.enable');
    const addApp = async () => (await devtools.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: prf,
    } })).authenticatorId;
    return { context, page, devtools, addApp, app: await addApp(), click: name => page.getByRole('button', { name, exact: true }).click() };
}

const shot = (page, name) => page.screenshot({ path: path.join(shots, `vault-${name}.png`) });
const fits = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the phone');
const unlocked = async (page) => {
    await page.getByRole('heading', { name: /^Net Worth \$[\d,.]+k/ }).or(page.getByRole('heading', { name: /^Net Worth.*\$/ })).first().waitFor();
    await page.getByText('Loading Financial Data').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.Chart.getChart('netWorthChart') && window.Chart.getChart('budgetIncomeSankeyChart'));
};
const alertText = page => page.getByRole('alert').innerText();
const openDataSettings = async (page) => {
    await page.locator('.top-icons button[aria-label="settings"]').click();
    await page.getByRole('button', { name: 'Data', exact: true }).click();
};

async function run(browser) {
    const { context, page, devtools, app, addApp, click } = await openBrowser(browser);
    await page.goto(url);

    // First visit: nothing is saved until the recovery key is.
    await click('create passkey');
    // The element is there, hidden and empty, until the key is made.
    const key = (await page.locator('#recovery-key', { hasText: /\w/ }).innerText()).trim();
    assert.match(key, /^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
    secrets.push(key, key.replaceAll('-', ''));
    await fits(page);
    await shot(page, 'recovery-key');
    assert.ok(await page.getByRole('button', { name: 'continue' }).isDisabled());
    assert.equal((await (await fetch(`${url}vault`)).json()).vault, null);
    await page.getByRole('checkbox').check();
    await click('continue');

    // Import: a folder with a mistake saves nothing and quotes nothing.
    await page.getByText('pick your data folder').waitFor(); // a folder picked before this step is ignored
    await page.locator('#import-folder').setInputFiles(broken);
    await page.getByText('cash.csv: line 2 has a value that is not a number').waitFor();
    assert.doesNotMatch(await alertText(page), /mock|oops/);
    await shot(page, 'import-problem');
    assert.deepEqual(await (await fetch(`${url}documents`)).json(), {});
    await page.locator('#import-folder').setInputFiles(data);
    await unlocked(page);
    await shot(page, 'imported');
    console.log('ok   setup and import');

    // After a reload the passkey is needed.
    await page.reload();
    await page.getByRole('button', { name: 'unlock', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => Object.keys(dataSource.files).length), 0);
    await shot(page, 'locked');
    await click('unlock');
    await unlocked(page);
    console.log('ok   unlock with the passkey');

    // The ProjectionLab key is saved encrypted.
    await page.locator('.top-icons button[aria-label="settings"]').click();
    await page.getByRole('button', { name: 'ProjectionLab', exact: true }).click();
    await page.evaluate((k) => {
        const app = window.Alpine.$data(document.querySelector('[x-data="dashboard"]'));
        app.plApiKey = k;
        app.plSaveApiKey();
    }, PL_KEY);
    await page.waitForFunction(() => dataSource.versions['settings.json'] === 1);

    // Importing again, and adding a second passkey, from settings.
    await page.getByRole('button', { name: 'Data', exact: true }).click();
    await page.locator('#update-folder').setInputFiles(data);
    await page.getByText(/^saved 11 files with \d+ rows/).waitFor();
    await click('add');
    await page.getByText('confirmed. now save the new passkey.').waitFor();
    await devtools.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: app, enabled: false });
    await devtools.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: app });
    await addApp();
    await click('save new');
    await page.getByText('the new passkey works now.').waitFor();
    await fits(page);
    await shot(page, 'settings');
    await click('lock now');
    await click('unlock'); // only the second passkey is left
    await unlocked(page);
    assert.equal(await page.evaluate(() => window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).plApiKey), PL_KEY);
    console.log('ok   settings, import again, second passkey');

    await entriesAndInbox({ page, click });

    // Idle for 16 minutes, as a phone in the background: no timers run, then the page comes back.
    await page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 16 * 60000;
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('button', { name: 'unlock', exact: true }).waitFor();
    console.log('ok   locks when idle');

    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));
    await context.close();

    // Another device without the passkey: the recovery key, then a new passkey.
    const other = await openBrowser(browser);
    await other.page.goto(url);
    await other.click('use the recovery key');
    await other.page.getByRole('textbox').fill(key.replace(/.$/, c => (c === 'A' ? 'B' : 'A')));
    await other.click('open');
    await other.page.getByText('not a complete recovery key').waitFor();
    await other.page.getByRole('textbox').fill(key.toLowerCase().replaceAll('-', ' '));
    await other.click('open');
    await other.click('create passkey');
    await unlocked(other.page);
    await other.page.reload();
    await other.click('unlock');
    await unlocked(other.page);
    // A save based on an old version is refused, and says so.
    await other.page.evaluate(() => { dataSource.versions['cash.csv']--; });
    assert.match(await other.page.evaluate(() => saveDataFiles({ 'cash.csv': 'x' }).catch(e => e.message)), /newer was saved/);
    await other.context.close();
    console.log('ok   recovery key on another device');

    // A passkey app that gives no secrets can't be used, and says so. (It opens nothing here either.)
    const plain = await openBrowser(browser, { prf: false });
    await plain.page.goto(url);
    await plain.page.evaluate(() => savePasskey('AdvancedPF unlock', 'x'));
    await plain.click('unlock');
    await plain.page.getByText('can\'t be used for encryption').waitFor();
    await plain.context.close();
    console.log('ok   an app without secrets');
    return stored;
}

async function entriesAndInbox({ page, click }) {
    const fileText = name => page.evaluate(n => dataSource.files[n], name);
    const dialog = page.locator('.fixed', { has: page.getByRole('heading', { name: 'Entries' }) });
    const status = text => dialog.getByRole('status').getByText(text).waitFor();
    const openEntries = () => page.getByRole('button', { name: /^add entries/ }).click();
    const wide = () => dialog.evaluate(d => d.scrollWidth - d.clientWidth);
    const relock = async () => {
        await page.evaluate(() => lockNow());
        await page.getByRole('button', { name: 'unlock', exact: true }).waitFor();
        await click('unlock');
        await unlocked(page);
    };
    const creditBefore = await fileText('credit.csv');

    // Cards nobody has seen before wait, and the same payment sent twice shows once.
    await sendPayment({ amount: 1357.91, card_digits: '4321', email_id: 'mock-mail-1' });
    await sendPayment({ amount: 1357.91, card_digits: '4321', email_id: 'mock-mail-1' });
    await sendPayment({ amount: 24680.13, card_name: 'Somebody Else Card', email_id: 'mock-mail-2' });
    await relock();
    await page.getByRole('button', { name: 'add entries, 2 to review' }).waitFor();
    assert.equal(await fileText('credit.csv'), creditBefore);
    await openEntries();
    const waiting = dialog.getByRole('region', { name: 'to review' });
    await waiting.getByText('$1,357.91').waitFor();
    await shot(page, 'entries-review');
    assert.ok(await wide() <= 1, 'entries is wider than the phone');
    await waiting.getByRole('button', { name: 'add', exact: true }).first().click();
    await status('pick the card first');
    await waiting.getByRole('combobox').first().selectOption('/mockcard/visa');
    await waiting.getByRole('button', { name: 'add', exact: true }).first().click();
    await status(/^added/);
    await waiting.getByRole('button', { name: 'leave out' }).click();
    await status('left out.');
    await waiting.waitFor({ state: 'hidden' });
    const added = (await fileText('credit.csv')).slice(creditBefore.length);
    assert.match(added, /^\d{4}-\d\d-\d\d,\/mockcard\/visa,-1357.91\n$/);

    // The next one on that card is added by itself, and can be taken out again.
    await sendPayment({ amount: 1246.83, card_digits: '4321', email_id: 'mock-mail-3' });
    await relock();
    assert.match(await fileText('credit.csv'), /,\/mockcard\/visa,-1246.83\n$/);
    await openEntries();
    const byEmail = dialog.getByRole('region', { name: 'added from email' });
    await byEmail.getByText('$1,246.83').waitFor();
    await byEmail.getByRole('button', { name: 'remove' }).first().click();
    await status('removed.');
    assert.equal(await fileText('credit.csv'), creditBefore + added);
    console.log('ok   card payments from the write-only MCP');

    // Balances, several at once, with undo.
    const cashBefore = await fileText('cash.csv');
    await dialog.locator('input[name="/mockbank/savings"]').fill('$765,432.10');
    await dialog.locator('input[name="/mocklender/house-mortgage"]').fill('345678.9');
    await shot(page, 'entries-balances');
    await dialog.getByRole('button', { name: 'save', exact: true }).click();
    await status(/^saved 2 balances/);
    assert.match(await fileText('debt.csv'), /,\/mocklender\/house-mortgage,-345678.9\n/);
    await dialog.getByRole('button', { name: 'undo' }).click();
    await status('taken back.');
    assert.equal(await fileText('cash.csv'), cashBefore);

    // A mistake saves nothing; each kind of entry can be saved.
    await dialog.getByRole('button', { name: 'card payment', exact: true }).click();
    await dialog.getByRole('button', { name: 'save', exact: true }).click();
    await status('pick the card');
    for (const [kind, fields, file, row] of [
        ['card payment', { account: '/mockcard/amex', amount: '1,975.31' }, 'credit.csv', /,\/mockcard\/amex,-1975.31\n$/],
        ['cash spending', { account: 'mock dinner, for two', amount: '86.42' }, 'cash_spending.csv', /,"mock dinner, for two",-86.42\n$/],
        ['savings', { account: '/mockbroker/taxable', amount: '864209' }, 'savings.csv', /\d{4},\/mockbroker\/taxable,864209\n$/],
        ['income and taxes', { year: '2025', medicare: '4321' }, 'income.csv', /^2025,\d+,\d+,\d+,\d+,4321$/m],
        ['position', { account: '/mockbroker/taxable', position: 'mockco', amount: '975310' }, 'positions.csv', /,\/mockbroker\/taxable,MOCKCO,975310\n$/],
    ]) {
        await dialog.getByRole('button', { name: kind, exact: true }).click();
        for (const [name, value] of Object.entries(fields)) {
            const field = dialog.locator(`[name="${name}"]`);
            await (name === 'account' && kind !== 'cash spending' ? field.selectOption(value) : field.fill(value));
        }
        if (kind === 'position') await shot(page, 'entries-position');
        await dialog.getByRole('button', { name: 'save', exact: true }).click();
        await status(/^saved the entry/);
        assert.match(await fileText(file), row, kind);
    }
    assert.ok(await wide() <= 1, 'entries is wider than the phone');

    // The charts show it once the page is closed.
    await dialog.getByRole('button', { name: 'close' }).click();
    await page.waitForFunction(() => window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).positionsData.nonRetirement.some(p => p.label === 'MOCKCO' && p.value >= 975310));
    await unlocked(page);
    console.log('ok   adding entries');

    // Edit a file as text, go back to an earlier version, download everything.
    await openDataSettings(page);
    const editor = page.locator('[x-data="fileEditor"]');
    await editor.getByLabel('file').selectOption('cash.csv');
    const contents = editor.getByLabel('contents');
    await page.waitForFunction(() => document.querySelector('[x-data="fileEditor"] textarea').value.startsWith('date,'));
    await contents.fill(cashBefore.replace(/\n$/, 'x\n'));
    await editor.getByRole('button', { name: 'save' }).click();
    await editor.getByText(/^cash.csv: line \d+ has a value that is not a number/).waitFor();
    await contents.fill(cashBefore.split('\n').slice(0, -2).join('\n') + '\n');
    await editor.getByRole('button', { name: 'save' }).click();
    await editor.getByText('saved.', { exact: true }).waitFor();
    assert.notEqual(await fileText('cash.csv'), cashBefore);
    await editor.getByLabel('version').selectOption({ index: 1 });
    await editor.getByText(/^an earlier version/).waitFor();
    await editor.scrollIntoViewIfNeeded();
    await shot(page, 'settings-files');
    await editor.getByRole('button', { name: 'save' }).click();
    await editor.getByText('saved.', { exact: true }).waitFor();
    assert.equal(await fileText('cash.csv'), cashBefore);
    const [download] = await Promise.all([page.waitForEvent('download'), editor.getByRole('button', { name: 'download all' }).click()]);
    const zip = fs.readFileSync(await download.path());
    assert.ok(zip.includes(cashBefore) && zip.includes('manifest.yaml') && !zip.includes('inbox.json'));
    await page.keyboard.press('Escape');
    await unlocked(page);
    console.log('ok   editing files, earlier versions, download');
}

let server, mcp, browser, serverLog = '';
try {
    fs.mkdirSync(shots, { recursive: true });
    fs.mkdirSync(db);
    const dataset = generate({ seed: 42 });
    writeDataset(dataset, data);
    fs.cpSync(data, broken, { recursive: true });
    const account = Object.keys(ACCOUNTS)[0];
    fs.writeFileSync(path.join(broken, 'cash.csv'), `date,account,value\n2026-01-01,${account},oops\n`);
    execFileSync(...python('market-data', '--market-db', path.join(db, 'market.db'), '--from', path.join(data, 'web-data')));
    server = spawn(...python('serve', '--db', path.join(db, 'private.db'), '--inbox-db', path.join(db, 'inbox.db'), '--port', String(PORT), '--no-sign-in', '--mock'));
    fs.writeFileSync(path.join(work, 'token'), TOKEN);
    mcp = spawn(...python('mcp', '--inbox-db', path.join(db, 'inbox.db'), '--token-file', path.join(work, 'token'), '--port', String(MCP_PORT)));
    for (const stream of [server.stdout, server.stderr, mcp.stdout, mcp.stderr]) stream.on('data', (d) => { serverLog += d; });
    for (const address of [`${url}healthz`, `http://127.0.0.1:${MCP_PORT}/healthz`]) {
        for (let i = 0; i < 50 && !await fetch(address).catch(() => null); i++) await new Promise(r => setTimeout(r, 200));
    }

    browser = await chromium.launch();
    const stored = await run(browser);

    // Long numbers only: short ones turn up in encrypted text by chance.
    const amounts = [...new Set(Object.values(dataset.csv).flat().flatMap(row => Object.values(row))
        .filter(v => typeof v === 'number' && Math.abs(v) >= 100000).map(v => String(Math.abs(v))))];
    const sealedText = /"data":\s*"[^"]*"/g;
    const places = {
        'what was sent': sent.join('\n'), 'the browser console': logged.join('\n'), 'browser storage': stored, 'the server log': serverLog,
        'the databases': fs.readdirSync(db).map(f => fs.readFileSync(path.join(db, f), 'latin1')).join('\n'),
    };
    assert.ok(sent.filter(s => s.startsWith('POST')).length >= 8 && amounts.length > 50 && serverLog.includes('POST /documents'));
    amounts.push('1357.91', '24680.13', '1246.83', '765432.1', '345678.9', '1975.31', '864209', '975310');
    for (const [place, text] of Object.entries(places)) {
        for (const part of [...secrets, PL_KEY, TOKEN, ISSUER, 'mock-mail', 'mock dinner', ...Object.keys(ACCOUNTS)]) assert.ok(!text.includes(part), `${place}: holds ${part}`);
        const readable = text.replace(sealedText, '');
        if (place !== 'the databases') for (const part of amounts) assert.ok(!readable.includes(part), `${place}: holds ${part}`);
    }
    const readable = sent.filter(s => s.startsWith('POST') && !/\/(vault|documents) /.test(s.split('{')[0]));
    for (const s of readable) assert.match(s, /^POST http:\/\/localhost:\d+\/tickers \{"tickers":\["[A-Z0-9.^-]+"(,"[A-Z0-9.^-]+")*\]\}$/);
    assert.deepEqual(logged.filter(l => l.startsWith('PAGE ERROR')), []);
    console.log('ok   nothing private was sent, stored or logged in the open');
    console.log('encrypted storage works');
} catch (e) {
    console.error(e, `\nbrowser console: ${logged.slice(-8).join('\n')}\nserver log: ${serverLog.slice(-800)}`);
    process.exitCode = 1;
} finally {
    await browser?.close();
    server?.kill();
    mcp?.kill();
    fs.rmSync(work, { recursive: true, force: true });
}
