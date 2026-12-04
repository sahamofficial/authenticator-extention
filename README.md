# Keyfort: 2FA Authenticator for Chrome

A Manifest V3 Chrome extension that stores two-factor (TOTP/HOTP) secrets encrypted on the device and
shows the current codes in the toolbar popup. It works with any site that supports authenticator apps
and imports accounts from Google Authenticator's "Transfer accounts" QR codes.

No build step, no frameworks: plain ES modules plus two vendored QR libraries. The only network access
is the optional Google Drive sync, which stores an encrypted copy of the vault in the user's own Drive.

## Features

- Time-based (TOTP) and counter-based (HOTP) codes; SHA-1/256/512; 6–8 digits; custom periods
- Add accounts by:
  - scanning the QR code shown in the current tab (one click, uses `activeTab`)
  - uploading, dropping or pasting (Ctrl+V) a QR image
  - webcam scanning (e.g. point it at Google Authenticator's export screen on your phone)
  - typing the secret key, or pasting `otpauth://` / `otpauth-migration://` links
- Google Authenticator multi-QR exports (batches) are handled, with duplicate detection
- Click a card (or press Enter in search) to copy the code
- Encrypted vault: PBKDF2-SHA256 (600,000 iterations) → AES-256-GCM
- Auto-lock after 1–60 minutes of inactivity, or when the browser closes
- Optional Google Drive sync between computers (encrypted; per-account merge; restore on a new computer)
- QR export: any account as an `otpauth://` QR code, or all accounts as Google Authenticator transfer
  QR codes, each downloadable as PNG
- Unlock with a 4–8 digit PIN; after 5 wrong tries each further miss locks entry (30 s, doubling to 1 h)
- Encrypted backup/restore (backup files use their own password), plain-text `otpauth://` export,
  change PIN, erase all
- Light/dark theme, keyboard shortcut (Alt+Shift+K by default)

## Project layout

```
extension/            ← the folder you load / zip for the Web Store
  manifest.json
  background.js       service worker: clears the key when the auto-lock alarm fires; runs Drive syncs
  popup.html/css/js   UI (also opened as a full tab for file pickers and the webcam)
  lib/
    base32.js         RFC 4648 base32
    totp.js           RFC 4226 HOTP / RFC 6238 TOTP via Web Crypto
    otpauth.js        otpauth:// parsing/building and account validation
    migration.js      Google Authenticator export (protobuf) decoder and encoder
    crypto.js         PIN/password-based encryption (no chrome.* calls; unit-tested)
    vault.js          chrome.storage wrapper, session key, auto-lock, backups
    syncmodel.js      vault payload and the merge rules for sync (no chrome.*; unit-tested)
    sync.js           Google Drive sync engine
    drive.js          chrome.identity sign-in and Drive REST calls (appDataFolder only)
    lock.js           Web Locks helper shared by the popup and the service worker
    qr.js             jsQR wrappers for images and webcam
    qrimage.js        renders QR codes to a canvas / PNG
  vendor/jsQR.js      jsQR 1.4.0 (Apache-2.0), bundled because MV3 forbids remote code
  vendor/qrcode-generator.js  qrcode-generator 2.0.4 (MIT), QR encoder
  icons/
scripts/              icon, promo tile and zip packaging scripts (PowerShell)
store-assets/         promo tile for the listing
tests/                unit tests (node:test) and a headless-browser end-to-end test
```

## Develop

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick the `extension/` folder.
2. After editing files, click the reload icon on the extension card (and reopen the popup).

Tests:

```sh
npm test            # unit tests: RFC vectors, link parsing, GA export, encryption, sync merge + engine
npm install         # once, for the e2e test's QR generator
npm run test:e2e    # drives the real popup in headless Chrome/Edge; screenshots in tests/e2e/.out/
```

The e2e test stubs `chrome.*` APIs, so after loading the extension unpacked, also check by hand that
"Scan QR code on this page", file upload in the full tab, the webcam scan and auto-lock work.

## Security model

- The vault (`chrome.storage.local`) holds only ciphertext plus the KDF salt/iteration count.
- After unlock, the derived AES key is kept in `chrome.storage.session`. That storage is memory-only,
  readable only by the extension's own pages, and wiped when the browser closes. A `chrome.alarms`
  timer removes it after the chosen inactivity period. The popup also checks the timestamp when it
  opens, in case the alarm was missed.
- Every save re-encrypts with a fresh 96-bit IV. Changing the PIN re-derives with a new salt.
- The vault key is derived from a 4–8 digit PIN (`envelope.auth = 'pin'`). The wrong-PIN slowdown only
  applies to guesses typed into Keyfort: a 4-digit PIN gives 10,000 combinations, so anyone holding a copy
  of the encrypted vault (local profile files or the Drive copy) can try them all offline quickly.
  Longer PINs raise that cost. Backup files keep a separate password of 8+ characters for this reason.
- Vaults from 1.0 (password-based, no `auth` field) unlock once with the old password, and the user must
  then choose a PIN, which re-encrypts the vault.
- There are no content scripts and no host permissions. The page CSP is `script-src 'self'`.
- Network requests happen only when Drive sync is on, and only to `www.googleapis.com` (Drive API,
  `drive.appdata` scope) and `oauth2.googleapis.com` (token revoke on disconnect).
- The UI builds account content with `textContent` only (no `innerHTML` with user data).
- Forgotten PINs can't be recovered (by design). The only way forward is "Erase all data".

### Drive sync

- The Drive file holds the same envelope as the local vault: ciphertext, IV, and the PBKDF2 salt and
  iteration count. All synced computers share one PIN and salt, so one derived key opens both.
- Linking a second computer asks for the PIN of the copy in Drive, merges the two vaults, and
  re-encrypts that computer's vault with Drive's key. From then on it uses that PIN.
- Merging is per account: each change stamps the account with `updatedAt`, deletions leave tombstones,
  the newest manual order wins, and the same secret added on two computers is kept once. The merge is
  order-independent, so all computers converge.
- Changing the PIN marks the vault `pendingRekey`. The next sync replaces the Drive copy, and
  other computers pause with "enter the new PIN", then merge their pending changes back in.
- Syncs run in the service worker (after each save and when the popup opens) and are serialised with
  Web Locks, shared with the popup's saves, so a sync and a local edit never overwrite each other.
- Setup for your own build (OAuth client ID): see [GOOGLE_SETUP.md](GOOGLE_SETUP.md).

## Publish to the Chrome Web Store

See [STORE_LISTING.md](STORE_LISTING.md) for the step-by-step checklist and paste-ready text, and
[PRIVACY.md](PRIVACY.md) for the privacy policy you need to host at a public URL.

```sh
npm run package     # → dist/keyfort-<version>.zip  (bump "version" in manifest.json for each upload)
```

## Licenses

jsQR is © Cosmo Wolfe, Apache License 2.0. See `extension/vendor/jsQR.LICENSE.txt`.
qrcode-generator is © Kazuhiko Arase, MIT License. See `extension/vendor/qrcode-generator.LICENSE.txt`.
