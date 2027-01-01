// The encryption in web/js/vault.js, on made-up data.
import assert from 'assert/strict';
import { execFileSync } from 'child_process';
import test from 'node:test';
import { loadBrowserScripts } from './helpers.mjs';

const v = loadBrowserScripts(['web/js/vault.js'], {
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa,
});
const secret = (n) => new Uint8Array(32).fill(n);
const passkey = { id: 'phone', secret: secret(1) };
const TEXT = 'date,account,value\n2026-01-01,/mock/checking,1234.56\n';

test('the passkey and the recovery key each open the data; nothing else does', async () => {
    const { vault, recoveryKey } = await v.createVault(passkey);
    const key = await v.unlockVault(vault, 'phone', passkey.secret);
    const sealed = await v.sealDocument(key, vault, 'cash.csv', 1, TEXT);

    const recovered = await v.unlockVault(vault, 'recovery', await v.parseRecoveryKey(recoveryKey));
    assert.equal(await v.openDocument(key, vault, 'cash.csv', 1, sealed), TEXT);
    assert.equal(await v.openDocument(recovered, vault, 'cash.csv', 1, sealed), TEXT);

    await assert.rejects(v.unlockVault(vault, 'phone', secret(2)), /wrong key/);
    await assert.rejects(v.unlockVault(vault, 'recovery', passkey.secret), /wrong key/);
    await assert.rejects(v.unlockVault(vault, 'other', passkey.secret), /does not belong/);
});

test('what gets stored holds no key, secret or plain text', async () => {
    const { vault, recoveryKey } = await v.createVault(passkey);
    const key = await v.unlockVault(vault, 'phone', passkey.secret);
    const stored = JSON.stringify([vault, await v.sealDocument(key, vault, 'cash.csv', 1, TEXT)]);
    for (const hidden of ['checking', '1234', recoveryKey, recoveryKey.replace(/-/g, ''), v.toBase64(passkey.secret),
        v.toBase64(await v.parseRecoveryKey(recoveryKey))]) {
        assert.ok(!stored.includes(hidden));
    }
    await assert.rejects(crypto.subtle.exportKey('raw', key), 'the page cannot read the data key back out');
});

test('a document only opens as itself: same vault, name and version, unchanged', async () => {
    const { vault } = await v.createVault(passkey);
    const key = await v.unlockVault(vault, 'phone', passkey.secret);
    const sealed = await v.sealDocument(key, vault, 'cash.csv', 2, TEXT);
    await assert.rejects(v.openDocument(key, vault, 'debt.csv', 2, sealed), /wrong key/);
    await assert.rejects(v.openDocument(key, vault, 'cash.csv', 1, sealed), /wrong key/);
    await assert.rejects(v.openDocument(key, { ...vault, id: 'other' }, 'cash.csv', 2, sealed), /wrong key/);
    const changed = v.fromBase64(sealed.data);
    changed[5] ^= 1;
    await assert.rejects(v.openDocument(key, vault, 'cash.csv', 2, { ...sealed, data: v.toBase64(changed) }), /wrong key/);
});

test('a second passkey can be added with the recovery key, and the first still works', async () => {
    const { vault, recoveryKey } = await v.createVault(passkey);
    const sealed = await v.sealDocument(await v.unlockVault(vault, 'phone', passkey.secret), vault, 'x', 1, TEXT);
    const both = await v.addPasskey(vault, 'recovery', await v.parseRecoveryKey(recoveryKey), { id: 'mac', secret: secret(3) });
    for (const [id, s] of [['phone', secret(1)], ['mac', secret(3)]]) {
        assert.equal(await v.openDocument(await v.unlockVault(both, id, s), both, 'x', 1, sealed), TEXT);
    }
    await assert.rejects(v.addPasskey(vault, 'phone', secret(9), { id: 'mac', secret: secret(3) }), /wrong key/);
});

test('recovery keys survive retyping and catch mistakes', async () => {
    for (const s of [secret(0), secret(255), crypto.getRandomValues(new Uint8Array(32))]) {
        const text = await v.formatRecoveryKey(s);
        assert.match(text, /^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
        assert.deepEqual([...await v.parseRecoveryKey(text)], [...s]);
        assert.deepEqual([...await v.parseRecoveryKey(` ${text.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')}`)], [...s]);
        const typo = text[7] === 'A' ? 'B' : 'A';
        await assert.rejects(v.parseRecoveryKey(text.slice(0, 7) + typo + text.slice(8)), /not a complete recovery key/);
    }
    await assert.rejects(v.parseRecoveryKey(''), /not a complete recovery key/);
});

test('an inbox entry needs only the public key to write, and the vault to read', async () => {
    const { vault } = await v.createVault(passkey);
    const other = (await v.createVault(passkey)).vault;
    const key = await v.unlockVault(vault, 'phone', passkey.secret);
    const entry = await v.sealInboxEntry(vault.inbox.publicKey, '{"amount": 42}');
    assert.equal(await v.openInboxEntry(key, vault, entry), '{"amount": 42}');
    await assert.rejects(v.openInboxEntry(await v.unlockVault(other, 'phone', passkey.secret), other, entry), /not made for this vault/);
});

// The MCP will be Python, so its library and vault.js have to agree. Two independent
// implementations of the same standard also check each other.
test('an inbox entry written by Python opens here', { skip: !pythonHasHpke() }, async () => {
    const { vault } = await v.createVault(passkey);
    const key = await v.unlockVault(vault, 'phone', passkey.secret);
    const entry = python(`
pk = X25519PublicKey.from_public_bytes(base64.b64decode(sys.argv[1]))
print(base64.b64encode(suite.encrypt(b'{"amount": 42}', pk, b'advancedpf 1 inbox')).decode())`, vault.inbox.publicKey);
    assert.equal(await v.openInboxEntry(key, vault, entry.trim()), '{"amount": 42}');
});

function python(code, ...args) {
    return execFileSync('python3', ['-c', `
import base64, sys
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
suite = Suite(KEM.X25519, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
${code}`, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function pythonHasHpke() {
    if (process.env.CI) return true; // never skipped there
    try { python(''); return true; } catch { return false; }
}
