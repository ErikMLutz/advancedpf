// Finance Dashboard - Unlock screen
// Covers the dashboard until its data is unlocked, and sets up the vault the first time.
//
//   new -> (confirm) -> recovery -> import -> done
//   locked -> done
//   locked -> recover -> new passkey -> done
//
// Secrets stay in the closure below, out of Alpine's state.

const saveDataPasskey = () => savePasskey('AdvancedPF unlock', dataSource.isMock ? 'AdvancedPF data (mock)' : 'AdvancedPF data');

document.addEventListener('alpine:init', () => {
    Alpine.data('unlockScreen', () => {
        let pending = null; // a vault that isn't saved yet, or the secret of the recovery key just used

        return {
            step: 'connecting',
            busy: false,
            error: '',
            problems: [],
            recoveryKey: '',
            recoverySaved: false,
            typedKey: '',
            isMock: false,

            init() {
                this.run(async () => {
                    await connectDataSource();
                    this.isMock = !!dataSource.isMock;
                    this.step = dataSource.mode === 'files' ? 'done' : dataSource.vault ? 'locked' : 'new';
                });
            },

            /** Do one thing at a time, and show what went wrong. */
            async run(work) {
                if (this.busy) return;
                this.busy = true;
                this.error = '';
                this.problems = [];
                try {
                    await work();
                } catch (e) {
                    this.error = e.name === 'NotAllowedError' ? 'the passkey request was cancelled or timed out' : e.message;
                }
                this.busy = false;
            },

            savePasskey: saveDataPasskey,

            create() {
                return this.run(async () => {
                    const passkey = await this.savePasskey();
                    if (!passkey.secret) this.step = 'confirm'; // some apps only give it when unlocking
                    else await this.prepareVault(passkey);
                });
            },

            confirm() {
                return this.run(async () => {
                    const passkey = await this.askForPasskey();
                    await (pending?.secret ? this.useAsReplacement(passkey) : this.prepareVault(passkey));
                });
            },

            async askForPasskey() {
                const passkey = await unlockPasskey();
                if (!passkey.secret) throw new Error('this passkey can\'t be used for encryption; try saving it in another app');
                return passkey;
            },

            async prepareVault(passkey) {
                const { vault, recoveryKey } = await createVault(passkey);
                pending = { vault, passkey };
                this.recoveryKey = recoveryKey;
                this.step = 'recovery';
            },

            /** Nothing is saved until the recovery key is, so a half-done setup can just be started again. */
            finishSetup() {
                return this.run(async () => {
                    await saveVault(pending.vault);
                    await openDataSource(pending.passkey.id, pending.passkey.secret);
                    this.recoveryKey = '';
                    await this.next();
                });
            },

            unlock() {
                return this.run(async () => {
                    const { id, secret } = await this.askForPasskey();
                    await openDataSource(id, secret);
                    await this.next();
                });
            },

            recover() {
                return this.run(async () => {
                    const secret = await parseRecoveryKey(this.typedKey);
                    await openDataSource('recovery', secret);
                    pending = { secret };
                    this.typedKey = '';
                    this.step = 'replace';
                });
            },

            /** After the recovery key was used: save a new passkey, so it isn't needed next time. */
            replacePasskey() {
                return this.run(async () => {
                    const passkey = await this.savePasskey();
                    if (!passkey.secret) this.step = 'confirm';
                    else await this.useAsReplacement(passkey);
                });
            },

            async useAsReplacement(passkey) {
                await saveVault(await addPasskey(dataSource.vault, 'recovery', pending.secret, passkey));
                await this.next();
            },

            async next() {
                pending = null;
                if (!dataSource.files['manifest.yaml']) {
                    this.step = 'import';
                    return;
                }
                sendTickers().catch(() => {}); // prices can wait
                await readInbox().catch((e) => { inbox.error = `new card payments could not be added: ${e.message}`; });
                this.step = 'done';
                markDataReady();
            },

            importFiles(event) {
                const input = event.target;
                return this.run(async () => {
                    const files = await readPickedFiles(input.files);
                    input.value = ''; // so the same folder can be picked again
                    const { problems } = checkDataFiles(files);
                    if (problems.length) {
                        this.problems = [...problems.slice(0, 10), ...(problems.length > 10 ? [`and ${problems.length - 10} more`] : [])];
                        throw new Error('nothing was saved, because of:');
                    }
                    await saveDataFiles(files);
                    await this.next();
                });
            },
        };
    });

    // Settings > Data
    Alpine.data('dataSettings', () => {
        let current = null; // the passkey that opens the vault now, while another one is being added

        return {
            busy: false,
            addStep: 'add',
            message: '',
            problems: [],

            async run(work) {
                if (this.busy) return;
                Object.assign(this, { busy: true, message: '', problems: [] });
                try {
                    this.message = await work();
                } catch (e) {
                    this.message = e.name === 'NotAllowedError' ? 'the passkey request was cancelled or timed out' : e.message;
                }
                this.busy = false;
            },

            importFiles(event) {
                const input = event.target;
                return this.run(async () => {
                    const files = await readPickedFiles(input.files);
                    input.value = '';
                    const { problems, warnings, rows } = checkDataFiles(files);
                    this.problems = [...problems, ...warnings].slice(0, 10);
                    if (problems.length) return 'nothing was saved, because of:';
                    await saveDataFiles(files);
                    await sendTickers().catch(() => {});
                    return `saved ${Object.keys(files).length} files with ${rows} rows.`;
                });
            },

            /** One passkey request per click, because browsers refuse a second one. */
            addPasskey() {
                return this.run(async () => {
                    if (this.addStep === 'add') {
                        const passkey = await unlockPasskey();
                        if (!passkey.secret) return 'that passkey gave no secret, so it can\'t be used here.';
                        await unlockVault(dataSource.vault, passkey.id, passkey.secret); // fails if it isn't for this vault
                        current = passkey;
                        this.addStep = 'save new';
                        return 'confirmed. now save the new passkey.';
                    }
                    const passkey = this.addStep === 'save new' ? await saveDataPasskey() : await unlockPasskey();
                    if (!passkey.secret) {
                        const wasSaved = this.addStep === 'save new';
                        this.addStep = wasSaved ? 'use new' : 'add';
                        return wasSaved ? 'saved. now use the new passkey once.' : 'the new passkey gives no secret, so it can\'t be used. you can delete it.';
                    }
                    await saveVault(await addPasskey(dataSource.vault, current.id, current.secret, passkey));
                    current = null;
                    this.addStep = 'add';
                    return 'the new passkey works now.';
                });
            },

            lock: () => lockNow(),
        };
    });
});
