// Browser test: click through the dashboard on mock data, on a desktop and a phone-sized screen.
// Every step saves a screenshot to $SCREENSHOT_DIR (default ./screenshots), named after the screen and step.
// A failed step doesn't stop the run, so one run shows everything that is wrong.
//
//   node test/e2e/dashboard.mjs                                  starts the dev server on mock data
//   BASE_URL=http://127.0.0.1:8000 node test/e2e/dashboard.mjs   checks a server that is already running
//
// SCREENS=phone          run one screen only (desktop, phone)
// BROWSER=webkit         run in Safari's engine (default chromium)
// TODAY=2027-01-01       pretend it is this day (dev server only; default 2026-08-15, so runs are repeatable)
// A server with encrypted data must have been filled by scripts/fill-mock-vault.mjs.
//
// EXTRA_HEADERS='{...}'  headers to send to the server only, such as the ones the sign-in gate adds
import assert from 'assert/strict';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as playwright from 'playwright';
import { MOCK_RECOVERY_KEY } from '../../scripts/fill-mock-vault.mjs';
import { ACCOUNTS, generate, writeDataset } from '../../scripts/generate-mock-data.mjs';
import { REPO_ROOT } from '../js/helpers.mjs';

const SCREENS = {
    desktop: { viewport: { width: 1400, height: 1000 } },
    phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const CHARTS = ['netWorthChart', 'netWorth12MonthsChart', 'assetAllocationChart', 'incomeChart', 'creditSpendingChart',
    'savingsChart', 'taxesChart', 'retirementTaxAllocationChart', 'retirementGrowthChart', 'netWorthGrowthChart',
    'portfolioPerformanceChart'];
const BUDGET_CHARTS = ['budgetIncomeSankeyChart', 'budgetSavingsProgressChart', 'budgetSpendingProgressChart',
    'budgetBaselineChart'];
const ALL_POSITIONS_CHARTS = ['allPositionsChart', 'retirementPositionsChart', 'nonRetirementPositionsChart',
    'positionsUnderlyingPrintChart', 'positionsSectorsPrintChart'];

const PORT = Number(process.env.PORT || 8765);
const ownServer = !process.env.BASE_URL;
const baseUrl = process.env.BASE_URL?.replace(/\/$/, '') || `http://127.0.0.1:${PORT}`;
const today = ownServer ? process.env.TODAY || '2026-08-15' : null;
const extraHeaders = JSON.parse(process.env.EXTRA_HEADERS || '{}');
const shots = path.resolve(process.env.SCREENSHOT_DIR || 'screenshots');
const screens = process.env.SCREENS?.split(',') || Object.keys(SCREENS);

// The container is filled with the same generator's data, for the real day.
const dataset = generate({ seed: 42, ...(today && { today }) });

let failures = 0;

// ---------------------------------------------------------------------------
// Checks that run in the page
// ---------------------------------------------------------------------------

/** Wait until each chart is visible, has finished animating, and has its data painted on the canvas. */
async function expectDrawn(page, ids) {
    const problems = (ids) => ids.flatMap((id) => {
        const chart = window.Chart?.getChart(id);
        if (!chart) return [`${id}: no chart`];
        if (!chart.canvas.offsetWidth || !chart.canvas.offsetHeight) return [`${id}: not visible`];
        const elements = chart.getSortedVisibleDatasetMetas().flatMap(m => m.data);
        if (!elements.length) return [`${id}: no data`];
        const props = ['x', 'y', 'base', 'width', 'height', 'circumference', 'outerRadius', 'progress'];
        const moving = elements.some((el) => {
            const [now, end] = [el.getProps(props), el.getProps(props, true)];
            return props.some(p => Math.abs((now[p] ?? 0) - (end[p] ?? 0)) > 0.5);
        });
        if (moving) return [`${id}: still animating`];
        // Something other than grid lines and axis labels must be inside the plot area.
        const { left, top, width, height } = chart.chartArea;
        const scale = chart.currentDevicePixelRatio;
        const px = chart.ctx.getImageData(left * scale, top * scale, width * scale, height * scale).data;
        const theme = window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).theme.classified;
        const plain = [theme.background, theme.backgroundAlt].map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
        let painted = 0;
        for (let i = 0; i < px.length; i += 4) {
            if (px[i + 3] > 60 && !plain.some(c => c.every((v, k) => Math.abs(v - px[i + k]) < 12))) painted++;
        }
        return painted / (px.length / 4) < 0.002 ? [`${id}: blank`] : [];
    });
    await page.waitForFunction(`(${problems})(${JSON.stringify(ids)}).length === 0`, null, { timeout: 15000 })
        .catch(async () => assert.fail((await page.evaluate(problems, ids)).join('\n') || 'charts took over 15s to draw'));
}

/** Nothing visible may stick out past the side of the screen, unless it is in a box that scrolls sideways. */
async function expectFitsScreen(page) {
    const outside = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const scrolls = (el) => el && el !== document.body && (['auto', 'scroll'].includes(getComputedStyle(el).overflowX) || scrolls(el.parentElement));
        return [...document.querySelectorAll('body *')].filter((el) => {
            const box = el.getBoundingClientRect();
            return box.width && box.height && (box.right > width + 1 || box.left < -1) && !scrolls(el);
        }).map(el => `${el.tagName.toLowerCase()} "${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 30)}"`);
    });
    assert.equal(outside.slice(0, 6).join('\n'), '', `${outside.length} thing(s) stick out past the side of the screen`);
}

/** Settings scrolls inside its own box, which expectFitsScreen skips, so check that box here. */
async function expectSettingsFit(page) {
    const [content, box] = await page.getByRole('heading', { name: 'Settings' }).evaluate((h) => {
        const modal = h.closest('.fixed');
        return [modal.scrollWidth, modal.clientWidth];
    });
    const sticking = await page.evaluate(() => {
        const column = [...document.querySelectorAll('h2')].find(h => h.textContent === 'Settings').parentElement.getBoundingClientRect();
        return [...document.querySelectorAll('.fixed .space-y-2 > div > *')].filter(el => el.offsetWidth && el.getBoundingClientRect().right > column.right + 1).length;
    });
    assert.equal(sticking, 0, 'theme rows stick out of the settings column');
    assert.ok(content <= box + 1, `settings is ${content}px wide in a ${box}px screen`);
}

const state = (page, key) => page.evaluate(
    k => JSON.parse(JSON.stringify(window.Alpine.$data(document.querySelector('[x-data="dashboard"]'))[k] ?? null)), key);
const labelsOf = (page, id) => page.evaluate(i => window.Chart.getChart(i).data.labels, id);
const treemapOf = (page, id) => page.evaluate(
    i => window.Chart.getChart(i).data.datasets[0].tree.map(t => t.label), id);

/**
 * Watch everything the page sends, logs or keeps, and report any of it that holds the owner's data.
 * The mock account names and amounts stand in for the real ones.
 */
async function watchForLeaks(context) {
    const names = Object.keys(ACCOUNTS);
    const amounts = Object.values(dataset.csv).flat().flatMap(row => Object.values(row))
        .filter(v => typeof v === 'number' && Math.abs(v) >= 10000).map(v => String(Math.abs(v)));
    assert.ok(names.length > 5 && amounts.length > 100, 'found no mock data to look for');
    const privateParts = (text) => [...names, ...new Set(amounts)].filter(part => text.includes(part)).slice(0, 3);

    const found = [];
    const check = (where, text) => {
        const parts = privateParts(text);
        if (parts.length) found.push(`${where} holds private data: ${parts.join(', ')}`);
    };
    // A request can only go to this server, with nothing in the address but the cache-busting time. The only things
    // sent are encrypted files and ticker symbols (test/e2e/vault.mjs looks at those more closely).
    context.on('request', (r) => {
        const url = new URL(r.url());
        if (['data:', 'blob:'].includes(url.protocol)) return;
        if (url.origin !== new URL(baseUrl).origin) found.push(`a request to another site: ${url.origin}`);
        const sent = r.postData() ?? '';
        if (r.method() === 'POST' && url.pathname === '/tickers') {
            if (!/^\{"tickers":\[("[A-Z0-9.^=-]{1,15}",?)*\]\}$/.test(sent)) found.push('something other than tickers was sent as tickers');
        } else if (r.method() === 'POST' && url.pathname === '/documents') {
            check('a file sent', sent.replace(/"(nonce|data)":"[A-Za-z0-9+/=]+"/g, ''));
        } else if (r.method() !== 'GET' || sent) found.push(`the page sent something: ${r.method()} ${url.pathname}`);
        if (!/^(\?t=\d+)?$/.test(url.search)) found.push(`unexpected text in an address: ${url.pathname}${url.search}`);
        check('an address', decodeURIComponent(r.url()));
    });
    context.on('page', p => p.on('websocket', () => found.push('the page opened a websocket')));
    context.on('console', m => check('the console', m.text()));
    return {
        found,
        async checkStorage(page) {
            check('browser storage', await page.evaluate(async () => JSON.stringify(
                [{ ...localStorage }, { ...sessionStorage }, document.cookie, await indexedDB.databases(), await caches.keys()])));
        },
    };
}

// ---------------------------------------------------------------------------
// The click-through
// ---------------------------------------------------------------------------

async function clickThrough(browser, screen) {
    const context = await browser.newContext({ ...SCREENS[screen], timezoneId: 'UTC' });
    const leaks = await watchForLeaks(context);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    if (today) await page.clock.install({ time: new Date(`${today}T12:00:00Z`) });
    await page.route(`${baseUrl}/**`, r => r.continue({ headers: { ...r.request().headers(), ...extraHeaders } }));

    let errors = [];
    page.on('pageerror', e => errors.push(`page error: ${e.message}`));
    // "Failed to load resource" has no address in it; the two listeners below say which file it was.
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
    // /vault is how the page finds out whether the data is encrypted; the local server has none.
    page.on('response', r => { if (r.status() >= 400 && !/\/(favicon\.ico|vault)$/.test(r.url())) errors.push(`${r.status()} for ${r.url()}`); });
    page.on('requestfailed', r => errors.push(`could not load ${r.url()}`));

    let count = 0;
    const step = async (name, run, { shot = 'screen', expected = null } = {}) => {
        errors = [];
        const problems = [];
        try { await run(); } catch (e) { problems.push(e.message); }
        problems.push(...errors.filter(e => !expected?.test(e)));
        const file = `${screen}-${String(++count).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/g, '-')}.png`;
        const target = shot === 'screen' || shot === 'page' ? page : page.locator(shot);
        await target.screenshot({ path: path.join(shots, file), ...(shot === 'page' && { fullPage: true }) })
            .catch(e => problems.push(`no screenshot: ${e.message}`));
        console.log(`${problems.length ? 'FAIL' : 'ok  '} ${screen}: ${name}`);
        for (const p of problems) console.log(`       ${p.replace(/\n/g, '\n       ')}`);
        failures += problems.length ? 1 : 0;
    };

    const yearButton = year => page.locator('nav[aria-label="select year"]').getByRole('button', { name: year, exact: true });
    const goToYear = async (year) => {
        // Only two years either side are listed, so far-off years take several clicks.
        while (await state(page, 'selectedYear') !== year) {
            const listed = (await state(page, 'yearPages')).filter(p => p.year).map(p => p.year);
            const next = listed.includes(year) ? year : year < listed[0] ? listed[0] : listed.at(-1);
            await yearButton(next).click();
            await page.waitForFunction(() => !window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).loading);
            assert.equal(await yearButton(next).getAttribute('aria-current'), 'true');
        }
    };
    const headline = () => page.getByRole('heading', { name: /^Net Worth/ }).innerText();

    let thisYear, years, firstHeadline, encrypted;

    await step('load', async () => {
        const data = page.waitForResponse(r => /\/(realdata\/cash\.csv|documents)(\?|$)/.test(r.url()));
        data.catch(() => {}); // reported below, unless something else fails first
        await page.goto(`${baseUrl}/`);
        await page.waitForFunction(() => dataSource.mode);
        encrypted = await page.evaluate(() => dataSource.mode === 'vault');
        if (encrypted) {
            await page.getByRole('button', { name: 'use the recovery key' }).click();
            await page.getByRole('textbox', { name: 'recovery key' }).fill(MOCK_RECOVERY_KEY);
            await page.getByRole('button', { name: 'open', exact: true }).click();
            await page.getByRole('button', { name: 'not now' }).click();
        }
        assert.equal((await data).headers()['x-advancedpf-data'], 'mock', 'the server did not say it is serving mock data');
        await expectDrawn(page, [...CHARTS, ...BUDGET_CHARTS, 'positionsSingleChart']);
        await page.getByText('Loading Financial Data').waitFor({ state: 'hidden' });
        assert.equal(await state(page, 'dataLoadError'), null);
        [thisYear, years, firstHeadline] = [await state(page, 'selectedYear'), await state(page, 'availableYears'), await headline()];
        assert.match(firstHeadline, /\$[\d,.]+k/);
        await expectFitsScreen(page);
        const { colors, credit } = await page.evaluate(() => ({
            colors: window.Chart.getChart('savingsChart').data.datasets
                .filter(d => !/\((planned|over)\)/.test(d.label)).map(d => d.backgroundColor),
            credit: window.Chart.getChart('creditSpendingChart').scales.y.ticks.map(t => t.label),
        }));
        assert.equal(new Set(colors).size, colors.length, `savings categories share a color: ${colors}`);
        assert.equal(new Set(credit).size, credit.length, `the credit card axis repeats labels: ${credit}`);
    }, { shot: 'page' });
    if (!years) return context.close(); // nothing else can work

    await step('hover a chart', async () => {
        const chart = page.locator('#netWorthChart');
        await chart.scrollIntoViewIfNeeded();
        const box = await chart.boundingBox();
        const middle = [box.x + box.width * 0.6, box.y + box.height * 0.5];
        await (SCREENS[screen].hasTouch ? page.touchscreen.tap(...middle) : page.mouse.move(...middle));
        await page.waitForFunction(() => window.Chart.getChart('netWorthChart').tooltip.opacity > 0.9);
    });

    await step('project net worth', async () => {
        const before = (await labelsOf(page, 'netWorthChart')).length;
        const toggle = page.getByRole('button', { name: 'project', exact: true });
        await toggle.click();
        await expectDrawn(page, ['netWorthChart']);
        assert.ok((await labelsOf(page, 'netWorthChart')).length > before, 'the projection added no months');
    });
    await page.getByRole('button', { name: 'project', exact: true }).click().catch(() => {});

    const budgets = Object.keys(await state(page, 'budgetData') || {});
    const pastBudget = budgets.filter(y => y < thisYear).at(-1);
    const noBudget = years.filter(y => !budgets.includes(y)).at(-1);

    if (pastBudget) await step('a past year with a budget', async () => {
        await goToYear(pastBudget);
        await expectDrawn(page, [...CHARTS, ...BUDGET_CHARTS, 'positionsSingleChart']);
        assert.notEqual(await headline(), firstHeadline, 'net worth did not change with the year');
        assert.ok((await labelsOf(page, 'netWorth12MonthsChart')).every(m => m.startsWith(pastBudget)), 'the last twelve months are from another year');
        await expectFitsScreen(page);
    }, { shot: 'page' });

    await step('a past year without a budget', async () => {
        await goToYear(noBudget);
        await expectDrawn(page, [...CHARTS, 'positionsSingleChart']);
        assert.equal(await page.locator('#budget-section').isVisible(), false, 'the budget section should be hidden');
        await expectFitsScreen(page);
    }, { shot: 'page' });

    await step('the first year', async () => {
        await goToYear(years[0]);
        await expectDrawn(page, ['netWorthChart', 'netWorth12MonthsChart', 'assetAllocationChart']);
        assert.deepEqual(await labelsOf(page, 'netWorthGrowthChart'), [], 'growth has no earlier year to compare with, so it should be empty');
        await page.locator('#netWorthGrowthChart-nodata').waitFor();
        await page.locator('#positionsSingleChart-nodata').waitFor(); // mock positions start in 2020
        await expectFitsScreen(page);
    }, { shot: 'page' });

    if (years.at(-1) > thisYear) await step('next year', async () => {
        await goToYear(years.at(-1));
        await expectDrawn(page, ['netWorthChart', 'budgetIncomeSankeyChart']);
        await expectFitsScreen(page);
    }, { shot: 'page' });

    await step('back to this year', async () => {
        await goToYear(thisYear);
        await expectDrawn(page, [...CHARTS, ...BUDGET_CHARTS, 'positionsSingleChart']);
        assert.equal(await headline(), firstHeadline, 'net worth is not what it was at the start');
    });

    const positionsButton = view => page.locator('.positions-toggle').getByRole('button', { name: view, exact: true });
    const seen = [(await treemapOf(page, 'positionsSingleChart').catch(() => [])).join()]; // the view it opens on
    for (const view of ['retirement', 'non-retirement', 'underlying', 'sectors', 'overall']) {
        await step(`positions ${view}`, async () => {
            await positionsButton(view).click();
            // The old treemap stays up for a moment after the click, so wait for different boxes.
            const others = view === 'overall' ? seen.slice(1) : seen;
            await page.waitForFunction(old => {
                const chart = window.Chart.getChart('positionsSingleChart');
                return chart && !old.includes(chart.data.datasets[0].tree.map(t => t.label).join());
            }, others).catch(() => assert.fail('shows the same boxes as another view'));
            await expectDrawn(page, ['positionsSingleChart']);
            seen.push((await treemapOf(page, 'positionsSingleChart')).join());
        }, { shot: '#positions-section' });
    }
    await step('positions all', async () => {
        await positionsButton('all').click();
        await expectDrawn(page, ALL_POSITIONS_CHARTS);
        assert.equal(await page.locator('#positionsSingleChart').isVisible(), false);
        await expectFitsScreen(page);
    }, { shot: '#positions-section' });
    await positionsButton('overall').click().catch(() => {});

    const openSettings = async (tab) => {
        if (!await page.getByRole('heading', { name: 'Settings' }).isVisible()) await page.locator('.top-icons button[aria-label="settings"]').click();
        await page.getByRole('button', { name: tab, exact: true }).click();
    };
    const closeSettings = async () => {
        await page.keyboard.press('Escape');
        await page.getByRole('heading', { name: 'Settings' }).waitFor({ state: 'hidden' });
    };

    await step('settings general', async () => {
        await openSettings('General');
        await page.getByText('Print Mode').locator('xpath=../..').getByRole('button').click();
        assert.equal(await state(page, 'printMode'), true);
        await page.waitForTimeout(400);
        await expectFitsScreen(page);
        await expectSettingsFit(page);
    });
    await step('print mode', async () => {
        await closeSettings();
        await expectDrawn(page, [...CHARTS, ...ALL_POSITIONS_CHARTS]);
    }, { shot: 'page' });
    await openSettings('General')
        .then(() => page.getByText('Print Mode').locator('xpath=../..').getByRole('button').click()).catch(() => {});

    await step('settings charts', async () => {
        await openSettings('Charts');
        const since = page.getByRole('spinbutton').last(); // savings
        const before = await labelsOf(page, 'savingsChart');
        await since.fill(String(Number(thisYear) - 1));
        await since.press('Tab');
        const after = await labelsOf(page, 'savingsChart');
        assert.ok(after.length < before.length && after[0] === String(Number(thisYear) - 1), `savings chart shows ${after}`);
        await expectFitsScreen(page);
        await expectSettingsFit(page);
    });

    await step('settings theme', async () => {
        await openSettings('Theme');
        await expectFitsScreen(page);
        await expectSettingsFit(page);
    });
    await step('settings projectionlab', async () => {
        await openSettings('ProjectionLab');
        await expectFitsScreen(page);
        await expectSettingsFit(page);
    });

    if (encrypted) await step('settings data', async () => {
        await openSettings('Data');
        await expectFitsScreen(page);
        await expectSettingsFit(page);
    });

    const themes = await state(page, 'allThemes');
    const background = () => state(page, 'backgroundColor');
    const used = new Set([await background()]);
    // Accounts with a linked debt say "(net $...)"; the rest don't.
    const netNotes = () => page.locator('.accounts-table span:visible', { hasText: /^\(net / }).count();
    const netNotesBefore = await netNotes();
    for (const key of Object.keys(themes).filter(k => k !== 'pacificMist_dark')) {
        await step(`theme ${themes[key].name.toLowerCase()}`, async () => {
            await openSettings('Theme');
            const current = await page.evaluate(() => window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).theme.name);
            await page.getByRole('button', { name: current }).first().click();
            await page.getByRole('button', { name: themes[key].name }).last().click();
            await closeSettings();
            assert.ok(!used.has(await background()), 'the background did not change');
            used.add(await background());
            await expectDrawn(page, [...CHARTS, ...BUDGET_CHARTS, 'positionsSingleChart']);
            assert.equal(await netNotes(), netNotesBefore, 'the "(net ...)" notes in the accounts table changed with the theme');
        }, { shot: 'page' });
    }

    await step('private data stays in the page', async () => {
        await leaks.checkStorage(page);
        assert.equal([...new Set(leaks.found)].join('\n'), '');
        // The page's own rules, for the day a mistake or a bad library does try.
        const refused = await page.evaluate(async () => {
            const outside = 'https://example.com/';
            const script = Object.assign(document.createElement('script'), { src: outside });
            const load = new Promise((done) => { script.onload = () => done(false); script.onerror = () => done(true); });
            document.head.append(script);
            const blocked = [];
            document.addEventListener('securitypolicyviolation', e => blocked.push(e.effectiveDirective));
            await fetch(outside).catch(() => {});
            navigator.sendBeacon(outside, 'x');
            new Image().src = outside;
            await load;
            await new Promise(r => setTimeout(r, 200));
            return blocked;
        });
        for (const rule of ['script-src-elem', 'connect-src', 'img-src']) assert.ok(refused.includes(rule), `${rule} let a request to another site out`);
    }, { expected: /Content Security Policy|example\.com/ });

    await context.close();
}

// ---------------------------------------------------------------------------

const mock = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-e2e-'));
let server, browser;
try {
    fs.mkdirSync(shots, { recursive: true });
    if (ownServer) {
        writeDataset(dataset, mock);
        server = spawn('python3', [path.join(REPO_ROOT, 'scripts', 'serve.py'), String(PORT),
            '--data-dir', mock, '--generated-dir', path.join(mock, 'web-data')], { stdio: ['ignore', 'ignore', 'ignore'] });
        await new Promise(r => setTimeout(r, 1000));
    }
    browser = await playwright[process.env.BROWSER || 'chromium'].launch();
    for (const screen of screens) await clickThrough(browser, screen);
} catch (e) {
    console.error(e);
    failures++;
} finally {
    await browser?.close();
    server?.kill();
    fs.rmSync(mock, { recursive: true, force: true });
}

console.log(`${failures ? `${failures} step(s) failed` : 'all steps passed'}; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
