// Encrypted vault stored in chrome.storage.local. The derived AES key is kept only in
// chrome.storage.session (memory-only, cleared when the browser closes) while unlocked.
import * as c from './crypto.js';

const local = chrome.storage.local;
const session = chrome.storage.session;
const ALARM = 'autolock';
// Kept from the extension's original name so older backups still restore.
export const BACKUP_FORMAT = 'otp-vault-backup';

const DEFAULT_SETTINGS = { autoLockMinutes: 15 };

// Ciphertexts written by this page, so storage.onChanged can tell our own writes from other tabs'.
const ownWrites = new Set();
export function isOwnWrite(envelope) {
  return Boolean(envelope && ownWrites.has(envelope.ct));
}
async function writeVault(envelope) {
  ownWrites.add(envelope.ct);
  await local.set({ vault: envelope });
}

export async function getSettings() {
  const { settings } = await local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function saveSettings(patch) {
  const settings = { ...(await getSettings()), ...patch };
  await local.set({ settings });
  return settings;
}

export async function hasVault() {
  const { vault } = await local.get('vault');
  return Boolean(vault);
}

async function rememberKey(key) {
  await session.set({ vaultKey: await c.exportKey(key) });
  await touch();
}

/** Record activity and (re)arm the auto-lock timer. */
export async function touch() {
  const { autoLockMinutes } = await getSettings();
  await session.set({ lastActivity: Date.now() });
  if (autoLockMinutes > 0) await chrome.alarms.create(ALARM, { delayInMinutes: autoLockMinutes });
  else await chrome.alarms.clear(ALARM);
}

export async function lock() {
  await session.remove(['vaultKey', 'lastActivity']);
  await chrome.alarms.clear(ALARM);
}

/** Returns the AES key if the vault is unlocked and the session hasn't expired, otherwise null. */
export async function getUnlockedKey() {
  const { vaultKey, lastActivity } = await session.get(['vaultKey', 'lastActivity']);
  if (!vaultKey) return null;
  const { autoLockMinutes } = await getSettings();
  if (autoLockMinutes > 0 && Date.now() - (lastActivity || 0) > autoLockMinutes * 60000) {
    await lock();
    return null;
  }
  return c.importKey(vaultKey);
}

export async function createVault(password) {
  const { envelope, key } = await c.sealWithPassword(password, { accounts: [] });
  await writeVault(envelope);
  await rememberKey(key);
  return key;
}

export async function unlock(password) {
  const { vault } = await local.get('vault');
  const { value, key } = await c.openWithPassword(password, vault);
  await rememberKey(key);
  return { key, accounts: value.accounts || [] };
}

export async function loadAccounts(key) {
  const { vault } = await local.get('vault');
  const value = await c.decryptJson(key, vault);
  return value.accounts || [];
}

export async function saveAccounts(key, accounts) {
  const { vault } = await local.get('vault');
  const { iv, ct } = await c.encryptJson(key, { accounts });
  await writeVault({ ...vault, iv, ct });
}

export async function changePassword(oldPassword, newPassword) {
  const { vault } = await local.get('vault');
  const { value } = await c.openWithPassword(oldPassword, vault);
  const { envelope, key } = await c.sealWithPassword(newPassword, value);
  await writeVault(envelope);
  await rememberKey(key);
  return key;
}

/** Permanently erase all accounts and settings. */
export async function resetVault() {
  await lock();
  await local.clear();
}

export async function createBackup(password, accounts) {
  const { envelope } = await c.sealWithPassword(password, { accounts });
  return { format: BACKUP_FORMAT, version: 1, createdAt: new Date().toISOString(), envelope };
}

export async function readBackup(password, backup) {
  if (!backup || backup.format !== BACKUP_FORMAT) throw new Error('This file is not a Keyfort backup');
  const { value } = await c.openWithPassword(password, backup.envelope);
  return value.accounts || [];
}
