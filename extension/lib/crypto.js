// Password-based encryption: PBKDF2-SHA256 -> AES-256-GCM. No chrome.* APIs here (unit-testable).
export const DEFAULT_ITERATIONS = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToB64(bytes) {
  let bin = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) bin += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function deriveKey(password, salt, iterations = DEFAULT_ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

export async function exportKey(key) {
  return bytesToB64(await crypto.subtle.exportKey('raw', key));
}

export async function importKey(b64) {
  return crypto.subtle.importKey('raw', b64ToBytes(b64), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
}

export async function encryptJson(key, value) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)));
  return { iv: bytesToB64(iv), ct: bytesToB64(ct) };
}

/** Throws if the key is wrong or the data was tampered with. */
export async function decryptJson(key, { iv, ct }) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(iv) }, key, b64ToBytes(ct));
  return JSON.parse(dec.decode(pt));
}

/** Build a complete, self-describing encrypted envelope (used for the vault and for backups). */
export async function sealWithPassword(password, value, iterations = DEFAULT_ITERATIONS) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, iterations);
  const { iv, ct } = await encryptJson(key, value);
  return {
    envelope: { v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: bytesToB64(salt) }, iv, ct },
    key,
  };
}

/** Returns { value, key }. Throws "Wrong password" on failure. */
export async function openWithPassword(password, envelope) {
  if (!envelope || envelope.v !== 1 || !envelope.kdf) throw new Error('Unrecognised encrypted data');
  const key = await deriveKey(password, b64ToBytes(envelope.kdf.salt), envelope.kdf.iterations);
  try {
    return { value: await decryptJson(key, envelope), key };
  } catch {
    throw new Error('Wrong password');
  }
}
