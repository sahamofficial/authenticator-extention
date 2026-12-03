import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode } from '../extension/lib/base32.js';
import { totpFromBytes, hotpFromBytes, codeForAccount, secondsRemaining } from '../extension/lib/totp.js';
import { parseOtpauthUri, buildOtpauthUri, makeAccount } from '../extension/lib/otpauth.js';
import { parseMigrationUri, isMigrationUri } from '../extension/lib/migration.js';
import { sealWithPassword, openWithPassword } from '../extension/lib/crypto.js';

const ascii = (s) => new TextEncoder().encode(s);

test('base32 round-trips and tolerates spaces/lowercase/padding', () => {
  const bytes = Uint8Array.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);
  assert.equal(base32Encode(bytes), 'JBSWY3DPEHPK3PXP');
  assert.deepEqual(base32Decode('jbsw y3dp ehpk 3pxp'), bytes);
  for (let n = 1; n < 40; n++) {
    const random = crypto.getRandomValues(new Uint8Array(n));
    assert.deepEqual(base32Decode(base32Encode(random)), random);
  }
  assert.deepEqual(base32Decode('MZXW6==='), ascii('foo'));
  assert.throws(() => base32Decode('ABC1'), /invalid character/);
  assert.throws(() => base32Decode(''), /empty/);
});

test('HOTP matches RFC 4226 appendix D', async () => {
  const secret = ascii('12345678901234567890');
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  for (let i = 0; i < expected.length; i++) {
    assert.equal(await hotpFromBytes(secret, i), expected[i]);
  }
});

test('TOTP matches RFC 6238 appendix B', async () => {
  const secrets = {
    SHA1: ascii('12345678901234567890'),
    SHA256: ascii('12345678901234567890123456789012'),
    SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const vectors = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  for (const [t, sha1, sha256, sha512] of vectors) {
    const time = t * 1000;
    assert.equal(await totpFromBytes(secrets.SHA1, { digits: 8, time }), sha1, `SHA1 @${t}`);
    assert.equal(await totpFromBytes(secrets.SHA256, { digits: 8, time, algorithm: 'SHA256' }), sha256, `SHA256 @${t}`);
    assert.equal(await totpFromBytes(secrets.SHA512, { digits: 8, time, algorithm: 'SHA512' }), sha512, `SHA512 @${t}`);
  }
});

test('codeForAccount uses the stored base32 secret', async () => {
  const acc = makeAccount({ issuer: 'X', secret: base32Encode(ascii('12345678901234567890')), digits: 8 });
  assert.equal(await codeForAccount(acc, 59000), '94287082');
  const hotp = makeAccount({ issuer: 'X', type: 'hotp', counter: 1, secret: base32Encode(ascii('12345678901234567890')) });
  assert.equal(await codeForAccount(hotp), '287082');
  assert.equal(secondsRemaining(30, 59000), 1);
  assert.equal(secondsRemaining(30, 60000), 30);
});

test('parses otpauth links', () => {
  const a = parseOtpauthUri('otpauth://totp/Example:alice@google.com?secret=JBSWY3DPEHPK3PXP&issuer=Example');
  assert.equal(a.issuer, 'Example');
  assert.equal(a.label, 'alice@google.com');
  assert.equal(a.secret, 'JBSWY3DPEHPK3PXP');
  assert.deepEqual([a.type, a.algorithm, a.digits, a.period], ['totp', 'SHA1', 6, 30]);

  const b = parseOtpauthUri('otpauth://totp/ACME%20Co:john.doe%40email.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60');
  assert.deepEqual([b.issuer, b.label, b.algorithm, b.digits, b.period], ['ACME Co', 'john.doe@email.com', 'SHA256', 8, 60]);

  const c = parseOtpauthUri('otpauth://hotp/Bank?secret=JBSWY3DPEHPK3PXP&counter=7');
  assert.deepEqual([c.type, c.issuer, c.label, c.counter], ['hotp', '', 'Bank', 7]);

  assert.throws(() => parseOtpauthUri('https://example.com'), /otpauth/);
  assert.throws(() => parseOtpauthUri('otpauth://totp/X?issuer=X'), /no secret/);
  assert.throws(() => parseOtpauthUri('otpauth://totp/X?secret=JBSWY3DPEHPK3PXP&algorithm=MD5'), /Unsupported algorithm/);
});

test('buildOtpauthUri round-trips', () => {
  const a = makeAccount({ issuer: 'My Co: EU', label: 'me@x.com', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA512', digits: 8, period: 45 });
  const b = parseOtpauthUri(buildOtpauthUri(a));
  for (const k of ['type', 'issuer', 'label', 'secret', 'algorithm', 'digits', 'period']) assert.equal(b[k], a[k], k);
});

// --- minimal protobuf encoder to build Google Authenticator export payloads ---
function varint(n) {
  const out = [];
  while (n > 127) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const fieldVarint = (f, v) => [...varint(f * 8), ...varint(v)];
const fieldBytes = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes];

function otpParams({ secret, name, issuer, algorithm = 1, digits = 1, type = 2, counter }) {
  const out = [...fieldBytes(1, secret), ...fieldBytes(2, ascii(name)), ...fieldBytes(3, ascii(issuer)), ...fieldVarint(4, algorithm), ...fieldVarint(5, digits), ...fieldVarint(6, type)];
  if (counter !== undefined) out.push(...fieldVarint(7, counter));
  return out;
}

function migrationUri(params, { batchSize = 1, batchIndex = 0 } = {}) {
  const bytes = [...params.flatMap((p) => fieldBytes(1, otpParams(p))), ...fieldVarint(2, 1), ...fieldVarint(3, batchSize), ...fieldVarint(4, batchIndex), ...fieldVarint(5, 12345)];
  const b64 = Buffer.from(bytes).toString('base64');
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

test('decodes Google Authenticator export links', async () => {
  const secret = ascii('12345678901234567890');
  const uri = migrationUri(
    [
      { secret, name: 'GitHub:octocat', issuer: 'GitHub' },
      { secret: ascii('abcdefghij'), name: 'bob@example.com', issuer: '', algorithm: 2, digits: 2 },
      { secret, name: 'Counter', issuer: 'Bank', type: 1, counter: 300 },
      { secret, name: 'Legacy', issuer: 'Old', algorithm: 4 },
    ],
    { batchSize: 2, batchIndex: 0 },
  );
  assert.ok(isMigrationUri(uri));
  const { accounts, skipped, batchIndex, batchSize } = parseMigrationUri(uri);
  assert.equal(accounts.length, 3);
  assert.deepEqual([batchIndex, batchSize], [0, 2]);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /MD5/);

  const [gh, bob, bank] = accounts;
  assert.deepEqual([gh.issuer, gh.label, gh.type, gh.digits, gh.algorithm], ['GitHub', 'octocat', 'totp', 6, 'SHA1']);
  assert.equal(await codeForAccount(gh, 59000), '287082'); // 6-digit truncation of RFC vector 94287082
  assert.deepEqual([bob.issuer, bob.label, bob.digits, bob.algorithm], ['', 'bob@example.com', 8, 'SHA256']);
  assert.deepEqual([bank.type, bank.counter], ['hotp', 300]);

  assert.throws(() => parseMigrationUri('otpauth-migration://offline?data=%%%'), /corrupted/);
});

test('encrypts and decrypts with a password', async () => {
  const value = { accounts: [{ secret: 'JBSWY3DPEHPK3PXP' }] };
  const { envelope } = await sealWithPassword('correct horse', value, 1000);
  assert.ok(!JSON.stringify(envelope).includes('JBSWY3DPEHPK3PXP'));
  const { value: back } = await openWithPassword('correct horse', envelope);
  assert.deepEqual(back, value);
  await assert.rejects(openWithPassword('wrong horse', envelope), /Wrong password/);
  const tampered = { ...envelope, ct: envelope.ct.slice(0, -4) + 'AAAA' };
  await assert.rejects(openWithPassword('correct horse', tampered), /Wrong password/);
});
