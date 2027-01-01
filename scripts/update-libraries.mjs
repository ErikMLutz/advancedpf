// Copy the page's libraries from node_modules into web/vendor/, and build its Tailwind styles.
// The page loads nothing from other sites, so these files are committed.
//
//   npm ci --ignore-scripts && node scripts/update-libraries.mjs           (just libraries)
//   node scripts/update-libraries.mjs --check    only say whether web/vendor/ is up to date
//
// Run it after changing a version in package.json, or after using a Tailwind class that the
// page didn't use before.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = path.join(ROOT, 'node_modules');
const VENDOR = path.join(ROOT, 'web', 'vendor');

// file in web/vendor/ -> where it comes from
const LIBRARIES = {
    'alpine-focus.js': '@alpinejs/focus/dist/cdn.min.js',
    'alpine.js': 'alpinejs/dist/cdn.min.js',
    'chart.js': 'chart.js/dist/chart.umd.js',
    'chart-datalabels.js': 'chartjs-plugin-datalabels/dist/chartjs-plugin-datalabels.min.js',
    'chart-treemap.js': 'chartjs-chart-treemap/dist/chartjs-chart-treemap.min.js',
    'chart-sankey.js': 'chartjs-chart-sankey/dist/chartjs-chart-sankey.min.js',
    'papaparse.js': 'papaparse/papaparse.min.js',
    'js-yaml.js': 'js-yaml/dist/js-yaml.min.js',
};

function build() {
    const files = {};
    const notices = ['Libraries in this folder, all under the MIT license.'];
    for (const [name, source] of Object.entries(LIBRARIES)) {
        // The source maps aren't copied, so drop the line that points to them.
        files[name] = fs.readFileSync(path.join(MODULES, source), 'utf8').replace(/\n?\/\/# sourceMappingURL=.*\s*$/, '\n');
        const folder = path.join(MODULES, source.match(/^(@[^/]+\/)?[^/]+/)[0]);
        const info = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
        if (info.license !== 'MIT') throw new Error(`${info.name} is not MIT licensed; check its terms first`);
        const license = fs.readdirSync(folder).find(f => /^licen[sc]e/i.test(f));
        notices.push(`${'-'.repeat(70)}\n${name}: ${info.name} ${info.version}\n\n`
            + (license ? fs.readFileSync(path.join(folder, license), 'utf8').trim() : `MIT License. ${info.homepage || `https://www.npmjs.com/package/${info.name}`}`));
    }
    files['LICENSES.txt'] = notices.join('\n\n') + '\n';
    files['tailwind.css'] = execFileSync(process.execPath, [path.join(MODULES, 'tailwindcss/lib/cli.js'), '--input', '-',
        '--minify', '--content', `${ROOT}/web/*.html,${ROOT}/web/js/*.js`],
    { input: '@tailwind base; @tailwind components; @tailwind utilities;', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return files;
}

const files = build();
if (process.argv.includes('--check')) {
    const read = (name) => fs.existsSync(path.join(VENDOR, name)) ? fs.readFileSync(path.join(VENDOR, name), 'utf8') : null;
    const stale = Object.keys(files).filter(name => read(name) !== files[name]);
    const extra = fs.readdirSync(VENDOR).filter(name => !(name in files));
    if (stale.length || extra.length) {
        console.error(`web/vendor/ is out of date (${[...stale, ...extra].join(', ')}). Run: just libraries`);
        process.exit(1);
    }
    console.log('web/vendor/ is up to date');
} else {
    fs.rmSync(VENDOR, { recursive: true, force: true });
    fs.mkdirSync(VENDOR, { recursive: true });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(VENDOR, name), content);
    console.log(`wrote ${Object.keys(files).length} files to web/vendor/`);
}
