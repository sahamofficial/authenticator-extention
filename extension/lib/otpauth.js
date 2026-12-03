// Parse and build otpauth:// links (Key URI format used by Google Authenticator & others).
import { base32Decode, normalizeSecret } from './base32.js';

const ALGORITHMS = ['SHA1', 'SHA256', 'SHA512'];

export function normalizeAlgorithm(value) {
  const alg = String(value || 'SHA1').toUpperCase().replace(/-/g, '');
  if (!ALGORITHMS.includes(alg)) throw new Error(`Unsupported algorithm: ${value}`);
  return alg;
}

function newId() {
  return crypto.randomUUID();
}

/**
 * Validate and normalise an account object. Throws on invalid input.
 * Returned shape: { id, type, issuer, label, secret, algorithm, digits, period, counter }
 */
export function makeAccount({ type = 'totp', issuer = '', label = '', secret, algorithm, digits, period, counter } = {}) {
  type = String(type).toLowerCase();
  if (type !== 'totp' && type !== 'hotp') throw new Error(`Unsupported OTP type: ${type}`);
  const cleanSecret = normalizeSecret(secret);
  base32Decode(cleanSecret); // throws if invalid
  const d = digits === undefined || digits === '' ? 6 : Number(digits);
  if (!Number.isInteger(d) || d < 6 || d > 8) throw new Error('Digits must be 6, 7 or 8');
  const p = period === undefined || period === '' ? 30 : Number(period);
  if (!Number.isInteger(p) || p < 1 || p > 3600) throw new Error('Period must be between 1 and 3600 seconds');
  const c = counter === undefined || counter === '' ? 0 : Number(counter);
  if (!Number.isSafeInteger(c) || c < 0) throw new Error('Counter must be a positive whole number');
  issuer = String(issuer || '').trim();
  label = String(label || '').trim();
  if (!issuer && !label) throw new Error('Enter an issuer or an account name');
  return {
    id: newId(),
    type,
    issuer,
    label,
    secret: cleanSecret,
    algorithm: normalizeAlgorithm(algorithm),
    digits: d,
    period: p,
    counter: c,
  };
}

export function parseOtpauthUri(uri) {
  const m = /^otpauth:\/\/(totp|hotp)\/([^?#]*)(?:\?([^#]*))?/i.exec(String(uri).trim());
  if (!m) throw new Error('Not a valid otpauth:// link');
  const type = m[1].toLowerCase();
  let rawLabel;
  try {
    rawLabel = decodeURIComponent(m[2]);
  } catch {
    rawLabel = m[2];
  }
  const params = new URLSearchParams(m[3] || '');
  let issuer = params.get('issuer') || '';
  let label = rawLabel;
  const colon = rawLabel.indexOf(':');
  if (issuer && rawLabel.startsWith(`${issuer}:`)) {
    label = rawLabel.slice(issuer.length + 1).trim();
  } else if (colon !== -1) {
    const labelIssuer = rawLabel.slice(0, colon).trim();
    label = rawLabel.slice(colon + 1).trim();
    if (!issuer) issuer = labelIssuer;
  }
  if (!params.get('secret')) throw new Error('The link has no secret');
  return makeAccount({
    type,
    issuer,
    label,
    secret: params.get('secret'),
    algorithm: params.get('algorithm') || undefined,
    digits: params.get('digits') || undefined,
    period: params.get('period') || undefined,
    counter: params.get('counter') || undefined,
  });
}

export function buildOtpauthUri(account) {
  // The label prefix can't hold a colon; the issuer parameter carries it in that case.
  const name = account.issuer && !account.issuer.includes(':') ? `${account.issuer}:${account.label}` : account.label;
  const params = new URLSearchParams({ secret: account.secret });
  if (account.issuer) params.set('issuer', account.issuer);
  params.set('algorithm', account.algorithm);
  params.set('digits', String(account.digits));
  if (account.type === 'hotp') params.set('counter', String(account.counter));
  else params.set('period', String(account.period));
  return `otpauth://${account.type}/${encodeURIComponent(name)}?${params.toString()}`;
}
