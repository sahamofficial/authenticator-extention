// Decoder for Google Authenticator "Transfer accounts" QR codes
// (otpauth-migration://offline?data=<base64 protobuf>).
//
// message MigrationPayload {
//   repeated OtpParameters otp_parameters = 1;
//   int32 version = 2; int32 batch_size = 3; int32 batch_index = 4; int32 batch_id = 5;
// }
// message OtpParameters {
//   bytes secret = 1; string name = 2; string issuer = 3;
//   Algorithm algorithm = 4;  // 1 SHA1, 2 SHA256, 3 SHA512, 4 MD5
//   DigitCount digits = 5;    // 1 SIX, 2 EIGHT
//   OtpType type = 6;         // 1 HOTP, 2 TOTP
//   int64 counter = 7;
// }
import { base32Encode, base32Decode } from './base32.js';
import { makeAccount } from './otpauth.js';

const ALGORITHMS = { 0: 'SHA1', 1: 'SHA1', 2: 'SHA256', 3: 'SHA512' };
const DIGITS = { 0: 6, 1: 6, 2: 8 };
const TYPES = { 0: 'totp', 1: 'hotp', 2: 'totp' };

function readVarint(buf, pos) {
  let result = 0;
  let mult = 1;
  let byte;
  do {
    if (pos >= buf.length) throw new Error('Truncated data');
    byte = buf[pos++];
    result += (byte & 0x7f) * mult;
    mult *= 128;
  } while (byte & 0x80);
  return [result, pos];
}

function* readFields(buf) {
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      let value;
      [value, pos] = readVarint(buf, pos);
      yield { field, value };
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      if (pos + len > buf.length) throw new Error('Truncated data');
      yield { field, value: buf.subarray(pos, pos + len) };
      pos += len;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error('Unsupported data format');
    }
  }
}

function base64ToBytes(b64) {
  let s = b64.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isMigrationUri(text) {
  return /^otpauth-migration:\/\//i.test(String(text).trim());
}

/**
 * @returns {{accounts: object[], skipped: string[], batchIndex: number, batchSize: number}}
 */
export function parseMigrationUri(uri) {
  const m = /[?&]data=([^&#]+)/.exec(String(uri).trim());
  if (!isMigrationUri(uri) || !m) throw new Error('Not a valid Google Authenticator export link');
  let bytes;
  try {
    bytes = base64ToBytes(decodeURIComponent(m[1]));
  } catch {
    throw new Error('The export data is corrupted');
  }
  const accounts = [];
  const skipped = [];
  let batchIndex = 0;
  let batchSize = 1;
  const decoder = new TextDecoder();

  for (const { field, value } of readFields(bytes)) {
    if (field === 3) batchSize = value || 1;
    else if (field === 4) batchIndex = value;
    else if (field === 1) {
      const p = { secret: null, name: '', issuer: '', algorithm: 0, digits: 0, type: 0, counter: 0 };
      for (const f of readFields(value)) {
        if (f.field === 1) p.secret = f.value;
        else if (f.field === 2) p.name = decoder.decode(f.value);
        else if (f.field === 3) p.issuer = decoder.decode(f.value);
        else if (f.field === 4) p.algorithm = f.value;
        else if (f.field === 5) p.digits = f.value;
        else if (f.field === 6) p.type = f.value;
        else if (f.field === 7) p.counter = f.value;
      }
      let label = p.name;
      if (p.issuer && label.startsWith(`${p.issuer}:`)) label = label.slice(p.issuer.length + 1).trim();
      const display = p.issuer || label || 'Unnamed account';
      if (!(p.algorithm in ALGORITHMS)) {
        skipped.push(`${display} (MD5 is not supported)`);
        continue;
      }
      try {
        accounts.push(
          makeAccount({
            type: TYPES[p.type] || 'totp',
            issuer: p.issuer,
            label,
            secret: base32Encode(p.secret || []),
            algorithm: ALGORITHMS[p.algorithm],
            digits: DIGITS[p.digits] || 6,
            period: 30,
            counter: p.counter,
          }),
        );
      } catch (err) {
        skipped.push(`${display} (${err.message})`);
      }
    }
  }
  return { accounts, skipped, batchIndex, batchSize };
}

// ---------- encoder (export to Google Authenticator and compatible apps) ----------

const ALGORITHM_CODES = { SHA1: 1, SHA256: 2, SHA512: 3 };
const DIGIT_CODES = { 6: 1, 8: 2 };
const utf8 = new TextEncoder();

function varint(n) {
  const out = [];
  while (n > 127) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const fieldVarint = (field, value) => [...varint(field * 8), ...varint(value)];
const fieldBytes = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];

/** The transfer format has no period field and only 6 or 8 digits. */
export function fitsMigration(acc) {
  return acc.digits in DIGIT_CODES && (acc.type === 'hotp' || acc.period === 30);
}

function encodeParams(acc) {
  const name = acc.issuer && acc.label ? `${acc.issuer}:${acc.label}` : acc.label || acc.issuer;
  const out = [
    ...fieldBytes(1, [...base32Decode(acc.secret)]),
    ...fieldBytes(2, [...utf8.encode(name)]),
    ...fieldBytes(3, [...utf8.encode(acc.issuer || '')]),
    ...fieldVarint(4, ALGORITHM_CODES[acc.algorithm]),
    ...fieldVarint(5, DIGIT_CODES[acc.digits]),
    ...fieldVarint(6, acc.type === 'hotp' ? 1 : 2),
  ];
  if (acc.type === 'hotp') out.push(...fieldVarint(7, acc.counter));
  return out;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Build otpauth-migration:// links, `perBatch` accounts per link (one QR code each).
 * @returns {{uris: string[], unsupported: object[]}} accounts the format can't hold are returned separately.
 */
export function buildMigrationUris(accounts, perBatch = 10) {
  const supported = accounts.filter(fitsMigration);
  const unsupported = accounts.filter((a) => !fitsMigration(a));
  const batches = [];
  for (let i = 0; i < supported.length; i += perBatch) batches.push(supported.slice(i, i + perBatch));
  const batchId = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
  const uris = batches.map((batch, index) => {
    const bytes = [
      ...batch.flatMap((acc) => fieldBytes(1, encodeParams(acc))),
      ...fieldVarint(2, 1),
      ...fieldVarint(3, batches.length),
      ...fieldVarint(4, index),
      ...fieldVarint(5, batchId),
    ];
    return `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(bytes))}`;
  });
  return { uris, unsupported };
}
