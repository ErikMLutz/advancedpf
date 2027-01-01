// Finance Dashboard - Passkey test page
// A throwaway check, on made-up data, of what vault.js and passkey.js need from a device.

const MOCK_ROWS = [['mock checking', 1234], ['mock brokerage', 56789], ['mock mortgage', -98765]];
const STORED_AS = 'passkey-test';
const $ = (id) => document.getElementById(id);
const report = [];

for (const [name, color] of Object.entries(getTheme('pacificMist_dark').classified)) {
    document.documentElement.style.setProperty(`--${name}`, color);
}

function note(list, passed, text) {
    const item = document.createElement('li');
    item.className = passed ? 'pass' : 'fail';
    item.textContent = text;
    $(list).append(item);
    report.push(`${passed ? 'ok  ' : 'FAIL'} ${text}`);
    $('report').textContent = report.join('\n');
}

/** Run one step: disable its button, and show an error as a result instead of losing it. */
async function step(button, list, work) {
    $(list).replaceChildren();
    if (button) $(button).disabled = true;
    try {
        await work();
    } catch (error) {
        note(list, false, `${error.name}: ${error.message}`);
    }
    if (button) $(button).disabled = false;
}

/** The encryption without a passkey: does this browser have all the parts, and do they fit together? */
async function checkBrowser() {
    const ok = (passed, text) => note('browser-results', passed, text);
    report.push(navigator.userAgent, location.hostname);
    ok(isSecureContext, 'the page is secure (https or localhost)');
    ok(!!window.PublicKeyCredential, 'passkeys are available');

    const passkey = { id: 'made-up', secret: randomBytes(32) };
    const { vault, recoveryKey } = await createVault(passkey);
    const key = await unlockVault(vault, 'made-up', passkey.secret);
    const sealed = await sealDocument(key, vault, 'test', 1, 'hello');
    const recovered = await unlockVault(vault, 'recovery', await parseRecoveryKey(recoveryKey));
    ok(await openDocument(recovered, vault, 'test', 1, sealed) === 'hello', 'encryption works, and so does a recovery key');
    const entry = await sealInboxEntry(vault.inbox.publicKey, 'new entry');
    ok(await openInboxEntry(key, vault, entry) === 'new entry', 'write-only entries work');
}

async function save() {
    const { app, secret } = await savePasskey('AdvancedPF passkey test', 'passkey test (mock data)');
    note('save-results', true, `saved in: ${app}`);
    // Not a failure: step 2 is what counts.
    note('save-results', true, secret ? 'gave its secret right away' : 'will give its secret only on unlock, if at all');
}

async function unlock() {
    $('unlocked').hidden = true;
    const passkey = await unlockPasskey();
    if (!passkey.secret) {
        return note('unlock-results', false, 'the passkey worked, but gave no secret, so it can\'t encrypt data here');
    }
    note('unlock-results', true, 'the passkey gave a secret');

    // The first time on this device, lock the made-up data and keep only the encrypted copy.
    let stored = JSON.parse(localStorage.getItem(STORED_AS) || 'null');
    if (!stored?.vault.slots.some(s => s.id === passkey.id)) {
        const { vault } = await createVault(passkey);
        const key = await unlockVault(vault, passkey.id, passkey.secret);
        stored = { vault, rows: await sealDocument(key, vault, 'rows', 1, JSON.stringify(MOCK_ROWS)) };
        localStorage.setItem(STORED_AS, JSON.stringify(stored));
        note('unlock-results', true, 'locked the made-up data with it');
    } else {
        note('unlock-results', true, 'found data locked earlier on this device');
    }

    stored = JSON.parse(localStorage.getItem(STORED_AS));
    const key = await unlockVault(stored.vault, passkey.id, passkey.secret);
    const rows = JSON.parse(await openDocument(key, stored.vault, 'rows', 1, stored.rows));
    note('unlock-results', true, 'unlocked the data');

    $('rows').replaceChildren(...rows.map((cells) => {
        const row = document.createElement('tr');
        row.append(...[cells[0], cells[1].toLocaleString()].map((text) => {
            const cell = document.createElement('td');
            cell.textContent = text;
            return cell;
        }));
        return row;
    }));
    const code = toBase32(await deriveFromSecret(passkey.secret, NONE, 'check code', 5)).replace(/(.{4})/, '$1-');
    $('code').textContent = code;
    report.push(`check code ${code}`);
    $('report').textContent = report.join('\n');
    $('unlocked').hidden = false;
}

$('save').addEventListener('click', () => step('save', 'save-results', save));
$('unlock').addEventListener('click', () => step('unlock', 'unlock-results', unlock));
$('copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText(report.join('\n'));
    $('copy').textContent = 'copied';
    setTimeout(() => { $('copy').textContent = 'copy results'; }, 2000);
});
step(null, 'browser-results', checkBrowser);
