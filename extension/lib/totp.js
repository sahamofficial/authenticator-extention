// HOTP (RFC 4226) and TOTP (RFC 6238) using the Web Crypto API.
import { base32Decode } from './base32.js';

const HASHES = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' };
const keyCache = new Map();

async function hmacKey(secretBytes, algorithm) {
  const hash = HASHES[algorithm];
  if (!hash) throw new Error(`Unsupported algorithm: ${algorithm}`);
  return crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash }, false, ['sign']);
}

async function cachedKey(secret, algorithm) {
  const id = `${algorithm}:${secret}`;
  let key = keyCache.get(id);
  if (!key) {
    key = await hmacKey(base32Decode(secret), algorithm);
    keyCache.set(id, key);
  }
  return key;
}

export function clearKeyCache() {
  keyCache.clear();
}

async function generate(key, counter, digits) {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** HOTP from raw secret bytes. */
export async function hotpFromBytes(secretBytes, counter, { algorithm = 'SHA1', digits = 6 } = {}) {
  return generate(await hmacKey(secretBytes, algorithm), counter, digits);
}

/** TOTP from raw secret bytes. `time` is in milliseconds. */
export async function totpFromBytes(secretBytes, { algorithm = 'SHA1', digits = 6, period = 30, time = Date.now() } = {}) {
  return hotpFromBytes(secretBytes, Math.floor(time / 1000 / period), { algorithm, digits });
}

/** Current code for a stored account (base32 secret). */
export async function codeForAccount(account, time = Date.now()) {
  const key = await cachedKey(account.secret, account.algorithm);
  const counter = account.type === 'hotp' ? account.counter : Math.floor(time / 1000 / account.period);
  return generate(key, counter, account.digits);
}

export function secondsRemaining(period, time = Date.now()) {
  return period - (Math.floor(time / 1000) % period);
}
