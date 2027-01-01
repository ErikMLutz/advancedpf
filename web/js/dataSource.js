// Finance Dashboard - Data source
// Where the data files come from:
//   files   the local server hands out data/ as it is (`just serve`)
//   vault   the hosted server hands out encrypted files, and this page opens them
//
// The decrypted files and the key are only ever in the variables below. They are never logged or
// stored, and never leave the page except encrypted again.

const LOCK_AFTER_IDLE_MINUTES = 15;

let markDataReady;
const dataSource = {
    mode: null,
    ready: new Promise((done) => { markDataReady = done; }),
    vault: null, vaultVersion: 0, key: null,
    files: {},     // name -> text
    versions: {},  // name -> version of the newest saved copy
    changed: false, // saved something the charts don't show yet
};

/** Ask the server which kind it is. In 'files' mode there is nothing to unlock. */
async function connectDataSource() {
    const response = await fetch('vault');
    if (response.status === 404) {
        dataSource.mode = 'files';
        markDataReady();
        return;
    }
    if (!response.ok) throw new Error(`the server said ${response.status}`);
    const { version, vault } = await response.json();
    Object.assign(dataSource, { mode: 'vault', vault, vaultVersion: version, isMock: response.headers.get('X-AdvancedPF-Data') === 'mock' });
}

/** The text of a data file, by its path in CONFIG.dataPaths. */
async function readDataFile(path) {
    if (dataSource.mode === 'vault') {
        const text = dataSource.files[path.split('/').pop()];
        if (text === undefined) throw new Error(`${path} is missing`);
        return text;
    }
    const response = await fetch(`${path}?t=${Date.now()}`);
    if (!response.ok) throw new Error(`Failed to load ${path}: ${response.statusText}`);
    return response.text();
}

async function postToServer(path, body) {
    const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AdvancedPF': '1' },
        body: JSON.stringify(body),
    });
    if (response.status === 409) throw new Error('something newer was saved from another device; reload the page and try again');
    if (!response.ok) throw new Error(`the server said ${response.status}`);
}

async function saveVault(vault) {
    await postToServer('vault', { version: dataSource.vaultVersion + 1, vault });
    dataSource.vault = vault;
    dataSource.vaultVersion++;
}

/** Open the vault with a passkey or recovery key secret, and decrypt every file. */
async function openDataSource(slotId, secret) {
    dataSource.key = await unlockVault(dataSource.vault, slotId, secret);
    for (const [name, { version, ...sealed }] of Object.entries(await getFromServer('documents'))) {
        dataSource.files[name] = await openDocument(dataSource.key, dataSource.vault, name, version, sealed);
        dataSource.versions[name] = version;
    }
    lockWhenIdle();
}

/** Encrypt files and save them, all or none. */
async function saveDataFiles(files) {
    const documents = await Promise.all(Object.entries(files).map(async ([name, text]) => {
        const version = (dataSource.versions[name] || 0) + 1;
        return { name, version, ...await sealDocument(dataSource.key, dataSource.vault, name, version, text) };
    }));
    await postToServer('documents', { documents });
    for (const { name, version } of documents) {
        dataSource.files[name] = files[name];
        dataSource.versions[name] = version;
        if (!['settings.json', 'inbox.json'].includes(name)) dataSource.changed = true;
    }
}

async function getFromServer(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`the server said ${response.status}`);
    return response.json();
}

/** Every saved version of a file, newest first: [{version, saved_at}] */
const documentVersions = (name) => getFromServer(`documents/${name}`);

/** The text of an earlier version. */
async function readDocumentVersion(name, version) {
    return openDocument(dataSource.key, dataSource.vault, name, version, await getFromServer(`documents/${name}/${version}`));
}

/** Tell the server which prices to look up. Ticker symbols are all it gets. */
async function sendTickers() {
    const rows = dataSource.files['positions.csv'] ? Papa.parse(dataSource.files['positions.csv'], { header: true, skipEmptyLines: true }).data : [];
    const budget = dataSource.files['budget.yaml'] ? jsyaml.load(dataSource.files['budget.yaml']) : null;
    const tickers = new Set([...rows.map(r => r.position), ...stockIncomeTickers(budget)]);
    // The server checks this too
    await postToServer('tickers', { tickers: [...tickers].filter(t => /^[A-Z0-9^][A-Z0-9.=-]{0,14}$/.test(t)).sort() });
}

// --- Settings that are private, such as the ProjectionLab key ---

async function readPrivateSettings() {
    if (dataSource.mode === 'vault') return JSON.parse(dataSource.files['settings.json'] || '{}');
    return { plApiKey: localStorage.getItem('pl_api_key'), plTodayMeta: JSON.parse(localStorage.getItem('pl_today_meta') || 'null') };
}

async function savePrivateSettings({ plApiKey, plTodayMeta }) {
    if (dataSource.mode === 'vault') return saveDataFiles({ 'settings.json': JSON.stringify({ plApiKey, plTodayMeta }) });
    localStorage.setItem('pl_api_key', plApiKey);
    if (plTodayMeta) localStorage.setItem('pl_today_meta', JSON.stringify(plTodayMeta));
    else localStorage.removeItem('pl_today_meta');
}

// --- Locking ---

/** Reloading drops the key and everything that was decrypted. */
const lockNow = () => location.reload();

function lockWhenIdle() {
    let lastUsed = Date.now();
    const lockIfIdle = () => { if (Date.now() - lastUsed > LOCK_AFTER_IDLE_MINUTES * 60000) lockNow(); };
    for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
        addEventListener(event, () => { lockIfIdle(); lastUsed = Date.now(); }, { passive: true, capture: true });
    }
    // Phones stop timers in the background, so also check when the page comes back.
    document.addEventListener('visibilitychange', lockIfIdle);
    setInterval(lockIfIdle, 30000);
}
