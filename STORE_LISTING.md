# Chrome Web Store submission checklist

## 1. Before you start

- [x] **Name: Keyfort.** Search the Web Store for "Keyfort" once to make sure no other extension uses it.
- [ ] Don't put "Google" or "Google Authenticator" in the name or icon (trademark policy). Saying
      "imports from Google Authenticator" in the description is fine.
- [x] Support contact added to `PRIVACY.md`; hosted at https://github.com/sahamofficial/authenticator-extention/blob/main/PRIVACY.md
- [ ] Register a developer account at <https://chrome.google.com/webstore/devconsole> (one-time US$5 fee,
      2-step verification required) and verify your contact email.

## 2. Build and test

```sh
npm test && npm run test:e2e
npm run package          # → dist/keyfort-<version>.zip (needs the OAuth client ID, see GOOGLE_SETUP.md)
```

Load `extension/` unpacked and try every flow once by hand: create vault, scan a QR on a real 2FA setup
page (e.g. a test account), upload an image, webcam, Google Authenticator export, backup → erase →
restore, auto-lock (set 1 minute), Google Drive sync between two Chrome profiles (connect, edit on both,
disconnect), and QR export (scan the exported codes with your phone's authenticator app).

## 3. Store listing tab

**Name:** Keyfort - 2FA Authenticator

**Summary (from manifest, ≤132 chars):**
Encrypted two-factor (TOTP) code manager. Scan QR codes, import from Google Authenticator, sync via Google Drive.

**Category:** Productivity → Tools (or "Privacy & Security" if offered)

**Description:**

```
Keyfort keeps your two-factor authentication codes one click away, right in your browser, and keeps
them encrypted on your device.

ADD ACCOUNTS IN SECONDS
• Scan the QR code shown on the page you're on with one click
• Upload, drag in or paste a screenshot of a QR code
• Scan with your webcam, e.g. your phone's "Transfer accounts" screen
• Import all your accounts from Google Authenticator in one go
• Or type in the secret key / paste otpauth:// links

USE THEM ON EVERY COMPUTER (OPTIONAL)
• Turn on Google Drive sync and your accounts follow you to every computer where you use Chrome
• Only an encrypted copy is stored, in a hidden Keyfort folder of your own Drive that only you can unlock
• Keyfort can't see any of your other Drive files

MOVE ACCOUNTS TO YOUR PHONE
• Show any account as a QR code, or export them all as Google Authenticator transfer codes
• Download the QR codes as PNG images

USE YOUR CODES
• Click any account to copy its current code
• Type to search, press Enter to copy the first match
• Countdown ring shows when the code changes
• Works with any site that supports authenticator apps: TOTP and HOTP, SHA-1/256/512, 6–8 digits

PRIVATE BY DESIGN
• Your accounts are encrypted with AES-256 and unlocked with your PIN
• No Keyfort accounts, no servers, no analytics. Without sync, nothing ever leaves your device
• Auto-locks after the inactivity period you choose, or when the browser closes
• Encrypted backups you can restore on any computer

Tip: keep a backup. Your PIN can't be recovered, by design.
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
| `https://*.chromiumapp.org/*` (optional, requested at runtime) | Only in browsers that hide `chrome.identity` (e.g. Brave): Google sign-in then runs in a normal tab that Google redirects to the extension's own `<id>.chromiumapp.org` address; Keyfort reads that tab's URL to receive the sign-in token, then closes it. Nothing else is read. |
| `identity` | Signs the user in to Google (only when they turn on Google Drive sync) to store an encrypted copy of their vault in the extension's private Drive app folder (`drive.appdata` scope) and keep it in sync between their computers. |

**Remote code:** No, I am not using remote code. (All JavaScript, including jsQR and qrcode-generator, is in the package. Calls to the Google Drive API return data, not code.)

**Data usage:** With Google Drive sync on, the user's 2FA secrets leave the device, encrypted, to their
own Google Drive. Tick **Authentication information** (encrypted end-to-end, stored only in the user's own
Google Drive when they turn on sync) and **Personally identifiable information** (the connected Google
account's email, shown in Settings and kept only in the browser). Then tick all three certifications
(not sold to third parties, not used for unrelated purposes, not used for creditworthiness/lending).

**Single purpose** stays the same: sync is a way to keep the same 2FA codes on several computers.

**Privacy policy URL:** the public URL where you host `PRIVACY.md`.

## 5. Distribution and submit

- Visibility: Public (or Unlisted for a soft launch). Regions: all.
- Submit for review. Expect a few days. Extensions that handle credentials sometimes get a closer review,
  and the narrow permission set above is what keeps that review quick.

## Updating later

Bump `version` in `manifest.json`, run `npm run package`, then upload the new zip under **Package** in the
developer dashboard. Users' encrypted vaults carry over automatically.

### Version 1.1.0 (PIN unlock, Google Drive sync, QR export)

Existing users keep their accounts: after updating they unlock once with their old password and are then
asked to choose a PIN. Consider mentioning this in the listing's description or a "What's new" note.

1. Do the Google Cloud setup in [GOOGLE_SETUP.md](GOOGLE_SETUP.md) and put the client ID in the manifest.
2. Publish the updated [PRIVACY.md](PRIVACY.md) at the same URL **before** submitting.
3. In the dashboard, update the description and summary above, the new `identity` justification and the
   data-usage answers in the Privacy practices tab.
4. `npm run package` and upload `dist/keyfort-1.1.0.zip`. The `identity` permission shows no install
   warning, so existing users update without being asked to re-approve.
