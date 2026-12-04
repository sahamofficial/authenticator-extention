import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyLocalChanges, mergePayloads, samePayload } from '../extension/lib/syncmodel.js';
import { makeAccount } from '../extension/lib/otpauth.js';
import { buildMigrationUris, parseMigrationUri } from '../extension/lib/migration.js';
import { createFakeDrive } from './fake-drive.js';

const acc = (issuer, secret, extra = {}) => ({ ...makeAccount({ issuer, label: `${issuer.toLowerCase()}@x.com`, secret, ...extra }) });
const names = (list) => list.map((a) => a.issuer);
const SECRETS = ['JBSWY3DPEHPK3PXP', 'GEZDGNBVGY3TQOJQ', 'MFRGGZDFMZTWQ2LK', 'KRSXG5CTMVRXEZLU', 'ONSWG4TFOQYTEMZU', 'NBSWY3DPO5XXE3DE'];

// ---------- merge model ----------

test('local changes: edits are stamped, deletions leave tombstones, reorders win', () => {
  const [a, b, c] = [acc('A', SECRETS[0]), acc('B', SECRETS[1]), acc('C', SECRETS[2])];
  const base = { accounts: [a, b, c], deleted: {}, orderAt: 0 };
  const next = [{ ...c }, { ...a, issuer: 'A2' }]; // reordered, edited A, deleted B
  const out = applyLocalChanges(base, base, next, 1000);
  assert.deepEqual(names(out.accounts), ['C', 'A2']);
  assert.equal(out.accounts[1].updatedAt, 1000);
  assert.equal(out.accounts[0].updatedAt, undefined, 'untouched accounts keep their stamp');
  assert.equal(out.deleted[b.id], 1000);
  assert.equal(out.orderAt, 1000);
});

test('local changes keep what a sync added meanwhile', () => {
  const [a, b] = [acc('A', SECRETS[0]), acc('B', SECRETS[1])];
  const remoteNew = { ...acc('R', SECRETS[2]), updatedAt: 500 };
  const base = { accounts: [a, b], deleted: {}, orderAt: 0 };
  const current = { accounts: [a, b, remoteNew], deleted: {}, orderAt: 0 };
  const added = acc('L', SECRETS[3]);
  const out = applyLocalChanges(current, base, [a, b, added], 1000);
  assert.deepEqual(names(out.accounts), ['A', 'B', 'R', 'L']);
});

test('merge: newest edit wins, deletion beats older edits, later edit survives deletion', () => {
  const a = { ...acc('A', SECRETS[0]), updatedAt: 100 };
  const b = { ...acc('B', SECRETS[1]), updatedAt: 100 };
  const x = { accounts: [{ ...a, issuer: 'A-old', updatedAt: 150 }, b], deleted: {}, orderAt: 0 };
  const y = { accounts: [{ ...a, issuer: 'A-new', updatedAt: 200 }], deleted: { [b.id]: 300 }, orderAt: 0 };
  const m = mergePayloads(x, y);
  assert.deepEqual(names(m.accounts), ['A-new']);
  assert.ok(samePayload(m, mergePayloads(y, x)), 'merge is order-independent');

  const z = { accounts: [{ ...b, issuer: 'B-edited', updatedAt: 400 }], deleted: {}, orderAt: 0 };
  assert.deepEqual(names(mergePayloads(m, z).accounts).sort(), ['A-new', 'B-edited']);
});

test('merge: the same key added on two computers is kept once, the same one everywhere', () => {
  const one = { ...acc('Same', SECRETS[0]), updatedAt: 10 };
  const two = { ...acc('Same', SECRETS[0]), updatedAt: 20 };
  const m1 = mergePayloads({ accounts: [one] }, { accounts: [two] });
  const m2 = mergePayloads({ accounts: [two] }, { accounts: [one] });
  assert.equal(m1.accounts.length, 1);
  assert.ok(samePayload(m1, m2));
  // Merging the result back into either side stays stable.
  assert.ok(samePayload(mergePayloads(m1, { accounts: [one] }), m1));
  assert.ok(samePayload(mergePayloads(m1, { accounts: [two] }), m1));
});

test('merge: the most recent manual order wins, new accounts are appended', () => {
  const [a, b, c] = [acc('A', SECRETS[0]), acc('B', SECRETS[1]), acc('C', SECRETS[2])];
  const x = { accounts: [b, a], orderAt: 50 };
  const y = { accounts: [a, b, c], orderAt: 10 };
  assert.deepEqual(names(mergePayloads(x, y).accounts), ['B', 'A', 'C']);
  assert.deepEqual(names(mergePayloads(y, x).accounts), ['B', 'A', 'C']);
});

// ---------- QR export (Google Authenticator transfer format) ----------

test('migration export round-trips through the importer, 10 accounts per QR', () => {
  const accounts = [];
  for (let i = 0; i < 12; i++) accounts.push(acc(`Site ${i}`, SECRETS[i % SECRETS.length]));
  accounts.push(acc('Ünïcode Bank', SECRETS[1], { type: 'hotp', counter: 42, algorithm: 'SHA256', digits: 8 }));
  accounts.push(acc('Odd period', SECRETS[2], { period: 60 }));
  accounts.push(acc('Seven digits', SECRETS[3], { digits: 7 }));
  const { uris, unsupported } = buildMigrationUris(accounts);
  assert.equal(uris.length, 2);
  assert.deepEqual(names(unsupported), ['Odd period', 'Seven digits']);
  const back = [];
  uris.forEach((uri, i) => {
    const r = parseMigrationUri(uri);
    assert.deepEqual([r.batchIndex, r.batchSize], [i, 2]);
    assert.equal(r.skipped.length, 0);
    back.push(...r.accounts);
  });
  const expected = accounts.slice(0, 13);
  assert.equal(back.length, expected.length);
  for (const [i, a] of expected.entries()) {
    for (const k of ['type', 'issuer', 'label', 'secret', 'algorithm', 'digits', 'period', 'counter']) assert.equal(back[i][k], a[k], `${a.issuer} ${k}`);
  }
});

// ---------- sync engine against a fake Google Drive, with several fake computers ----------

function fakeChrome(drive) {
  const area = () => {
    const data = {};
    return {
      data,
      async get(keys) {
        const ks = keys == null ? Object.keys(data) : [].concat(keys);
        const out = {};
        for (const k of ks) if (k in data) out[k] = structuredClone(data[k]);
        return out;
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) data[k] = structuredClone(v);
      },
      async remove(keys) {
        for (const k of [].concat(keys)) delete data[k];
      },
      async clear() {
        for (const k of Object.keys(data)) delete data[k];
      },
    };
  };
  const device = {
    signedIn: true,
    authCalls: [],
    chrome: {
      runtime: {
        id: 'test',
        getManifest: () => ({ version: '1.1.0', oauth2: { client_id: 'test.apps.googleusercontent.com' } }),
        sendMessage: async () => { throw new Error('no service worker'); },
      },
      storage: { local: area(), session: area(), onChanged: { addListener() {} } },
      alarms: { create: async () => {}, clear: async () => true },
      identity: {
        getRedirectURL: () => 'https://testextensionid.chromiumapp.org/',
        // Google's web sign-in: answers on the redirect URL with the token in the fragment.
        launchWebAuthFlow: async ({ url, interactive }) => {
          const q = new URL(url).searchParams;
          device.authCalls.push({ interactive, prompt: q.get('prompt'), client: q.get('client_id'), type: q.get('response_type') });
          if (!device.signedIn) throw new Error('User interaction required.');
          return `${q.get('redirect_uri')}#access_token=${drive.token}&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(q.get('scope'))}&state=${q.get('state')}`;
        },
      },
    },
  };
  return device;
}

test('two computers sync through Google Drive', async () => {
  const drive = createFakeDrive();
  globalThis.fetch = drive.fetch;
  const vault = await import('../extension/lib/vault.js');
  const sync = await import('../extension/lib/sync.js');
  const A = fakeChrome(drive);
  const B = fakeChrome(drive);
  const C = fakeChrome(drive);
  const use = (d) => (globalThis.chrome = d.chrome);
  /** Do what the popup does: load, change the list, save. */
  const edit = async (d, key, fn) => {
    use(d);
    const list = await vault.loadAccounts(key);
    return vault.saveAccounts(key, fn(list));
  };

  // Computer A: vault with two accounts, turn sync on → uploads.
  use(A);
  let keyA = await vault.createVault('1111');
  await edit(A, keyA, () => [acc('GitHub', SECRETS[0]), acc('Google', SECRETS[1])]);
  assert.equal(await sync.connect(), 'uploaded');
  const uploaded = drive.content();
  assert.equal(uploaded.format, 'keyfort-sync');
  assert.ok(!JSON.stringify(uploaded).includes(SECRETS[0]), 'Drive only gets ciphertext');
  assert.equal((await sync.getState()).email, 'me@example.com');

  // Computer B: its own vault and PIN; connecting asks for A's PIN, then merges.
  use(B);
  let keyB = await vault.createVault('2222');
  await edit(B, keyB, () => [acc('Slack', SECRETS[2]), acc('GitHub', SECRETS[0])]);
  assert.equal(await sync.connect(), 'needs-pin');
  await assert.rejects(sync.joinWithPin(keyB, '9999'), /Wrong PIN/);
  ({ key: keyB } = await sync.joinWithPin(keyB, '1111'));
  assert.deepEqual(names(await vault.loadAccounts(keyB)).sort(), ['GitHub', 'Google', 'Slack']);
  await vault.lock();
  await vault.unlock('1111'); // B now uses A's PIN
  keyB = await vault.getUnlockedKey();

  use(A);
  assert.equal((await sync.syncNow()).status, 'ok');
  assert.deepEqual(names(await vault.loadAccounts(keyA)).sort(), ['GitHub', 'Google', 'Slack']);

  // Offline-style concurrent edits: A renames + deletes, B adds + reorders, then both sync.
  await edit(A, keyA, (l) => l.filter((a) => a.issuer !== 'Google').map((a) => (a.issuer === 'Slack' ? { ...a, issuer: 'Slack HQ' } : a)));
  await edit(B, keyB, (l) => [acc('Dropbox', SECRETS[3]), ...l.reverse()]);
  use(B);
  await sync.syncNow();
  use(A);
  await sync.syncNow();
  use(B);
  await sync.syncNow();
  use(A);
  const finalA = await vault.loadAccounts(keyA);
  use(B);
  const finalB = await vault.loadAccounts(keyB);
  assert.deepEqual(names(finalA), names(finalB));
  assert.deepEqual(names(finalA).sort(), ['Dropbox', 'GitHub', 'Slack HQ']);

  // A changes its PIN: Drive takes A's copy, B pauses until it gets the new PIN.
  use(A);
  keyA = await vault.changePin('1111', '3333');
  assert.equal((await sync.getState()).pendingRekey, true);
  await sync.syncNow();
  assert.equal((await sync.getState()).pendingRekey, false);
  await edit(B, keyB, (l) => [...l, acc('Offline add', SECRETS[4])]);
  use(B);
  assert.equal((await sync.syncNow()).status, 'needs-pin');
  ({ key: keyB } = await sync.joinWithPin(keyB, '3333'));
  use(A);
  await sync.syncNow();
  assert.ok(names(await vault.loadAccounts(keyA)).includes('Offline add'), "B's change made while paused reaches A");

  // Computer C: restore straight from Drive.
  use(C);
  const remote = await sync.findRemoteForRestore();
  await assert.rejects(sync.restoreFromRemote(remote, '1111'), /Wrong PIN/);
  const restored = await sync.restoreFromRemote(remote, '3333');
  assert.deepEqual(names(restored.accounts).sort(), ['Dropbox', 'GitHub', 'Offline add', 'Slack HQ']);
  assert.equal((await sync.getState()).enabled, true);

  // Failures are reported, not thrown.
  use(A);
  drive.offline = true;
  const offline = await sync.syncNow();
  assert.equal(offline.status, 'error');
  assert.match(offline.error, /internet/);
  drive.offline = false;
  // The hour-long token runs out (Drive answers 401): renewed silently, no window.
  A.authCalls.length = 0;
  drive.token = 'renewed-token';
  assert.equal((await sync.syncNow()).status, 'ok');
  assert.deepEqual(A.authCalls.map((c) => [c.interactive, c.prompt]), [[false, 'none']]);
  assert.deepEqual([A.authCalls[0].client, A.authCalls[0].type], ['test.apps.googleusercontent.com', 'token']);
  // Google session gone too: sync pauses and asks the user to sign in again.
  A.signedIn = false;
  drive.token = 'another-token';
  assert.equal((await sync.syncNow()).status, 'signed-out');
  A.signedIn = true;
  assert.equal((await sync.syncNow()).status, 'ok');

  // Locked: nothing happens.
  await vault.lock();
  const before = drive.requests.length;
  await sync.syncNow();
  assert.equal(drive.requests.length, before);

  // Disconnect and delete the Drive copy.
  await sync.disconnect({ deleteRemote: true });
  assert.equal(drive.files.size, 0);
  assert.equal(drive.revoked, true);
  assert.equal((await sync.getState()).enabled, false);
});

test('PIN vaults: wrong PINs slow down, old password vaults switch to a PIN', async () => {
  const vault = await import('../extension/lib/vault.js');
  const { sealWithPassword } = await import('../extension/lib/crypto.js');
  const device = fakeChrome(createFakeDrive());
  globalThis.chrome = device.chrome;

  await assert.rejects(vault.createVault('12ab'), /4 to 8 digits/);
  await vault.createVault('4321');
  assert.equal(await vault.usesPin(), true);
  await vault.lock();
  for (let i = 1; i <= 5; i++) await assert.rejects(vault.unlock('0000'), /^Error: Wrong PIN$/);
  await assert.rejects(vault.unlock('0000'), /Wrong PIN\. Try again in 30 seconds/);
  await assert.rejects(vault.unlock('4321'), /Too many wrong tries/, 'even the right PIN waits');
  assert.ok((await vault.pinWait()) > 25000);
  // Time passes: the right PIN works and the counter resets.
  const { pinLock } = await device.chrome.storage.local.get('pinLock');
  await device.chrome.storage.local.set({ pinLock: { ...pinLock, until: Date.now() - 1 } });
  assert.equal((await vault.unlock('4321')).needsPin, false);
  assert.deepEqual(await device.chrome.storage.local.get('pinLock'), {});

  // A vault from version 1.0 (password, no PIN): unlocks once with the password, then gets a PIN.
  await vault.resetVault();
  const account = acc('Legacy', SECRETS[0]);
  const { envelope } = await sealWithPassword('my old password', { accounts: [account] }, 1000);
  await device.chrome.storage.local.set({ vault: envelope });
  assert.equal(await vault.usesPin(), false);
  await assert.rejects(vault.unlock('nope'), /^Error: Wrong password$/);
  const opened = await vault.unlock('my old password');
  assert.equal(opened.needsPin, true);
  assert.deepEqual(names(opened.accounts), ['Legacy']);
  await vault.setPin(opened.key, '135790');
  assert.equal(await vault.usesPin(), true);
  await vault.lock();
  await assert.rejects(vault.unlock('my old password'), /Wrong PIN/);
  const reopened = await vault.unlock('135790');
  assert.deepEqual([reopened.needsPin, names(reopened.accounts)], [false, ['Legacy']]);
  const newKey = await vault.changePin('135790', '2468');
  assert.ok(newKey);
  await vault.lock();
  assert.deepEqual(names((await vault.unlock('2468')).accounts), ['Legacy']);
});

test('browsers without chrome.identity (Brave) sign in through a tab', async () => {
  const vault = await import('../extension/lib/vault.js');
  const sync = await import('../extension/lib/sync.js');
  const drive = await import('../extension/lib/drive.js');
  const fakeDrive = createFakeDrive();
  globalThis.fetch = fakeDrive.fetch;
  const brave = fakeChrome(fakeDrive);
  delete brave.chrome.identity;
  brave.chrome.runtime.id = 'hafdedhofmdejpocnikidjkfalldjmna';
  const listeners = { updated: [], removed: [] };
  const tabs = [];
  let granted = false;
  let userClosesTab = false;
  brave.chrome.permissions = {
    contains: async ({ origins }) => granted && origins[0] === 'https://hafdedhofmdejpocnikidjkfalldjmna.chromiumapp.org/*',
    request: async () => (granted = true),
    remove: async () => !(granted = false),
  };
  brave.chrome.tabs = {
    onUpdated: { addListener: (f) => listeners.updated.push(f), removeListener: (f) => (listeners.updated = listeners.updated.filter((g) => g !== f)) },
    onRemoved: { addListener: (f) => listeners.removed.push(f), removeListener: (f) => (listeners.removed = listeners.removed.filter((g) => g !== f)) },
    remove: async (id) => { tabs.find((t) => t.id === id).open = false; },
    create: async ({ url, active }) => {
      const tab = { id: tabs.length + 1, url, active, open: true };
      tabs.push(tab);
      const q = new URL(url).searchParams;
      setTimeout(() => {
        if (userClosesTab) return listeners.removed.forEach((f) => f(tab.id));
        // Google redirects to the (non-existent) chromiumapp.org address; the browser reports the URL.
        const at = `${q.get('redirect_uri')}#access_token=${fakeDrive.token}&expires_in=3599&scope=${encodeURIComponent(q.get('scope'))}&state=${q.get('state')}`;
        listeners.updated.forEach((f) => f(tab.id, { url: at }, { ...tab, url: at }));
      }, 5);
      return tab;
    },
  };
  globalThis.chrome = brave.chrome;

  assert.equal(await drive.needsTabPermission(), true);
  await assert.rejects(drive.getToken(true), /needs your permission/);
  await drive.requestTabPermission();
  assert.equal(await drive.needsTabPermission(), false);

  const key = await vault.createVault('1357');
  await vault.saveAccounts(key, [acc('Brave', SECRETS[0])]);
  assert.equal(await sync.connect(), 'uploaded');
  const signIn = tabs[0];
  assert.equal(new URL(signIn.url).searchParams.get('redirect_uri'), 'https://hafdedhofmdejpocnikidjkfalldjmna.chromiumapp.org/');
  assert.deepEqual([signIn.active, signIn.open], [true, false], 'visible sign-in tab, closed afterwards');
  assert.equal(listeners.updated.length + listeners.removed.length, 0, 'listeners cleaned up');

  // Token runs out: renewed in a background tab with prompt=none.
  fakeDrive.token = 'renewed';
  assert.equal((await sync.syncNow()).status, 'ok');
  const renew = tabs.at(-1);
  assert.deepEqual([renew.active, renew.open, new URL(renew.url).searchParams.get('prompt')], [false, false, 'none']);

  // Closing the sign-in tab cancels.
  userClosesTab = true;
  await assert.rejects(drive.getToken(true), /cancelled/);
  userClosesTab = false;

  await sync.disconnect();
  assert.equal(granted, false, 'disconnect gives the permission back');
});
