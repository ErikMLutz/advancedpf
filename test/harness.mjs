// Use the dashboard by hand on mock data, in situations that are hard to get into otherwise.
// It starts the hosted app on encrypted mock data, opens it, and saves screenshots and a report.
//
//   node test/harness.mjs no-prices                          look at one scenario, on both screens
//   node test/harness.mjs normal --screen phone --browser webkit --year 2024
//   node test/harness.mjs normal --do steps.mjs              run your own steps: export default async ({ page, shot, note }) => {}
//   node test/harness.mjs no-prices --keep                   leave it running, to open in any browser
//   node test/harness.mjs --check                            every scenario, failing if one isn't as expected (CI does this)
//
// Output goes to screenshots/harness/, or --out. The data is fictional, so the report may show amounts.
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseArgs } from 'util';
import * as playwright from 'playwright';
import { MOCK_RECOVERY_KEY } from '../scripts/fill-mock-vault.mjs';
import { generate, writeDataset } from '../scripts/generate-mock-data.mjs';
import { REPO_ROOT } from './js/helpers.mjs';

const SCREENS = {
    desktop: { viewport: { width: 1400, height: 1000 } },
    phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const BUDGET = 'budgetIncomeSankeyChart';
const removeMarket = (...names) => ({ marketDir }) => names.forEach(n => fs.rmSync(path.join(marketDir, n), { recursive: true }));

/** `prepare` changes the mock files before they are encrypted; `empty` names the charts that have nothing to draw, and what they must say. */
const SCENARIOS = {
    normal: { about: 'everything is there' },
    'no-prices': {
        about: 'just after the first import: no prices or fund details have been downloaded yet',
        prepare: ({ marketDir }) => { fs.rmSync(marketDir, { recursive: true }); fs.mkdirSync(marketDir); },
        empty: { [BUDGET]: /waiting for the share prices/ },
    },
    'no-holdings': {
        about: 'the download of fund holdings and sectors fails, the rest works',
        prepare: removeMarket('position_holdings.json', 'position_sectors.json'),
    },
    'partly-updated': {
        about: 'only one account has an entry in the newest month, and another was last updated long ago',
        prepare: ({ dir }) => {
            for (const name of ['cash.csv', 'property.csv', 'debt.csv', 'securities.csv']) {
                const file = path.join(dir, name);
                const [head, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\n');
                // Mortgage payoff rows are after today; only past rows count as the newest month.
                const today = new Date().toLocaleDateString('en-CA');
                const newest = rows.map(r => r.slice(0, 7)).filter(m => m <= today.slice(0, 7)).sort().at(-1);
                let kept = name !== 'cash.csv';
                const left = rows.filter(r => (r.slice(0, 7) !== newest || (!kept && (kept = true)))
                    && !(r.includes('/hsa,') && r >= `${today.slice(0, 4) - 1}-06`));
                fs.writeFileSync(file, [head, ...left].join('\n') + '\n');
            }
        },
    },
    'first-visit': { about: 'nothing has been set up', vault: false },
};

const { values: args, positionals: [picked] } = parseArgs({ allowPositionals: true, options: {
    screen: { type: 'string' }, browser: { type: 'string', default: 'chromium' }, year: { type: 'string' }, theme: { type: 'string' },
    do: { type: 'string' }, out: { type: 'string', default: path.join('screenshots', 'harness') }, port: { type: 'string', default: '8790' },
    keep: { type: 'boolean' }, check: { type: 'boolean' }, help: { type: 'boolean' },
} });
if (args.help || (!picked && !args.check)) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).slice(0, 11).map(l => l.slice(3)).join('\n'));
    console.log('\nscenarios:');
    for (const [name, { about }] of Object.entries(SCENARIOS)) console.log(`  ${name.padEnd(16)}${about}`);
    process.exit(0);
}
if (picked && !SCENARIOS[picked]) throw new Error(`no scenario "${picked}"; try --help`);
const out = path.resolve(args.out);
const url = `http://localhost:${args.port}`;

/** Start the hosted app on a scenario's data. Returns a function that stops it and removes the data. */
async function start(scenario) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'apf-harness-'));
    const dir = path.join(work, 'mock'), marketDir = path.join(dir, 'web-data'), db = path.join(work, 'db');
    writeDataset(generate({ seed: 42 }), dir);
    scenario.prepare?.({ dir, marketDir });
    fs.mkdirSync(db);
    const options = { env: { ...process.env, PYTHONPATH: path.join(REPO_ROOT, 'server') } };
    const market = path.join(db, 'market.db');
    if (fs.readdirSync(marketDir).length) execFileSync('python3', ['-m', 'advancedpf_server', 'market-data', '--market-db', market, '--from', marketDir], options);
    const server = spawn('python3', ['-m', 'advancedpf_server', 'serve', '--db', path.join(db, 'private.db'), '--inbox-db', path.join(db, 'inbox.db'),
        '--port', args.port, '--no-sign-in', '--mock'], { ...options, stdio: 'ignore' });
    const stop = () => { server.kill(); fs.rmSync(work, { recursive: true, force: true }); };
    try {
        for (let i = 0; !await fetch(`${url}/healthz`).catch(() => null); i++) {
            if (i > 50 || server.exitCode !== null) throw new Error('the server did not start; is the port in use?');
            await new Promise(r => setTimeout(r, 200));
        }
        if (scenario.vault !== false) execFileSync('node', [path.join(REPO_ROOT, 'scripts', 'fill-mock-vault.mjs'), url, dir]);
    } catch (e) { stop(); throw e; }
    return stop;
}

/** What a person would see: headings, messages, and for each chart whether it drew anything or says why not. */
const describe = page => page.evaluate(() => {
    const seen = el => !!el && el.offsetWidth > 0 && el.offsetHeight > 0;
    // The same money, as four parts of the page work it out.
    const totals = () => {
        const app = window.Alpine.$data(document.querySelector('[x-data="dashboard"]'));
        if (!app.netWorthData) return {};
        return { netWorth: Object.fromEntries(Object.entries({
            'all time': app.netWorthData.values.at(-1),
            'last twelve months': app.netWorth12MonthsData.at(-1).value,
            'asset allocation': app.assetAllocationData.reduce((sum, a) => sum + a.value, 0),
            accounts: app.accountsData.nonRetirementTotal + app.accountsData.retirementTotal,
        }).map(([name, value]) => [name, Math.round(value)])) };
    };
    return {
        headings: [...document.querySelectorAll('h1, h2, h3')].filter(seen).map(h => h.innerText.trim()).filter(Boolean),
        messages: [...document.querySelectorAll('[role=alert], [role=status]')].filter(seen).map(m => m.innerText.trim()).filter(Boolean),
        charts: Object.fromEntries([...document.querySelectorAll('canvas[id]')].filter(c => seen(c.parentElement)).map((canvas) => {
            const chart = window.Chart.getChart(canvas.id);
            const note = document.getElementById(`${canvas.id}-nodata`);
            const drawn = !!chart?.getSortedVisibleDatasetMetas().some(m => m.data.length);
            return [canvas.id, seen(note) ? `says "${note.innerText}"` : drawn ? 'drawn' : 'BLANK'];
        })),
        ...totals(),
        wider: document.documentElement.scrollWidth - innerWidth,
    };
});

async function look(browser, name, screen) {
    const scenario = SCENARIOS[name];
    const context = await browser.newContext(SCREENS[screen]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const notes = [], problems = [];
    page.on('pageerror', e => problems.push(`page error: ${e.message}`));
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) notes.push(`${m.type()}: ${m.text()}`); });
    page.on('response', r => { if (r.status() >= 400) notes.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    const shot = (label, fullPage = false) => page.screenshot({ path: path.join(out, `${name}-${screen}-${label}.png`), fullPage });
    let report;
    try {
        await page.goto(url);
        if (scenario.vault === false) {
            await page.getByRole('button', { name: 'create passkey' }).waitFor();
        } else {
            await page.getByRole('button', { name: 'use the recovery key' }).click();
            await page.getByRole('textbox', { name: 'recovery key' }).fill(MOCK_RECOVERY_KEY);
            await page.getByRole('button', { name: 'open', exact: true }).click();
            await page.getByRole('button', { name: 'not now' }).click();
            await page.getByText('Loading Financial Data').waitFor({ state: 'hidden' });
            await page.waitForFunction(() => window.Chart.getChart('netWorthChart'));
            if (args.year) await page.locator('nav[aria-label="select year"]').getByRole('button', { name: args.year, exact: true }).click();
            if (args.theme) await page.evaluate((t) => { window.Alpine.$data(document.querySelector('[x-data="dashboard"]')).setTheme(t); }, args.theme);
            await page.waitForTimeout(1500); // the charts' opening animation
        }
        if (args.do) await (await import(path.resolve(args.do))).default({ page, shot, note: text => notes.push(text) });
        report = await describe(page);
        await shot('page', scenario.vault !== false);
    } catch (e) {
        problems.push(e.message.split('\n')[0]);
        await shot('failed').catch(() => {});
    }
    if (report && scenario.vault === false) delete report.charts; // behind the setup screen
    for (const [id, how] of Object.entries(report?.charts ?? {})) {
        if (how === 'BLANK') problems.push(`${id} is blank and doesn't say why`);
        else if (!args.year && !(scenario.empty?.[id] ?? /^drawn$/).test(how)) problems.push(`${id}: ${how}`);
    }
    const worths = Object.values(report?.netWorth ?? {});
    if (Math.max(...worths) - Math.min(...worths) > 1) problems.push(`net worth differs: ${JSON.stringify(report.netWorth)}`);
    if (report?.wider > 1) problems.push(`the page is ${report.wider}px wider than the screen`);
    await context.close();
    return { scenario: name, screen, browser: args.browser, problems, ...report, notes: [...new Set(notes)] };
}

fs.mkdirSync(out, { recursive: true });
const browser = await playwright[args.browser].launch();
const reports = [];
try {
    for (const name of picked ? [picked] : Object.keys(SCENARIOS)) {
        const stop = await start(SCENARIOS[name]);
        try {
            for (const screen of args.screen ? [args.screen] : Object.keys(SCREENS)) {
                const report = await look(browser, name, screen);
                reports.push(report);
                if (args.check) {
                    console.log(`${report.problems.length ? 'FAIL' : 'ok  '} ${name}, ${screen}`);
                    report.problems.forEach(p => console.log(`       ${p}`));
                } else console.log(JSON.stringify(report, null, 2));
            }
            if (args.keep) {
                console.log(`running at ${url} until you press Ctrl+C. recovery key:\n  ${MOCK_RECOVERY_KEY}`);
                await new Promise(resolve => process.once('SIGINT', resolve).once('SIGTERM', resolve));
            }
        } finally { stop(); }
    }
} finally {
    await browser.close();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(reports, null, 2));
}
console.log(`screenshots and report.json are in ${out}`);
process.exit(args.check && reports.some(r => r.problems.length) ? 1 : 0);
