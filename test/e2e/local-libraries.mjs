// Serve the page's CDN libraries from the npm registry instead, for machines that can reach npm but not
// the CDNs (Claude's cloud workspace is one). CI leaves this off, so it tests the real CDN links.
//
// Versions come from the <script> tags in web/index.html. The first run installs them into a cache folder.
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { REPO_ROOT } from '../js/helpers.mjs';

const JSDELIVR = /https:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/"]+\/)?[^@/"]+)@([^/"]+)\/([^"]+)/g;
const TAILWIND = 'https://cdn.tailwindcss.com'; // the CDN build is Tailwind 3

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] });

export async function serveLibrariesFromNpm(context) {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'web', 'index.html'), 'utf8');
    const libraries = [...html.matchAll(JSDELIVR)].map(([url, name, version, file]) => ({ url, name, version, file }));
    const packages = [...libraries.map(l => `${l.name}@${l.version}`), 'tailwindcss@3'];

    const key = crypto.createHash('sha256').update(packages.join()).digest('hex').slice(0, 12);
    const cache = path.join(os.tmpdir(), `advancedpf-libraries-${key}`);
    if (!fs.existsSync(path.join(cache, 'installed'))) {
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(path.join(cache, 'package.json'), '{"private": true}');
        run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...packages], cache);
        fs.writeFileSync(path.join(cache, 'installed'), '');
    }

    for (const { url, name, file } of libraries) {
        // jsDelivr makes a .min.js for packages that don't ship one; use the plain file then.
        const file_ = [file, file.replace('.min.js', '.js')]
            .map(f => path.join(cache, 'node_modules', name, f)).find(f => fs.existsSync(f));
        if (!file_) throw new Error(`${name} has no ${file}`);
        await context.route(url, r => r.fulfill({ path: file_, contentType: 'text/javascript' }));
    }

    // The Tailwind CDN script builds styles in the browser. Build the same styles here instead.
    const [input, output] = [path.join(cache, 'in.css'), path.join(cache, 'out.css')];
    fs.writeFileSync(input, '@tailwind base; @tailwind components; @tailwind utilities;');
    run(process.execPath, [path.join(cache, 'node_modules/tailwindcss/lib/cli.js'), '-i', input, '-o', output,
        '--content', `${REPO_ROOT}/web/index.html,${REPO_ROOT}/web/js/*.js`], cache);
    const css = JSON.stringify(fs.readFileSync(output, 'utf8'));
    await context.route(url => url.origin === TAILWIND, r => r.fulfill({
        contentType: 'text/javascript',
        body: `{ const s = document.createElement('style'); s.textContent = ${css}; document.head.append(s); }`,
    }));
}
