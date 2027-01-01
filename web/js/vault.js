// Finance Dashboard - Vault
// The encryption for data that only the owner's devices can read. Everything here runs in the
// browser; the server only ever stores what these functions return.
//
//   data key      random; encrypts the documents (the CSV and YAML files)
//   key slots     the data key, locked once per passkey and once with the recovery key
//   inbox key     a key pair: anyone with the public half can add an entry (the write-only MCP),
//                 and only the data key opens the private half
//
// All of it is the browser's own Web Crypto: AES-256-GCM, HKDF-SHA256, and HPKE (RFC 9180,
// X25519) for the inbox. Each ciphertext is tied to its vault, its name and its version, so
// one can't be passed off as another.

const VAULT_FORMAT = 1;

// --- Bytes ---

const utf8 = (text) => new TextEncoder().encode(text);
const fromUtf8 = (bytes) => new TextDecoder().decode(bytes);

function concatBytes(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

function toBase64(bytes) {
    let text = '';
    for (const b of bytes) text += String.fromCharCode(b);
    return btoa(text);
}

function fromBase64(text) {
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

// --- Locking and opening with AES-256-GCM ---

/** What a ciphertext is, as authenticated text. Opening it as anything else fails. */
const labelFor = (...parts) => utf8(JSON.stringify(['advancedpf', VAULT_FORMAT, ...parts]));

async function seal(key, plaintext, label) {
    const nonce = randomBytes(12);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: label }, key, plaintext);
    return { nonce: toBase64(nonce), data: toBase64(new Uint8Array(data)) };
}

async function openSealed(key, sealed, label) {
    try {
        return new Uint8Array(await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: fromBase64(sealed.nonce), additionalData: label }, key, fromBase64(sealed.data)));
    } catch {
        throw new Error('wrong key, or the encrypted data was changed');
    }
}

const importDataKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function deriveFromSecret(secret, salt, purpose, length) {
    const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt, info: utf8(`advancedpf ${VAULT_FORMAT} ${purpose}`) }, base, length * 8));
}

/** The key that locks the data key, made from a passkey's secret or the recovery key. */
async function slotKey(secret, vaultId) {
    if (secret.length !== 32) throw new Error('the secret must be 32 bytes');
    return importDataKey(await deriveFromSecret(secret, utf8(vaultId), 'lock the data key', 32));
}

// --- Recovery key ---
// 32 random bytes as 52 letters and digits (no I, L, O or U), plus 4 that catch typing mistakes.

const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function toBase32(bytes) {
    let out = '', bits = 0, value = 0;
    for (const b of bytes) {
        value = (value << 8) | b;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += RECOVERY_ALPHABET[(value >> bits) & 31];
        }
        value &= (1 << bits) - 1;
    }
    return bits ? out + RECOVERY_ALPHABET[(value << (5 - bits)) & 31] : out;
}

function fromBase32(text) {
    const out = [];
    let bits = 0, value = 0;
    for (const c of text) {
        value = (value << 5) | RECOVERY_ALPHABET.indexOf(c);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push((value >> bits) & 255);
        }
        value &= (1 << bits) - 1;
    }
    return Uint8Array.from(out);
}

const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

async function formatRecoveryKey(secret) {
    const check = toBase32(await sha256(secret)).slice(0, 4);
    return (toBase32(secret) + check).match(/.{4}/g).join('-');
}

/** Read a typed or pasted recovery key. Spaces, dashes, case and O/0, I/L/1 mix-ups don't matter. */
async function parseRecoveryKey(text) {
    const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    const valid = clean.length === 56 && [...clean].every(c => RECOVERY_ALPHABET.includes(c));
    const secret = valid ? fromBase32(clean.slice(0, 52)) : null;
    if (!secret || (await formatRecoveryKey(secret)).replace(/-/g, '') !== clean) {
        throw new Error('that is not a complete recovery key; check for a missing or wrong character');
    }
    return secret;
}

// --- The vault ---

async function lockDataKey(rawDataKey, vaultId, slot, secret) {
    return { ...slot, ...await seal(await slotKey(secret, vaultId), rawDataKey, labelFor('slot', vaultId, slot.id)) };
}

async function openSlot(vault, slotId, secret) {
    if (vault.format !== VAULT_FORMAT) throw new Error(`unknown vault format ${vault.format}`);
    const slot = vault.slots.find(s => s.id === slotId);
    if (!slot) throw new Error('this passkey does not belong to this vault');
    return openSealed(await slotKey(secret, vault.id), slot, labelFor('slot', vault.id, slotId));
}

/**
 * Make a new vault. (`recoverySecret` is for the mock vault, whose recovery key is public.)
 * @param {{id: string, secret: Uint8Array}} passkey - from unlockPasskey()
 * @returns {Promise<{vault: Object, recoveryKey: string}>} vault is safe to store on the server;
 *   recoveryKey must be shown to the owner once and never stored with it
 */
async function createVault(passkey, recoverySecret = randomBytes(32)) {
    const id = toBase64(randomBytes(16));
    const rawDataKey = randomBytes(32);
    const dataKey = await importDataKey(rawDataKey);

    const inbox = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const inboxPublic = new Uint8Array(await crypto.subtle.exportKey('raw', inbox.publicKey));
    const inboxPrivate = new Uint8Array(await crypto.subtle.exportKey('pkcs8', inbox.privateKey));

    const vault = {
        format: VAULT_FORMAT,
        id,
        slots: [
            await lockDataKey(rawDataKey, id, { id: passkey.id, kind: 'passkey' }, passkey.secret),
            await lockDataKey(rawDataKey, id, { id: 'recovery', kind: 'recovery' }, recoverySecret),
        ],
        inbox: {
            publicKey: toBase64(inboxPublic),
            privateKey: await seal(dataKey, inboxPrivate, labelFor('inbox key', id, toBase64(inboxPublic))),
        },
    };
    return { vault, recoveryKey: await formatRecoveryKey(recoverySecret) };
}

/** Open the vault. The key it returns can be used by this page but not read out or copied. */
async function unlockVault(vault, slotId, secret) {
    return importDataKey(await openSlot(vault, slotId, secret));
}

/** A copy of the vault that `passkey` opens too. Needs a secret that already opens it. */
async function addPasskey(vault, slotId, secret, passkey) {
    const rawDataKey = await openSlot(vault, slotId, secret);
    const slot = await lockDataKey(rawDataKey, vault.id, { id: passkey.id, kind: 'passkey' }, passkey.secret);
    return { ...vault, slots: [...vault.slots.filter(s => s.id !== passkey.id), slot] };
}

/** Lock a document's text. Opening it takes the same name and version. */
async function sealDocument(dataKey, vault, name, version, text) {
    return seal(dataKey, utf8(text), labelFor('document', vault.id, name, version));
}

async function openDocument(dataKey, vault, name, version, sealed) {
    return fromUtf8(await openSealed(dataKey, sealed, labelFor('document', vault.id, name, version)));
}

// --- Inbox entries: HPKE base mode, DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM ---
// An entry is the sender's one-time public key (32 bytes) followed by the ciphertext, the same
// bytes Python's cryptography.hazmat.primitives.hpke writes.

const KEM_SUITE = concatBytes(utf8('KEM'), Uint8Array.of(0, 0x20));
const HPKE_SUITE = concatBytes(utf8('HPKE'), Uint8Array.of(0, 0x20, 0, 1, 0, 2));
const INBOX_INFO = utf8(`advancedpf ${VAULT_FORMAT} inbox`);
const NONE = new Uint8Array(0);

async function hmac(key, data) {
    const k = await crypto.subtle.importKey('raw', key.length ? key : new Uint8Array(32),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

const labeledExtract = (suite, salt, label, input) => hmac(salt, concatBytes(utf8('HPKE-v1'), suite, utf8(label), input));

// One HMAC block is enough: nothing here is longer than 32 bytes.
const labeledExpand = async (suite, key, label, info, length) => (await hmac(key, concatBytes(
    Uint8Array.of(0, length), utf8('HPKE-v1'), suite, utf8(label), info, Uint8Array.of(1)))).slice(0, length);

async function inboxCipher(privateKey, peerPublic, oneTimePublic, inboxPublic) {
    const peer = await crypto.subtle.importKey('raw', peerPublic, { name: 'X25519' }, false, []);
    const dh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, privateKey, 256));
    const shared = await labeledExpand(KEM_SUITE, await labeledExtract(KEM_SUITE, NONE, 'eae_prk', dh),
        'shared_secret', concatBytes(oneTimePublic, inboxPublic), 32);
    const context = concatBytes(Uint8Array.of(0), await labeledExtract(HPKE_SUITE, NONE, 'psk_id_hash', NONE),
        await labeledExtract(HPKE_SUITE, NONE, 'info_hash', INBOX_INFO));
    const secret = await labeledExtract(HPKE_SUITE, shared, 'secret', NONE);
    return {
        key: await importDataKey(await labeledExpand(HPKE_SUITE, secret, 'key', context, 32)),
        iv: await labeledExpand(HPKE_SUITE, secret, 'base_nonce', context, 12),
    };
}

/** Lock an entry so that only the vault's owner can read it. Needs no secret. */
async function sealInboxEntry(inboxPublicKey, text) {
    const inboxPublic = fromBase64(inboxPublicKey);
    const oneTime = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const oneTimePublic = new Uint8Array(await crypto.subtle.exportKey('raw', oneTime.publicKey));
    const { key, iv } = await inboxCipher(oneTime.privateKey, inboxPublic, oneTimePublic, inboxPublic);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(text));
    return toBase64(concatBytes(oneTimePublic, new Uint8Array(data)));
}

async function openInboxEntry(dataKey, vault, entry) {
    const { publicKey, privateKey } = vault.inbox;
    const pkcs8 = await openSealed(dataKey, privateKey, labelFor('inbox key', vault.id, publicKey));
    const own = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, false, ['deriveBits']);
    const bytes = fromBase64(entry);
    const oneTimePublic = bytes.slice(0, 32);
    const { key, iv } = await inboxCipher(own, oneTimePublic, oneTimePublic, fromBase64(publicKey));
    try {
        return fromUtf8(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.slice(32))));
    } catch {
        throw new Error('this inbox entry was not made for this vault, or was changed');
    }
}
