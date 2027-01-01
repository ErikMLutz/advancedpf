// Finance Dashboard - Entries
// The page for adding to the data by hand, and for checking the card payments Claude recorded.

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

// field: name -> [label, type]. `row` makes the CSV row from what was typed; amounts are numbers by then.
// `keys` are the columns that make a row the same row: a new one replaces it.
const ENTRY_KINDS = {
    'balances': {},
    'card payment': {
        file: 'credit.csv', accounts: () => cardAccounts(),
        fields: { date: ['payment date', 'date'], account: ['card', 'account'], amount: ['amount paid', 'amount'] },
        row: ({ date, account, amount }) => ({ date, account, value: -amount }),
    },
    'cash spending': {
        file: 'cash_spending.csv',
        fields: { date: ['date', 'date'], account: ['what for', 'text'], amount: ['amount spent', 'amount'] },
        row: ({ date, account, amount }) => ({ date, account, value: -amount }),
    },
    'position': {
        file: 'positions.csv', keys: ['date', 'account', 'position'], accounts: () => accountsOfType('securities'),
        fields: { date: ['date', 'date'], account: ['account', 'account'], position: ['ticker', 'ticker'], amount: ['value (0 if sold)', 'amount'] },
        row: ({ date, account, position, amount }) => ({ date, account, position, value: amount }),
    },
    'savings': {
        file: 'savings.csv', accounts: () => accountsOfType('securities', 'cash', 'property'),
        fields: { year: ['year', 'year'], account: ['account', 'account'], amount: ['amount to add (negative for a withdrawal)', 'signed amount'] },
        row: ({ year, account, amount }) => ({ year, account, amount }),
    },
    'income and taxes': {
        file: 'income.csv', keys: ['year'],
        fields: {
            year: ['year', 'year'], total_income: ['total income', 'amount'], federal_income_tax: ['federal income tax', 'amount'],
            state_income_tax: ['state income tax', 'amount'], social_security: ['social security', 'amount'], medicare: ['medicare', 'amount'],
        },
        row: (values) => values,
    },
};

const accountsOfType = (...types) => Object.entries(manifestAccounts()).filter(([, a]) => types.includes(a.type)).map(([name]) => name);

const accountTitle = (name) => (manifestAccounts()[name]?.title || name).toLowerCase();

/**
 * The accounts that have a balance, with the newest one on or before `date`. Cards are left out,
 * because only their payments are kept, and so are accounts that are down to zero.
 * @returns {Array<{name, title, file, sign, last}>} debts are typed as what is owed, so above zero
 */
function balanceAccounts(date) {
    const files = { cash: 'cash.csv', securities: 'securities.csv', property: 'property.csv', debt: 'debt.csv' };
    const cards = new Set(cardAccounts());
    const last = {};
    for (const file of Object.values(files)) {
        for (const row of csvRows(dataSource.files[file])) {
            if (row.date <= date && !(last[row.account]?.date > row.date)) last[row.account] = { date: row.date, value: Number(row.value) };
        }
    }
    return Object.entries(manifestAccounts()).filter(([name]) => !cards.has(name) && last[name]?.value !== 0).map(([name, { type }]) => {
        const sign = type === 'debt' ? -1 : 1;
        return { name, title: accountTitle(name), type, file: files[type], sign, last: last[name] ? { date: last[name].date, value: sign * last[name].value } : null };
    }).sort((a, b) => Object.keys(files).indexOf(a.type) - Object.keys(files).indexOf(b.type));
}

/** Turn what was typed into a CSV row, or throw an error that says what is missing. */
function readEntry(kind, typed) {
    const values = {};
    for (const [name, [label, type]] of Object.entries(ENTRY_KINDS[kind].fields)) {
        const text = String(typed[name] ?? '').trim();
        if (type === 'date' && !isRealDate(text)) throw new Error(`${label} is not a date`);
        if (type === 'year' && !/^(19|20)\d\d$/.test(text)) throw new Error('year must be 4 digits');
        if (type === 'account' && !text) throw new Error(`pick the ${label}`);
        if (type === 'text' && !text) throw new Error(`fill in "${label}"`);
        if (type === 'ticker' && !/^[A-Za-z0-9^][A-Za-z0-9.=-]{0,14}$/.test(text)) throw new Error('that is not a ticker symbol');
        values[name] = type === 'ticker' ? text.toUpperCase() : text;
        if (!type.endsWith('amount')) continue;
        if (!text && kind === 'income and taxes') { // the others keep what they had
            delete values[name];
            continue;
        }
        values[name] = parseAmount(text);
        if (values[name] === null) throw new Error(`${label} is not an amount`);
        if (type === 'amount' && values[name] < 0) throw new Error(`${label} must not be below zero`);
        if (values[name] === 0 && !['position', 'income and taxes'].includes(kind)) throw new Error(`${label} is zero`);
    }
    if (kind === 'income and taxes' && Object.keys(values).length < 2) throw new Error('fill in at least one amount');
    return ENTRY_KINDS[kind].row(values);
}

document.addEventListener('alpine:init', () => {
    Alpine.data('entries', () => ({
        kinds: Object.keys(ENTRY_KINDS),
        kind: 'balances',
        typed: {},
        accounts: [],   // for the account picker
        balances: [],
        busy: false,
        message: '',
        problems: [],
        undoFiles: null, // what the last save replaced
        inboxError: '',
        review: [],
        recent: [],
        cards: [],

        /** Each time the page is opened. */
        open() {
            Object.assign(this, { message: '', problems: [], undoFiles: null, inboxError: inbox.error });
            this.showInbox();
            this.pick(this.kind);
        },

        showInbox() {
            const options = cardAccounts().map(name => ({ name, title: accountTitle(name) }));
            this.review = inbox.review.map(item => ({
                ...item, options, account: item.account || '',
                title: item.payment ? `${this.money(item.payment.amount)} on ${item.payment.payment_date}` : 'unreadable entry',
                card: item.payment ? cardLabel(item.payment) : `received ${item.at.slice(0, 10)}`,
            }));
            this.recent = Object.entries(inbox.state.handled).filter(([, h]) => h.outcome === 'added')
                .sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(0, 5)
                .map(([id, h]) => ({ id, text: `${h.payment_date}, ${accountTitle(h.account)}, ${this.money(h.amount)}` }));
            this.cards = Object.entries(inbox.state.cards).map(([key, account]) => ({ key, text: `${key.replace('|', ' ')}: ${accountTitle(account)}` }));
            this.$dispatch('inbox-changed', inbox.review.length);
        },

        money: (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }),

        pick(kind) {
            this.kind = kind;
            this.typed = { date: today(), year: today().slice(0, 4), account: '' };
            this.accounts = (ENTRY_KINDS[kind].accounts?.() ?? []).map(name => ({ name, title: accountTitle(name) }));
            if (this.accounts.length === 1) this.typed.account = this.accounts[0].name;
            if (kind === 'balances') this.showBalances();
        },

        showBalances() {
            const typed = Object.fromEntries(this.balances.map(b => [b.name, b.typed]));
            this.balances = balanceAccounts(this.typed.date || today()).map(b => ({ ...b, typed: typed[b.name] ?? '' }));
        },

        get fields() {
            return Object.entries(ENTRY_KINDS[this.kind].fields ?? {}).map(([name, [label, type]]) => ({ name, label, type }));
        },

        /** What is there now, as a hint in the income fields. */
        hint(name) {
            if (this.kind !== 'income and taxes') return '';
            return csvRows(dataSource.files['income.csv']).find(r => r.year === String(this.typed.year))?.[name] ?? '';
        },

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

        save() {
            return this.run(async () => {
                const files = {};
                let replaced = 0;
                const put = (file, row, keys) => {
                    const result = putCsvRow(file, files[file] ?? dataSource.files[file] ?? '', row, keys);
                    files[file] = result.text;
                    if (result.replaced) replaced++;
                };
                let count = 1;
                if (this.kind === 'balances') {
                    const { date } = this.typed;
                    if (!isRealDate(date)) throw new Error('date is not a date');
                    const filled = this.balances.filter(b => String(b.typed).trim());
                    if (!filled.length) throw new Error('fill in at least one balance');
                    for (const b of filled) {
                        const value = parseAmount(b.typed);
                        if (value === null) throw new Error(`the balance of ${b.title} is not an amount`);
                        // `|| 0`, so that a debt of 0 isn't written as -0
                        put(b.file, { date, account: b.name, value: b.sign * value || 0 }, ['date', 'account']);
                    }
                    count = filled.length;
                } else {
                    const { file, keys } = ENTRY_KINDS[this.kind];
                    put(file, readEntry(this.kind, this.typed), keys);
                }
                const before = Object.fromEntries(Object.keys(files).map(name => [name, dataSource.files[name]]));
                await saveCheckedFiles(files);
                // A file that didn't exist can't be taken away again
                this.undoFiles = Object.values(before).includes(undefined) ? null : before;
                const { date, year } = this.typed;
                this.balances = [];
                this.pick(this.kind);
                Object.assign(this.typed, { date, year });
                if (this.kind === 'balances') this.showBalances();
                return `saved ${count === 1 ? 'the entry' : `${count} balances`}${replaced ? `, replacing ${replaced === 1 ? 'one that was' : `${replaced} that were`} there` : ''}.`;
            });
        },

        undo() {
            return this.run(async () => {
                await saveCheckedFiles(this.undoFiles);
                this.undoFiles = null;
                if (this.kind === 'balances') this.showBalances();
                return 'taken back.';
            });
        },

        /** One step for the inbox lists: do it, then show what is left. */
        inboxStep(work, done) {
            this.undoFiles = null; // it would undo this too
            return this.run(async () => {
                await work();
                this.showInbox();
                return done;
            });
        },

        accept(item) {
            return this.inboxStep(() => {
                if (!item.account) throw new Error('pick the card first');
                return acceptPayment(inbox.review.find(r => r.id === item.id), item.account);
            }, 'added. payments on this card are added by themselves from now on.');
        },

        dismiss: function (item) { return this.inboxStep(() => dismissPayment(inbox.review.find(r => r.id === item.id)), 'left out.'); },
        remove: function (item) { return this.inboxStep(() => removePayment(item.id), 'removed.'); },
        forget: function (item) { return this.inboxStep(() => forgetCard(item.key), 'forgotten. the next payment on that card waits for you.'); },
    }));
});
