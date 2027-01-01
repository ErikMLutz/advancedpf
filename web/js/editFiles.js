// Finance Dashboard - Editing the data files
// Adds rows to the CSV files, and reads and writes the files as a whole. Only on the hosted
// server, where a save is encrypted here and adds a version.

/** An amount as people type it: "1,234.56" or "$1,234.56". Returns null when it isn't one. */
function parseAmount(typed) {
    const clean = String(typed ?? '').replace(/[$,\s]/g, '');
    return /^-?(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : null;
}

function isRealDate(text) {
    const date = new Date(`${text}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && !isNaN(date) && date.toISOString().startsWith(text);
}

const daysBetween = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000;

/** The rows of a CSV file, with every value as the text it is. */
const csvRows = (text) => Papa.parse(text || '', { header: true, skipEmptyLines: true }).data;

function csvText(name, oldText, rows) {
    const fields = Papa.parse(oldText || '', { header: true, preview: 1 }).meta.fields;
    return Papa.unparse({ fields: fields?.length ? fields : IMPORT_COLUMNS[name], data: rows }, { newline: '\n' }) + '\n';
}

/**
 * Add a row to a CSV file, or change the one that is there for the same `keys`.
 * @returns {{text: string, replaced: boolean}}
 */
function putCsvRow(name, text, row, keys = []) {
    const rows = csvRows(text);
    const old = keys.length ? rows.find(r => keys.every(k => String(r[k]) === String(row[k]))) : null;
    if (old) Object.assign(old, row);
    else rows.push(row);
    return { text: csvText(name, text, rows), replaced: !!old };
}

/** Take out one row that matches, the last one. Returns null if there is none. */
function removeCsvRow(name, text, matches) {
    const rows = csvRows(text);
    const at = rows.findLastIndex(matches);
    if (at < 0) return null;
    rows.splice(at, 1);
    return csvText(name, text, rows);
}

/** Save files, unless the import checks find something wrong with them. */
async function saveCheckedFiles(files) {
    const { problems } = checkDataFiles({ ...dataSource.files, ...files });
    if (problems.length) throw Object.assign(new Error('nothing was saved, because of:'), { problems: problems.slice(0, 10) });
    await saveDataFiles(files);
    if (files['positions.csv'] || files['budget.yaml']) sendTickers().catch(() => {}); // prices can wait
}

// --- Downloads ---

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xEDB88320 : n >>> 1;
    return n >>> 0;
});
const crc32 = (bytes) => (bytes.reduce((crc, b) => CRC_TABLE[(crc ^ b) & 255] ^ (crc >>> 8), 0xFFFFFFFF) ^ 0xFFFFFFFF) >>> 0;

/** A zip file, without compression. */
function zipFiles(files) {
    const numbers = (...pairs) => {
        const out = new DataView(new ArrayBuffer(pairs.reduce((n, [size]) => n + size, 0)));
        let at = 0;
        for (const [size, value] of pairs) {
            if (size === 2) out.setUint16(at, value, true);
            else out.setUint32(at, value, true);
            at += size;
        }
        return new Uint8Array(out.buffer);
    };
    const parts = [], list = [];
    let at = 0;
    for (const [name, text] of Object.entries(files)) {
        const [nameBytes, data] = [utf8(name), utf8(text)];
        // version, flags (UTF-8 names), method, time, date (1980-01-01), checksum, sizes, name length, extra length
        const about = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, nameBytes.length], [2, 0]];
        const entry = concatBytes(numbers([4, 0x04034b50], ...about), nameBytes, data);
        list.push(numbers([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), nameBytes);
        parts.push(entry);
        at += entry.length;
    }
    const index = concatBytes(...list);
    const count = Object.keys(files).length;
    return concatBytes(...parts, index, numbers([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, index.length], [4, at], [2, 0]));
}

function downloadFile(name, content) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// --- Settings > Data > files ---

document.addEventListener('alpine:init', () => {
    Alpine.data('fileEditor', () => ({
        names: IMPORT_NAMES,
        name: '',
        text: '',
        versions: [],
        version: '',
        busy: false,
        message: '',
        problems: [],

        async run(work) {
            if (this.busy) return;
            Object.assign(this, { busy: true, message: '', problems: [] });
            try {
                this.message = await work() || '';
            } catch (e) {
                Object.assign(this, { message: e.message, problems: e.problems ?? [] });
            }
            this.busy = false;
        },

        open() {
            return this.run(() => this.show());
        },

        async show() {
            this.text = dataSource.files[this.name] ?? '';
            this.versions = this.name in dataSource.files ? await documentVersions(this.name) : [];
            this.version = String(this.versions[0]?.version ?? '');
        },

        openVersion() {
            return this.run(async () => {
                this.text = await readDocumentVersion(this.name, Number(this.version));
                return this.version === String(this.versions[0].version) ? '' : 'an earlier version. save it to go back to it.';
            });
        },

        save() {
            return this.run(async () => {
                if (this.text === dataSource.files[this.name]) return 'nothing changed.';
                await saveCheckedFiles({ [this.name]: this.text });
                await this.show();
                return 'saved.';
            });
        },

        download() {
            downloadFile(this.name, this.text);
        },

        downloadAll() {
            const files = Object.fromEntries(IMPORT_NAMES.filter(n => n in dataSource.files).map(n => [n, dataSource.files[n]]));
            downloadFile(`advancedpf-${new Date().toLocaleDateString('en-CA')}.zip`, zipFiles(files));
        },
    }));
});
