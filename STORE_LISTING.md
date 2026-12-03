# Chrome Web Store submission checklist

## 1. Before you start

- [ ] **Pick the final name.** Search the Web Store for "OTP Vault" first. If it's taken, change `name`,
      `short_name` and `default_title` in `extension/manifest.json`, plus the visible "OTP Vault" text in
      `popup.html`, `popup.js` and the docs.
- [ ] Don't put "Google" or "Google Authenticator" in the name or icon (trademark policy). Saying
      "imports from Google Authenticator" in the description is fine.
- [x] Support contact added to `PRIVACY.md`; hosted at https://github.com/sahamofficial/authenticator-extention/blob/main/PRIVACY.md
- [ ] Register a developer account at <https://chrome.google.com/webstore/devconsole> (one-time US$5 fee,
      2-step verification required) and verify your contact email.

## 2. Build and test

```sh
npm test && npm run test:e2e
npm run package          # → dist/otp-vault-1.0.0.zip
```

Load `extension/` unpacked and try every flow once by hand: create vault, scan a QR on a real 2FA setup
page (e.g. a test account), upload an image, webcam, Google Authenticator export, backup → erase →
restore, auto-lock (set 1 minute).

## 3. Store listing tab

**Name:** OTP Vault - 2FA Authenticator

**Summary (from manifest, ≤132 chars):**
Encrypted two-factor (TOTP) code manager. Scan QR codes, import Google Authenticator exports. Works fully offline.

**Category:** Productivity → Tools (or "Privacy & Security" if offered)

**Description:**

```
OTP Vault keeps your two-factor authentication codes one click away, right in your browser, and keeps
them encrypted on your device.

ADD ACCOUNTS IN SECONDS
• Scan the QR code shown on the page you're on with one click
• Upload, drag in or paste a screenshot of a QR code
• Scan with your webcam, e.g. your phone's "Transfer accounts" screen
• Import all your accounts from Google Authenticator in one go
• Or type in the secret key / paste otpauth:// links

USE YOUR CODES
• Click any account to copy its current code
• Type to search, press Enter to copy the first match
• Countdown ring shows when the code changes
• Works with any site that supports authenticator apps: TOTP and HOTP, SHA-1/256/512, 6–8 digits

PRIVATE BY DESIGN
• Your accounts are encrypted with AES-256 using a key derived from your password
• Nothing ever leaves your device: no accounts, no servers, no analytics, no network access at all
• Auto-locks after the inactivity period you choose, or when the browser closes
• Encrypted backups you can restore on any computer

Tip: keep a backup. Your password can't be recovered, by design.
```

**Graphics:**
- Icon: `extension/icons/icon128.png` (already inside the zip)
- Small promo tile 440×280 (required): `store-assets/promo-small-440x280.png`
- Screenshots (at least 1, up to 5): **1280×800** or 640×400 PNG/JPEG. Load the extension, open the
  popup over a clean page (or open `chrome-extension://<id>/popup.html?full=1`), add a few sample
  accounts and capture: code list, add-account screen, settings/backup. Place each on a 1280×800 canvas.
  Don't show real secrets.

## 4. Privacy practices tab

**Single purpose:**
Generate two-factor authentication (TOTP/HOTP) codes from secrets the user adds, stored encrypted on the device.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's encrypted 2FA vault and settings locally, and keeps the unlock key in memory-only session storage while unlocked. |
| `alarms` | Runs the auto-lock timer that clears the unlock key after the user-chosen inactivity period. |
| `activeTab` | When the user clicks "Scan QR code on this page", captures the visible tab once to decode the 2FA QR code on it. The image is processed locally and discarded. |

**Remote code:** No, I am not using remote code. (All JavaScript, including jsQR, is in the package.)

**Data usage:** Nothing is transmitted off the device, so there's normally nothing to declare as
"collected". If you want to be conservative, tick **Authentication information** and say it is stored
only locally and encrypted. Then tick all three certifications (not sold to third parties, not used for
unrelated purposes, not used for creditworthiness/lending).

**Privacy policy URL:** the public URL where you host `PRIVACY.md`.

## 5. Distribution and submit

- Visibility: Public (or Unlisted for a soft launch). Regions: all.
- Submit for review. Expect a few days. Extensions that handle credentials sometimes get a closer review,
  and the narrow permission set above is what keeps that review quick.

## Updating later

Bump `version` in `manifest.json`, run `npm run package`, then upload the new zip under **Package** in the
developer dashboard. Users' encrypted vaults carry over automatically.
