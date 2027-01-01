// Finance Dashboard - Inbox
// Card bill payments that Claude recorded through the write-only MCP. They arrive encrypted, and
// this page is the only place they can be read. After unlocking, clear ones go into credit.csv
// and the rest wait for the owner.
//
// What became of each entry, and which card is which account, is kept in the encrypted inbox.json:
//   cards     card (see cardKey) -> account
//   handled   entry id -> { outcome: added | dismissed | repeat, at, ...payment }

const SAME_PAYMENT_DAYS = 5; // the same card and amount within this many days may be the same payment

const inbox = { payments: [], state: { cards: {}, handled: {} }, review: [], error: '' };

const plainName = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Recognizes a card by what emails say: the issuer, and the last digits or else the card's name. */
const cardKey = (p) => `${plainName(p.issuer)}|${p.card_digits || plainName(p.card_name)}`;

const cardLabel = (p) => [p.issuer, p.card_name, p.card_digits && `ending ${p.card_digits}`].filter(Boolean).join(' ').toLowerCase();

/** The payment in an opened entry, or null if it isn't one. */
function readPayment(text) {
    let p;
    try {
        p = JSON.parse(text);
    } catch {
        return null;
    }
    const texts = ['issuer', 'card_digits', 'card_name', 'confirmation_id', 'email_id'];
    if (p?.kind !== 'card_bill_payment' || typeof p.payment_date !== 'string' || !isRealDate(p.payment_date)
        || !(Number.isFinite(p.amount) && p.amount > 0) || texts.some(k => typeof p[k] !== 'string')) return null;
    return Object.fromEntries(['payment_date', 'amount', ...texts].map(k => [k, p[k]]));
}

/** Claude sent the same payment twice, for example after reading the same email again. */
function isRepeat(a, b) {
    if (cardKey(a) !== cardKey(b) || a.amount !== b.amount || daysBetween(a.payment_date, b.payment_date) > SAME_PAYMENT_DAYS) return false;
    if (a.confirmation_id && b.confirmation_id) return a.confirmation_id === b.confirmation_id;
    return !!a.email_id && a.email_id === b.email_id;
}

/**
 * Decide about every payment that isn't handled yet. Changes nothing that is passed in.
 * @param {Array<{id, at, payment}>} payments - oldest first; payment is null if it can't be read
 * @returns {{credit: string, state: Object, review: Array, changed: boolean}}
 */
function sortPayments(payments, oldState, credit, accounts) {
    const state = { cards: { ...oldState.cards }, handled: { ...oldState.handled } };
    const review = [];
    let changed = false;
    const handle = (item, outcome, account) => {
        state.handled[item.id] = { outcome, at: item.at, ...item.payment, ...(account && { account }) };
        changed = true;
    };
    for (const item of payments) {
        if (item.id in state.handled) continue;
        const { payment } = item;
        if (!payment) {
            review.push({ ...item, reason: 'this entry can\'t be read' });
            continue;
        }
        const earlier = [...Object.values(state.handled), ...review.map(r => r.payment)].filter(p => p?.payment_date);
        if (earlier.some(p => isRepeat(p, payment))) {
            handle(item, 'repeat');
            continue;
        }
        const known = state.cards[cardKey(payment)];
        const account = accounts.includes(known) ? known : '';
        const before = csvRows(credit).filter(r => r.account === account);
        const same = before.find(r => Math.abs(Math.abs(Number(r.value)) - payment.amount) < 0.005 && daysBetween(r.date, payment.payment_date) <= SAME_PAYMENT_DAYS);
        const largest = Math.max(0, ...before.map(r => Math.abs(Number(r.value))));
        const reason = !account ? 'which card is this?'
            : same ? `the same amount is already there on ${same.date}`
            : before.length && payment.amount > 2 * largest ? 'more than twice the largest payment on this card' : '';
        if (reason) {
            review.push({ ...item, reason, account });
            continue;
        }
        credit = addPayment(credit, payment, account);
        handle(item, 'added', account);
    }
    return { credit, state, review, changed };
}

const addPayment = (credit, payment, account) =>
    putCsvRow('credit.csv', credit, { date: payment.payment_date, account, value: -payment.amount }).text;

/** The accounts a card can be: those with payments already, then other debts that aren't a loan on something. */
function cardAccounts() {
    const used = csvRows(dataSource.files['credit.csv']).map(r => r.account);
    const loans = new Set(csvRows(dataSource.files['debt.csv']).map(r => r.account));
    const debts = Object.entries(manifestAccounts()).filter(([name, a]) => a.type === 'debt' && !a.debt_applies_to && !loans.has(name));
    return [...new Set([...used, ...debts.map(([name]) => name)])].filter(name => name in manifestAccounts()).sort();
}

const manifestAccounts = () => jsyaml.load(dataSource.files['manifest.yaml'] || '')?.accounts ?? {};

/** Fetch and open the entries, and add the clear ones. Called once the data is unlocked. */
async function readInbox() {
    const entries = await getFromServer('inbox');
    inbox.state = { cards: {}, handled: {}, ...JSON.parse(dataSource.files['inbox.json'] || '{}') };
    inbox.payments = await Promise.all(entries.filter(e => !(e.id in inbox.state.handled)).map(async ({ id, received_at, entry }) => ({
        id, at: received_at,
        payment: readPayment(await openInboxEntry(dataSource.key, dataSource.vault, entry).catch(() => '')),
    })));
    await settleInbox(inbox.state, dataSource.files['credit.csv'] || '', false);
}

/** Sort what is left, then save. Nothing here counts as done until it's saved. */
async function settleInbox(oldState, oldCredit, mustSave) {
    const { credit, state, review, changed } = sortPayments(inbox.payments, oldState, oldCredit, cardAccounts());
    if (changed || mustSave) {
        await saveCheckedFiles({
            'inbox.json': JSON.stringify(state),
            ...(credit !== (dataSource.files['credit.csv'] || '') && { 'credit.csv': credit }),
        });
    }
    Object.assign(inbox, { state, review });
}

/** Add a payment from the review list to an account, and remember the card. */
function acceptPayment({ id, at, payment }, account) {
    const state = {
        cards: { ...inbox.state.cards, [cardKey(payment)]: account },
        handled: { ...inbox.state.handled, [id]: { outcome: 'added', at, ...payment, account } },
    };
    return settleInbox(state, addPayment(dataSource.files['credit.csv'] || '', payment, account), true);
}

function dismissPayment({ id, at, payment }) {
    const handled = { ...inbox.state.handled, [id]: { outcome: 'dismissed', at, ...payment } };
    return settleInbox({ ...inbox.state, handled }, dataSource.files['credit.csv'] || '', true);
}

/** Take back a payment that was added. */
function removePayment(id) {
    const { account, ...payment } = inbox.state.handled[id];
    const credit = removeCsvRow('credit.csv', dataSource.files['credit.csv'],
        r => r.account === account && r.date === payment.payment_date && Number(r.value) === -payment.amount);
    const handled = { ...inbox.state.handled, [id]: { ...payment, outcome: 'dismissed' } };
    return settleInbox({ ...inbox.state, handled }, credit ?? dataSource.files['credit.csv'], true);
}

/** Ask again next time a payment on this card arrives. */
function forgetCard(key) {
    const { [key]: _, ...cards } = inbox.state.cards;
    return settleInbox({ ...inbox.state, cards }, dataSource.files['credit.csv'] || '', true);
}
