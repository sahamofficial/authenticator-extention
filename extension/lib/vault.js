// Encrypted vault stored in chrome.storage.local. The derived AES key is kept only in
// chrome.storage.session (memory-only, cleared when the browser closes) while unlocked.
//
// The vault is unlocked with a numeric PIN (envelope.auth = 'pin'). Vaults made before PINs used a
// password; they still unlock with it once, and then the user must choose a PIN (see setPin).
import * as c from './crypto.js';
import { withLock } from './lock.js';
import { applyLocalChanges, mergePayloads, normalizePayload, samePayload } from './syncmodel.js';

// Looked up on each use so tests can swap the chrome object.
const local = () => chrome.storage.local;
const session = () => chrome.storage.session;
const ALARM = 'autolock';
const LOCK = 'keyfort-vault';
export const BACKUP_FORMAT = 'keyfort-backup';
// Backups made before the rename to Keyfort carry the old format name; still accept them.
const LEGACY_BACKUP_FORMATS = ['otp-vault-backup'];
export function isBackup(data) {
  return Boolean(data) && (data.format === BACKUP_FORMAT || LEGACY_BACKUP_FORMATS.includes(data.format));
}

const DEFAULT_SETTINGS = { autoLockMinutes: 15 };

export const PIN_PATTERN = /^\d{4,8}$/;

// Wrong-PIN slowdown: after FREE_ATTEMPTS misses, each further miss locks entry for 30 s, doubling up
// to an hour. This stops guessing at the keyboard. It cannot stop someone who copies the encrypted
// data and guesses offline; only the PIN's length does that.
const FREE_ATTEMPTS = 5;
const FIRST_DELAY = 30000;
const MAX_DELAY = 3600000;

function formatWait(ms) {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

/** Milliseconds until another PIN may be tried (0 = now). */
export async function pinWait() {
  const { pinLock } = await local().get('pinLock');
  return Math.max(0, (pinLock?.until || 0) - Date.now());
}

/** Run a PIN check, counting misses. Throws 'Wrong PIN' (or a wait message) on failure. */
async function guarded(fn, what = 'PIN') {
  const wait = await pinWait();
  if (wait) throw new Error(`Too many wrong tries. Try again in ${formatWait(wait)}.`);
  try {
    const result = await fn();
    await local().remove('pinLock');
    return result;
  } catch (err) {
    if (err.message !== 'Wrong password') throw err;
    const { pinLock } = await local().get('pinLock');
    const fails = (pinLock?.fails || 0) + 1;
    const over = fails - FREE_ATTEMPTS;
    const delay = over > 0 ? Math.min(MAX_DELAY, FIRST_DELAY * 2 ** (over - 1)) : 0;
    await local().set({ pinLock: { fails, until: delay ? Date.now() + delay : 0 } });
    throw new Error(delay ? `Wrong ${what}. Try again in ${formatWait(delay)}.` : `Wrong ${what}`);
  }
}

async function sealWithPin(pin, value) {
  if (!PIN_PATTERN.test(pin)) throw new Error('The PIN must be 4 to 8 digits');
  const { envelope, key } = await c.sealWithPassword(pin, value);
  return { envelope: { ...envelope, auth: 'pin' }, key };
}

// What this page last loaded or saved, so a save can tell what the user changed (see saveAccounts).
let base = normalizePayload(null);
function setBase(payload) {
  base = structuredClone(normalizePayload(payload));
  return structuredClone(base.accounts);
}

// Ciphertexts written by this page, so storage.onChanged can tell our own writes from other tabs'.
const ownWrites = new Set();
export function isOwnWrite(envelope) {
  return Boolean(envelope && ownWrites.has(envelope.ct));
}
async function writeVault(envelope) {
  ownWrites.add(envelope.ct);
  await local().set({ vault: envelope });
}

export async function getEnvelope() {
  const { vault } = await local().get('vault');
  return vault || null;
}

export function sameKdf(a, b) {
  return Boolean(a?.kdf && b?.kdf) && a.kdf.salt === b.kdf.salt && a.kdf.iterations === b.kdf.iterations;
}

export async function getSettings() {
  const { settings } = await local().get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function saveSettings(patch) {
  const settings = { ...(await getSettings()), ...patch };
  await local().set({ settings });
  return settings;
}

export async function hasVault() {
  return Boolean(await getEnvelope());
}

/** False for a vault from before PINs, which still opens with its old password. */
export async function usesPin() {
  return (await getEnvelope())?.auth === 'pin';
}

async function rememberKey(key) {
  await session().set({ vaultKey: await c.exportKey(key) });
  await touch();
}

/** Record activity and (re)arm the auto-lock timer. */
export async function touch() {
  const { autoLockMinutes } = await getSettings();
  await session().set({ lastActivity: Date.now() });
  if (autoLockMinutes > 0) await chrome.alarms.create(ALARM, { delayInMinutes: autoLockMinutes });
  else await chrome.alarms.clear(ALARM);
}

export async function lock() {
  await session().remove(['vaultKey', 'lastActivity']);
  await chrome.alarms.clear(ALARM);
}

/** Returns the AES key if the vault is unlocked and the session hasn't expired, otherwise null. */
export async function getUnlockedKey() {
  const { vaultKey, lastActivity } = await session().get(['vaultKey', 'lastActivity']);
  if (!vaultKey) return null;
  const { autoLockMinutes } = await getSettings();
  if (autoLockMinutes > 0 && Date.now() - (lastActivity || 0) > autoLockMinutes * 60000) {
    await lock();
    return null;
  }
  return c.importKey(vaultKey);
}

/** The decrypted vault contents. Throws if the key no longer fits (password changed elsewhere). */
export async function readPayload(key) {
  return normalizePayload(await c.decryptJson(key, await getEnvelope()));
}

async function writePayload(key, payload) {
  const vault = await getEnvelope();
  const { iv, ct } = await c.encryptJson(key, normalizePayload(payload));
  await writeVault({ ...vault, iv, ct });
}

export async function createVault(pin) {
  const { envelope, key } = await sealWithPin(pin, normalizePayload(null));
  await writeVault(envelope);
  await rememberKey(key);
  setBase(null);
  return key;
}

/** Start this computer's vault from an encrypted copy (e.g. the one in Google Drive). */
export async function createVaultFromEnvelope(envelope, pin) {
  const { value, key } = await guarded(() => c.openWithPassword(pin, envelope));
  await writeVault(envelope);
  await rememberKey(key);
  return { key, accounts: setBase(value) };
}

/** Unlock with the PIN (or, for a vault from before PINs, its password: then needsPin is true). */
export async function unlock(secret) {
  const vault = await getEnvelope();
  const needsPin = vault?.auth !== 'pin';
  const { value, key } = await guarded(() => c.openWithPassword(secret, vault), needsPin ? 'password' : 'PIN');
  await rememberKey(key);
  return { key, accounts: setBase(value), needsPin };
}

export async function loadAccounts(key) {
  return setBase(await readPayload(key));
}

/**
 * Save the page's account list. Only what changed since this page last loaded or saved is applied,
 * on top of what is stored now, so nothing a sync or another window added in between is lost.
 * Returns the stored list, which may include such changes.
 */
export async function saveAccounts(key, accounts) {
  return withLock(LOCK, async () => {
    const current = await readPayload(key);
    const next = applyLocalChanges(current, base, accounts);
    if (!samePayload(current, next)) await writePayload(key, next);
    return setBase(next);
  });
}

/** Merge another copy into the stored vault (same key). Returns the merged payload. */
export async function mergeIntoLocal(key, other) {
  return withLock(LOCK, async () => {
    const current = await readPayload(key);
    const merged = mergePayloads(current, other);
    if (!samePayload(current, merged)) await writePayload(key, merged);
    return merged;
  });
}

/**
 * Switch this computer to another copy's password: merge that copy in and re-encrypt with its key
 * and key-derivation settings, so one key fits both. `currentKey` opens the vault stored now.
 */
export async function adoptEnvelope(currentKey, envelope, pin) {
  const { value, key } = await guarded(() => c.openWithPassword(pin, envelope));
  return withLock(LOCK, async () => {
    const merged = mergePayloads(await readPayload(currentKey), value);
    const { iv, ct } = await c.encryptJson(key, merged);
    await writeVault({ v: 1, kdf: envelope.kdf, iv, ct, auth: envelope.auth || 'pin' });
    await rememberKey(key);
    setBase(merged);
    return { key, accounts: structuredClone(merged.accounts) };
  });
}

async function rekey(value, newPin) {
  const { envelope, key } = await sealWithPin(newPin, value);
  await writeVault(envelope);
  await rememberKey(key);
  // With sync on, the copy in Drive still uses the old PIN; the next sync replaces it.
  const { sync } = await local().get('sync');
  if (sync?.enabled) await local().set({ sync: { ...sync, pendingRekey: true } });
  return key;
}

export async function changePin(oldPin, newPin) {
  return withLock(LOCK, async () => {
    const current = await getEnvelope();
    const { value } = await guarded(() => c.openWithPassword(oldPin, current));
    return rekey(value, newPin);
  });
}

/** Switch an unlocked vault from before PINs over to a PIN. Returns the new key. */
export async function setPin(currentKey, newPin) {
  return withLock(LOCK, async () => rekey(await readPayload(currentKey), newPin));
}

/** Permanently erase all accounts and settings. */
export async function resetVault() {
  await lock();
  await local().clear();
  setBase(null);
}

export async function createBackup(password, accounts) {
  const { envelope } = await c.sealWithPassword(password, { accounts });
  return { format: BACKUP_FORMAT, version: 1, createdAt: new Date().toISOString(), envelope };
}

export async function readBackup(password, backup) {
  if (!isBackup(backup)) throw new Error('This file is not a Keyfort backup');
  const { value } = await c.openWithPassword(password, backup.envelope);
  return value.accounts || [];
}
