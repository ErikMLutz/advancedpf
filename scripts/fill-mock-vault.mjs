// Put mock data in a server started with --mock, encrypted like the real thing, without a browser.
// It is locked with MOCK_RECOVERY_KEY, which is public: this is for fictional data only.
//
//   node scripts/fill-mock-vault.mjs http://localhost:8000 mock-data
//
// EXTRA_HEADERS='{...}'  headers to send, such as the ones the sign-in gate adds
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

export const MOCK_RECOVERY_KEY = 'CSMP-6X39-DXQ6-2V10-DNQP-6TS0-CHGQ-8R9C-41R7-ARKC-D5HJ-0TV5-F4GG-X9F7';
const FILES = ['cash.csv', 'property.csv', 'debt.csv', 'securities.csv', 'credit.csv', 'cash_spending.csv', 'positions.csv',
    'income.csv', 'savings.csv', 'manifest.yaml', 'budget.yaml'];

async function fill(url, folder) {
    vm.runInThisContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'js', 'vault.js'), 'utf8'));
    const { createVault, parseRecoveryKey, unlockVault, sealDocument, randomBytes } = vm.runInThisContext(
        '({ createVault, parseRecoveryKey, unlockVault, sealDocument, randomBytes })');
    const headers = JSON.parse(process.env.EXTRA_HEADERS || '{}');

    let response;
    for (let tries = 0; !response; tries++) {
        response = await fetch(`${url}/vault`, { headers }).catch((e) => { if (tries > 50) throw e; });
        if (!response) await new Promise(r => setTimeout(r, 200)); // the server is still starting
    }
    if (response.headers.get('X-AdvancedPF-Data') !== 'mock') throw new Error('that server does not say its data is mock; refusing');
    if ((await response.json()).vault) throw new Error('that server already has a vault');
    const post = async (where, body) => {
        const r = await fetch(`${url}/${where}`, { method: 'POST', headers: { ...headers, 'X-AdvancedPF': '1' }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(`/${where}: ${r.status}`);
    };

    const secret = await parseRecoveryKey(MOCK_RECOVERY_KEY);
    const { vault } = await createVault({ id: 'unused', secret: randomBytes(32) }, secret);
    vault.slots = vault.slots.filter(s => s.kind === 'recovery');
    const key = await unlockVault(vault, 'recovery', secret);
    await post('vault', { version: 1, vault });
    await post('documents', { documents: await Promise.all(FILES.map(async name => (
        { name, version: 1, ...await sealDocument(key, vault, name, 1, fs.readFileSync(path.join(folder, name), 'utf8')) }))) });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await fill(process.argv[2].replace(/\/$/, ''), process.argv[3]);
    console.log(`filled with mock data; to open it, choose "use the recovery key":\n  ${MOCK_RECOVERY_KEY}`);
}
