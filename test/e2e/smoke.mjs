// Browser smoke test: open the dashboard on mock data and check that it loads and draws charts.
// Needs Playwright with Chromium (CI installs them). Screenshots go to $SCREENSHOT_DIR (default ./screenshots).
//
//   node test/e2e/smoke.mjs
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';
import { generate, writeDataset } from '../../scripts/generate-mock-data.mjs';
import { REPO_ROOT } from '../js/helpers.mjs';

const PORT = Number(process.env.PORT || 8765);
const shots = path.resolve(process.env.SCREENSHOT_DIR || 'screenshots');
fs.mkdirSync(shots, { recursive: true });

const mock = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-e2e-'));
writeDataset(generate({ seed: 42 }), mock);

const server = spawn('python3', [path.join(REPO_ROOT, 'scripts', 'serve.py'), String(PORT),
    '--data-dir', mock, '--generated-dir', path.join(mock, 'web-data')], { stdio: 'inherit' });

let failed = false;
const fail = (msg) => { console.error(`FAIL: ${msg}`); failed = true; };

try {
    await new Promise(r => setTimeout(r, 1000));
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
    const charts = ['netWorthChart', 'netWorth12MonthsChart', 'assetAllocationChart', 'incomeChart',
                    'creditSpendingChart', 'savingsChart', 'taxesChart'];
    await page.waitForFunction(
        (ids) => window.Chart && ids.every(id => window.Chart.getChart(id)),
        charts, { timeout: 30000 },
    ).catch(() => fail('charts did not all render within 30s'));

    const loadError = await page.evaluate(() => document.body.innerText.includes('Failed to load'));
    if (loadError) fail('page shows a data load error');
    for (const e of errors) {
        // CDN hiccups are not our bug; anything else is.
        if (!/net::ERR|Failed to load resource/.test(e)) fail(e);
    }

    await page.screenshot({ path: path.join(shots, 'dashboard-full.png'), fullPage: true });
    await page.screenshot({ path: path.join(shots, 'dashboard-top.png') });
    await browser.close();
} catch (e) {
    fail(e.stack || String(e));
} finally {
    server.kill();
    fs.rmSync(mock, { recursive: true, force: true });
}

if (failed) process.exit(1);
console.log(`smoke test passed; screenshots in ${shots}`);
