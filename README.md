# OTP Vault: 2FA Authenticator for Chrome

A Manifest V3 Chrome extension that stores two-factor (TOTP/HOTP) secrets encrypted on the device and
shows the current codes in the toolbar popup. It works with any site that supports authenticator apps
and imports accounts from Google Authenticator's "Transfer accounts" QR codes.

No build step, no frameworks, no network access: plain ES modules plus one vendored QR decoder.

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
- Encrypted backup/restore, plain-text `otpauth://` export, change password, erase all
- Light/dark theme, keyboard shortcut (Alt+Shift+O by default)

## Project layout

```
extension/            ← the folder you load / zip for the Web Store
  manifest.json
  background.js       service worker; only clears the key when the auto-lock alarm fires
  popup.html/css/js   UI (also opened as a full tab for file pickers and the webcam)
  lib/
    base32.js         RFC 4648 base32
    totp.js           RFC 4226 HOTP / RFC 6238 TOTP via Web Crypto
    otpauth.js        otpauth:// parsing/building and account validation
    migration.js      Google Authenticator export (protobuf) decoder
    crypto.js         password-based encryption (no chrome.* calls; unit-tested)
    vault.js          chrome.storage wrapper, session key, auto-lock, backups
    qr.js             jsQR wrappers for images and webcam
  vendor/jsQR.js      jsQR 1.4.0 (Apache-2.0), bundled because MV3 forbids remote code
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
npm test            # unit tests: RFC test vectors, link parsing, GA export decoding, encryption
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
- Every save re-encrypts with a fresh 96-bit IV. Changing the password re-derives with a new salt.
- There are no content scripts, no host permissions and no network requests. The page CSP is `script-src 'self'`.
- The UI builds account content with `textContent` only (no `innerHTML` with user data).
- Forgotten passwords can't be recovered (by design). The only way forward is "Erase all data".

## Publish to the Chrome Web Store

See [STORE_LISTING.md](STORE_LISTING.md) for the step-by-step checklist and paste-ready text, and
[PRIVACY.md](PRIVACY.md) for the privacy policy you need to host at a public URL.

```sh
npm run package     # → dist/otp-vault-<version>.zip  (bump "version" in manifest.json for each upload)
```

## Licenses

jsQR is © Cosmo Wolfe, Apache License 2.0. See `extension/vendor/jsQR.LICENSE.txt`.
