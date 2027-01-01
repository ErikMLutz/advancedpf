// Finance Dashboard - Import
// Reads and checks a data folder before it is encrypted and saved. Problems give file names, line
// numbers and column names, never amounts or account names, so they're safe to share.

const IMPORT_COLUMNS = {
    'cash.csv': ['date', 'account', 'value'],
    'property.csv': ['date', 'account', 'value'],
    'debt.csv': ['date', 'account', 'value'],
    'securities.csv': ['date', 'account', 'value'],
    'credit.csv': ['date', 'account', 'value'],
    'cash_spending.csv': ['date', 'account', 'value'],
    'positions.csv': ['date', 'account', 'position', 'value'],
    'income.csv': ['year', 'total_income', 'federal_income_tax', 'state_income_tax', 'social_security', 'medicare'],
    'savings.csv': ['year', 'account', 'amount'],
};
const IMPORT_TEXT_COLUMNS = ['date', 'year', 'account', 'position'];
const IMPORT_OPTIONAL = ['positions.csv', 'cash_spending.csv', 'budget.yaml'];
const IMPORT_NAMES = [...Object.keys(IMPORT_COLUMNS), 'manifest.yaml', 'budget.yaml'];
const IMPORT_ACCOUNT_TYPES = ['cash', 'property', 'debt', 'securities'];

/** The data files among those picked. Only files directly in the picked folder count, and no others are read. */
async function readPickedFiles(picked) {
    const files = {};
    for (const file of picked) {
        const depth = (file.webkitRelativePath || '').split('/').length;
        if (IMPORT_NAMES.includes(file.name) && depth <= 2) files[file.name] = await file.text();
    }
    return files;
}

/** @returns {{problems: string[], warnings: string[], rows: number}} with any problem, nothing should be saved */
function checkDataFiles(files) {
    const problems = [], warnings = [];
    let rowCount = 0;
    for (const name of IMPORT_NAMES) {
        if (!(name in files) && !IMPORT_OPTIONAL.includes(name)) problems.push(`${name}: missing`);
    }

    const yaml = {};
    for (const name of ['manifest.yaml', 'budget.yaml']) {
        if (!(name in files)) continue;
        try {
            yaml[name] = jsyaml.load(files[name]);
        } catch {
            problems.push(`${name}: not valid YAML`); // the parser's own message quotes the file
        }
    }
    const accounts = yaml['manifest.yaml']?.accounts;
    if ('manifest.yaml' in yaml && (typeof accounts !== 'object' || !accounts || !Object.keys(accounts).length)) {
        problems.push('manifest.yaml: no "accounts" section');
    }
    const known = new Set(Object.keys(accounts ?? {}));
    Object.values(accounts ?? {}).forEach((fields, i) => {
        if (!IMPORT_ACCOUNT_TYPES.includes(fields?.type)) problems.push(`manifest.yaml: account #${i + 1} has an unknown or missing type`);
        if (fields?.debt_applies_to && !known.has(fields.debt_applies_to)) warnings.push(`manifest.yaml: account #${i + 1} has a debt_applies_to that is not an account`);
    });

    for (const [name, columns] of Object.entries(IMPORT_COLUMNS)) {
        if (!(name in files)) continue;
        // Blank lines are kept for now, so that line numbers are right.
        const { data, meta } = Papa.parse(files[name], { header: true });
        const missing = columns.filter(c => !(meta.fields ?? []).includes(c));
        if (missing.length) {
            problems.push(`${name}: missing column(s) ${missing.join(', ')}`);
            continue;
        }
        const unknown = new Set();
        data.forEach((row, i) => {
            if (Object.values(row).every(v => String(v ?? '').trim() === '')) return;
            rowCount++;
            const problem = importRowProblem(row, columns);
            if (problem) problems.push(`${name}: line ${i + 2} has ${problem}`);
            else if ('account' in row && !known.has(row.account)) unknown.add(row.account);
        });
        if (unknown.size && !['savings.csv', 'cash_spending.csv'].includes(name)) warnings.push(`${name}: ${unknown.size} account(s) not in manifest.yaml`);
    }
    return { problems, warnings, rows: rowCount };
}

function importRowProblem(row, columns) {
    if (row.__parsed_extra) return 'more fields than the header';
    if (columns.some(c => row[c] === undefined)) return 'fewer fields than the header';
    if (columns.includes('date') && !/^\d{4}-\d{2}(-\d{2})?$/.test(row.date)) return 'a date that is not YYYY-MM-DD';
    if (columns.includes('year') && !/^\d{4}$/.test(row.year)) return 'a year that is not a number';
    // What the dashboard would not read as a number. Income columns may be empty.
    const number = /^\s*-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;
    const bad = columns.filter(c => !IMPORT_TEXT_COLUMNS.includes(c)).find(c => !(number.test(row[c]) || (columns.includes('year') && row[c] === '' && c !== 'amount')));
    return bad ? `a ${bad} that is not a number` : null;
}
