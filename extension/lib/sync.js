// Google Drive sync. The Drive copy is the same encrypted envelope as the local vault (same PIN,
// same key-derivation salt), so Google only ever stores ciphertext and one key opens both.
//
// A sync: download the Drive copy, merge it into the local vault (per-account, newest change wins),
// and upload the result if Drive was missing anything. Runs in the service worker after each change
// and when the popup opens, and in the popup for the steps that need the user (sign-in, PIN).
import * as vault from './vault.js';
import * as drive from './drive.js';
import { withLock } from './lock.js';
import { decryptJson } from './crypto.js';
import { normalizePayload, samePayload } from './syncmodel.js';

export const SYNC_FORMAT = 'keyfort-sync';
const LOCK = 'keyfort-sync';
const local = () => chrome.storage.local;

export async function getState() {
  const { sync } = await local().get('sync');
  return sync || { enabled: false };
}

async function patchState(patch) {
  const sync = { ...(await getState()), ...patch };
  await local().set({ sync });
  return sync;
}

function wrap(envelope) {
  return { format: SYNC_FORMAT, version: 1, savedAt: new Date().toISOString(), envelope };
}

async function fetchRemote() {
  const id = await drive.findFile();
  if (!id) return null;
  const data = await drive.download(id);
  if (data?.format !== SYNC_FORMAT || !data.envelope?.kdf) throw new Error('The Keyfort file in Google Drive is not readable.');
  return { id, envelope: data.envelope };
}

async function upload(id, envelope) {
  if (id) await drive.update(id, wrap(envelope));
  else await drive.create(wrap(envelope));
}

/** Sync now if sync is on and the vault is unlocked. Returns the sync state afterwards. */
export function syncNow() {
  return withLock(LOCK, async () => {
    let state = await getState();
    if (!state.enabled) return state;
    const key = await vault.getUnlockedKey();
    if (!key) return state;
    try {
      const remote = await fetchRemote();
      const localEnvelope = await vault.getEnvelope();
      if (!remote || state.pendingRekey) {
        // First upload, or this computer changed the PIN: Drive takes this computer's copy.
        // Other computers then ask for the new PIN and merge their own changes back in.
        await upload(remote?.id, localEnvelope);
      } else if (!vault.sameKdf(remote.envelope, localEnvelope)) {
        return await patchState({ status: 'needs-pin', error: '' });
      } else {
        let remotePayload;
        try {
          remotePayload = normalizePayload(await decryptJson(key, remote.envelope));
        } catch {
          return await patchState({ status: 'needs-pin', error: '' });
        }
        const merged = await vault.mergeIntoLocal(key, remotePayload);
        if (!samePayload(merged, remotePayload)) await upload(remote.id, await vault.getEnvelope());
      }
      state = await patchState({ status: 'ok', error: '', pendingRekey: false, lastSync: Date.now() });
    } catch (err) {
      state = await patchState({ status: err instanceof drive.AuthError ? 'signed-out' : 'error', error: err.message });
    }
    return state;
  });
}

// A burst of saves asks for many syncs; run one, then at most one more for anything that came later.
let running = null;
let again = false;
export function syncSoon() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let state;
    try {
      do {
        again = false;
        state = await syncNow();
      } while (again);
    } finally {
      running = null;
    }
    return state;
  })();
  return running;
}

/** Ask the service worker to sync (it keeps running if the popup closes). Falls back to syncing here. */
export async function requestSync() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'keyfort-sync' });
    if (state) return state;
  } catch {
    /* no service worker listening (e.g. tests) */
  }
  return syncSoon();
}

/** Sign in (shows Google's window) and return the Google account. */
export async function signIn() {
  await drive.getToken(true);
  return drive.getUser();
}

/**
 * Turn sync on for an unlocked vault. Returns 'uploaded' when Drive had no Keyfort data yet,
 * 'merged' when Drive's copy uses the same PIN setup, or 'needs-pin' when the user
 * must enter the PIN of the copy in Drive (then call joinWithPin).
 */
export async function connect() {
  const user = await signIn();
  const remote = await fetchRemote();
  const needsPin = remote && !vault.sameKdf(remote.envelope, await vault.getEnvelope());
  await patchState({ enabled: !needsPin, email: user.email, status: needsPin ? 'needs-pin' : 'syncing', error: '', pendingRekey: false });
  if (needsPin) return 'needs-pin';
  const state = await syncNow();
  if (state.status !== 'ok') throw new Error(state.error || 'Sync failed');
  return remote ? 'merged' : 'uploaded';
}

/**
 * Merge Drive's copy into this computer's vault using Drive's PIN; afterwards this computer's
 * PIN is that PIN too. Returns { key, accounts } for the page.
 */
export async function joinWithPin(currentKey, pin) {
  const remote = await fetchRemote();
  if (!remote) {
    await patchState({ enabled: true, pendingRekey: true });
    await syncNow();
    return null;
  }
  const result = await vault.adoptEnvelope(currentKey, remote.envelope, pin);
  await patchState({ enabled: true, status: 'syncing', error: '', pendingRekey: false });
  await syncNow();
  return result;
}

/** Overwrite the copy in Drive with this computer's vault (used when its PIN is forgotten). */
export async function replaceRemote() {
  await patchState({ enabled: true, pendingRekey: true, status: 'syncing', error: '' });
  const state = await syncNow();
  if (state.status !== 'ok') throw new Error(state.error || 'Sync failed');
}

/** For a new computer: sign in and fetch the encrypted copy from Drive (null if there is none). */
export async function findRemoteForRestore() {
  const user = await signIn();
  const remote = await fetchRemote();
  return remote && { ...remote, email: user.email };
}

/** Create this computer's vault from Drive's copy and turn sync on. */
export async function restoreFromRemote(remote, pin) {
  const result = await vault.createVaultFromEnvelope(remote.envelope, pin);
  await patchState({ enabled: true, email: remote.email, status: 'ok', error: '', pendingRekey: false, lastSync: Date.now() });
  return result;
}

export async function disconnect({ deleteRemote = false } = {}) {
  if (deleteRemote) {
    const id = await drive.findFile();
    if (id) await drive.remove(id);
  }
  await local().remove('sync');
  await drive.signOut();
}
