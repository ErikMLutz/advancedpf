// Helpers for running the dashboard's browser scripts under Node, on mock data only.
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Load browser scripts (no modules, top-level function/class declarations) into one
 * sandbox and return it. `window` points at the sandbox, as in a browser.
 */
export function loadBrowserScripts(files, globals = {}) {
    const sandbox = { console, Date, Math, JSON, ...globals };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    for (const file of files) {
        const code = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
        vm.runInContext(code, sandbox, { filename: file });
    }
    // Top-level `class` and `const` declarations are not properties of the context object;
    // expose the ones tests need.
    vm.runInContext(
        'globalThis.__exports = { SnapshotData: typeof SnapshotData !== "undefined" ? SnapshotData : undefined,' +
        ' EventData: typeof EventData !== "undefined" ? EventData : undefined,' +
        ' CONFIG: typeof CONFIG !== "undefined" ? CONFIG : undefined };',
        sandbox,
    );
    Object.assign(sandbox, sandbox.__exports);
    return sandbox;
}

/** Turn generator rows into what dataLoader.js hands the dashboard (dates as local Dates). */
export function asLoaded(rows) {
    return rows.map(r => {
        const out = { ...r };
        if (typeof out.date === 'string') {
            const [y, m, d] = out.date.split('-').map(Number);
            out.date = new Date(y, m - 1, d || 1);
        }
        return out;
    });
}

/** Turn the generator's ACCOUNTS map into manifest rows, the way loadManifestYAML() does. */
export function manifestRows(accounts) {
    return Object.entries(accounts).map(([account, f]) => {
        const { opened, openedMonth, ...fields } = f;
        return {
            account,
            ...fields,
            type: fields.type ?? null,
            retirement: fields.retirement ?? false,
            debt_applies_to: fields.debt_applies_to ?? null,
            primary_residence_since: fields.primary_residence_since,
            primary_residence_until: fields.primary_residence_until,
            investment_since: fields.investment_since,
            investment_until: fields.investment_until,
        };
    });
}

/** Minimal CSV reader for files the generator wrote (handles quoted fields). */
export function parseCSV(text) {
    const lines = text.trim().split('\n');
    const split = (line) => {
        const out = [];
        let cur = '', q = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (q) {
                if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
                else if (c === '"') q = false;
                else cur += c;
            } else if (c === '"') q = true;
            else if (c === ',') { out.push(cur); cur = ''; }
            else cur += c;
        }
        out.push(cur);
        return out;
    };
    const headers = split(lines[0]);
    return {
        headers,
        rows: lines.slice(1).map(l => Object.fromEntries(split(l).map((v, i) => [headers[i], v]))),
    };
}
