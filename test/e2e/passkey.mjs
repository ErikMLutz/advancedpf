// Browser test for web/passkey-test.html, with Chromium's built-in stand-in for a passkey app.
// It shows the page works, not that a real app such as 1Password does: that takes a real device.
//
//   node test/e2e/passkey.mjs     screenshots go to $SCREENSHOT_DIR (default ./screenshots)
import assert from 'assert/strict';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';
import { REPO_ROOT } from '../js/helpers.mjs';

const PORT = Number(process.env.PORT || 8766);
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const shots = path.resolve(process.env.SCREENSHOT_DIR || 'screenshots');

/** Open the page with a made-up passkey app that gives secrets, or one that doesn't. */
async function openPage(browser, hasPrf) {
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    const requests = [], problems = [];
    page.on('request', r => requests.push(r));
    page.on('pageerror', e => problems.push(e.message));
    page.on('console', m => m.type() === 'error' && problems.push(m.text()));
    const devtools = await context.newCDPSession(page);
    await devtools.send('WebAuthn.enable');
    await devtools.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf,
    } });
    await page.goto(`http://localhost:${PORT}/passkey-test.html`);
    await page.getByText('write-only entries work', { exact: true }).waitFor();
    return { context, page, requests, problems };
}

const click = async (page, name, list) => {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(id => !document.getElementById(id).disabled, name.split(' ')[0]);
    return page.locator(`#${list} li`).allTextContents();
};

const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-passkey-'));
let server, browser;
try {
    fs.mkdirSync(shots, { recursive: true });
    server = spawn('python3', [path.join(REPO_ROOT, 'scripts', 'serve.py'), String(PORT),
        '--data-dir', empty, '--generated-dir', empty], { stdio: 'ignore' });
    await new Promise(r => setTimeout(r, 1000));
    browser = await chromium.launch();

    {
        const { context, page, requests, problems } = await openPage(browser, true);
        await click(page, 'save test passkey', 'save-results');
        assert.match((await click(page, 'unlock', 'unlock-results')).join(), /locked the made-up data.*unlocked the data/);
        assert.match(await page.locator('#rows').innerText(), /mock brokerage\s+56,789/);
        const code = await page.locator('#code').innerText();
        assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
        await page.screenshot({ path: path.join(shots, 'passkey-test.png'), fullPage: true });

        // After a reload only the encrypted copy is left, and the same passkey opens it.
        await page.reload();
        await page.getByText('write-only entries work', { exact: true }).waitFor();
        assert.match((await click(page, 'unlock', 'unlock-results')).join(), /found data locked earlier.*unlocked the data/);
        assert.equal(await page.locator('#code').innerText(), code);

        const stored = await page.evaluate(() => JSON.stringify(localStorage));
        assert.ok(stored.includes('slots') && !/mock|56789/.test(stored), 'stored data is readable');
        for (const r of requests) {
            assert.ok(r.url().startsWith(`http://localhost:${PORT}/`) && r.method() === 'GET' && !r.url().includes('?'), r.url());
        }
        // The page's own rules must stop it from sending anything elsewhere.
        assert.equal(await page.evaluate(() => fetch('http://127.0.0.1:1/').catch(() => 'refused')), 'refused');
        assert.match(problems.join(), /Content Security Policy/);
        assert.equal(problems.filter(p => !/127\.0\.0\.1:1|favicon|404/.test(p)).join(), '');
        assert.equal(await page.locator('li.fail').count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the phone');
        await context.close();
    }
    {
        const { context, page } = await openPage(browser, false);
        await click(page, 'save test passkey', 'save-results');
        assert.match((await click(page, 'unlock', 'unlock-results')).join(), /gave no secret/);
        assert.equal(await page.locator('#unlocked').isVisible(), false);
        await context.close();
    }
    console.log('passkey test page works');
} finally {
    await browser?.close();
    server?.kill();
    fs.rmSync(empty, { recursive: true, force: true });
}
