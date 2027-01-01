// Finance Dashboard - Passkey
// Gets a secret out of a passkey with the WebAuthn "prf" extension. The same passkey always gives
// the same 32 bytes at the same web address, on every device it syncs to. vault.js turns them
// into a key. The server never sees them, and this proves nothing to the server: signing in is
// separate.

// Input to the passkey's secret function. Changing it changes every secret, which locks every vault.
const PASSKEY_INPUT = new TextEncoder().encode('advancedpf vault unlock 1');

// Apps that save passkeys, by the id they put in a new passkey.
const PASSKEY_APPS = {
    'bada5566-a7aa-401f-bd96-45619a55120d': '1password',
    'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'apple passwords (icloud keychain)',
    'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'apple passwords (icloud keychain, managed)',
    'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'google password manager',
    'adce0002-35bc-c60a-648b-0b25f1f05503': 'this chrome profile only',
};

const passkeyPrf = () => ({ prf: { eval: { first: PASSKEY_INPUT } } });

function passkeyResult(credential) {
    const secret = credential.getClientExtensionResults().prf?.results?.first;
    return { id: credential.id, secret: secret ? new Uint8Array(secret) : null };
}

/** The name of the app a new passkey was saved in, if it says so. */
function passkeyApp(response) {
    const data = response.getAuthenticatorData ? new Uint8Array(response.getAuthenticatorData()) : [];
    const hex = [...data.slice(37, 53)].map(b => b.toString(16).padStart(2, '0')).join('');
    const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    return PASSKEY_APPS[id] || 'unknown app';
}

/**
 * Save a new passkey for this web address. It has to ask for the secret here: some apps,
 * 1Password included, never give one for a passkey that was saved without asking.
 * @returns {Promise<{id: string, app: string, secret: Uint8Array|null}>} some apps only give the
 *   secret later, from unlockPasskey()
 */
async function savePasskey(siteName, userName) {
    const credential = await navigator.credentials.create({ publicKey: {
        rp: { name: siteName },
        // A new id every time, so a new passkey never overwrites an older one that still opens the vault
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: userName, displayName: userName },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: passkeyPrf(),
    } });
    return { ...passkeyResult(credential), app: passkeyApp(credential.response) };
}

/** Ask for a passkey and return its id and secret (null if the app or browser doesn't give one). */
async function unlockPasskey() {
    return passkeyResult(await navigator.credentials.get({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        userVerification: 'required',
        extensions: passkeyPrf(),
    } }));
}
