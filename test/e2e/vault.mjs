// Browser test for the encrypted data: first setup, import, unlocking, the recovery key, a second
// passkey, and locking. Mock data, on a phone-sized screen, with Chromium's stand-in for a passkey app.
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
    await page.locator('.top-icons button').click();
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
    await page.locator('.top-icons button').click();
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

let server, browser, serverLog = '';
try {
    fs.mkdirSync(shots, { recursive: true });
    fs.mkdirSync(db);
    const dataset = generate({ seed: 42 });
    writeDataset(dataset, data);
    fs.cpSync(data, broken, { recursive: true });
    const account = Object.keys(ACCOUNTS)[0];
    fs.writeFileSync(path.join(broken, 'cash.csv'), `date,account,value\n2026-01-01,${account},oops\n`);
    execFileSync(...python('market-data', '--market-db', path.join(db, 'market.db'), '--from', path.join(data, 'web-data')));
    server = spawn(...python('serve', '--db', path.join(db, 'private.db'), '--port', String(PORT), '--no-sign-in', '--mock'));
    for (const stream of [server.stdout, server.stderr]) stream.on('data', (d) => { serverLog += d; });
    for (let i = 0; i < 50 && !await fetch(`${url}healthz`).catch(() => null); i++) await new Promise(r => setTimeout(r, 200));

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
    for (const [place, text] of Object.entries(places)) {
        for (const part of [...secrets, PL_KEY, ...Object.keys(ACCOUNTS)]) assert.ok(!text.includes(part), `${place}: holds ${part}`);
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
    fs.rmSync(work, { recursive: true, force: true });
}
