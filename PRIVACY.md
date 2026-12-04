# Keyfort: Privacy Policy

_Last updated: 5 December 2026_

Keyfort is a browser extension that generates two-factor authentication (2FA) codes. This policy
explains what data it handles. In short: **your data is encrypted on your device and is never sent to us.
If you turn on Google Drive sync, an encrypted copy is stored in your own Google Drive, which only you
can unlock.**

## What the extension stores

- **Your 2FA accounts**: the issuer and account names, secret keys and code settings you add. They are
  encrypted with AES-256-GCM using a key derived from your PIN (PBKDF2-SHA256, 600,000 iterations)
  and stored in your browser's local extension storage.
- **Settings**: your auto-lock, layout and sync preferences, and a count of recent wrong PIN entries
  (used to make you wait after repeated wrong tries). If sync is on, this includes the email
  address of the Google account you connected, so Keyfort can show which account it uses.
- **While unlocked**: the encryption key is held in the browser's in-memory session storage. It is
  removed when the vault locks or the browser closes.

Your PIN itself is never stored or transmitted.

## Google Drive sync (optional, off by default)

If you choose **Connect Google Drive** or **Restore from Google Drive**:

- You sign in through Google's own sign-in window. Keyfort asks for a single permission,
  `drive.appdata`, which lets it read and write **only its own hidden app folder** in your Google Drive.
  It cannot see, open or change any of your other Drive files.
- Keyfort uploads one file to that folder: your vault **in encrypted form** (the ciphertext plus the
  salt and settings needed to derive the key from your PIN). Your PIN and your secret keys
  in readable form never leave your device, so neither Google nor we can read your accounts.
- Keyfort reads your Google account's email address through the Drive API to show which account is
  connected. It is stored only in your browser.
- Google gives Keyfort an access token that lasts about an hour. It is kept only in the browser's memory
  (never written to disk) and used only to talk to Google Drive. Keyfort renews it in the background
  while sync is on.
- Data goes directly between your browser and Google. It never passes through any server of ours. We
  have none.
- **Disconnect** (in Settings) stops syncing and revokes Keyfort's access to your Google account. You
  can also choose to delete the encrypted copy from Drive at that point. You can also remove Keyfort's
  access at any time from your Google Account (Security → Third-party apps), and delete its hidden data
  from Google Drive (Settings → Manage apps → Keyfort → Delete hidden app data).

Keyfort's use and transfer of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements. The data is used only to provide the sync feature you turned on.
It is not used for advertising, not sold, not transferred to anyone else, and not read by people.

## What the extension does not do

- Apart from Google Drive sync, when you turn it on, it makes no network requests. It has no servers,
  analytics, tracking, advertising or remote code.
- It does not collect, sell, share or transfer any personal or sensitive data to the developer or to
  third parties.
- It does not read the content of the websites you visit.

## Permissions

- **storage**: saves the encrypted vault and settings on your device.
- **alarms**: locks the vault automatically after the inactivity period you choose.
- **activeTab**: when you click "Scan QR code on this page", the extension captures one image of the
  current tab to find the QR code. The image is processed in memory on your device and discarded.
- **identity**: signs in to Google with your consent, only when you use Google Drive sync.
- **Access to `<extension-id>.chromiumapp.org`** (optional, asked only in browsers that hide Chrome's
  extension sign-in, such as Brave with "Allow Google login for extensions" off): lets Keyfort read the
  address of its own Google sign-in tab to receive the sign-in, then close the tab. It reads nothing else.
- **Camera** (asked only when you choose webcam scanning): video frames are processed on your device to
  read a QR code. Nothing is recorded or transmitted.

## Backups and exports

Backup files, plain-text exports and QR code images are created on your device only when you ask for
them, and are saved wherever you choose. Encrypted backups are protected by the password you set for
them. Plain-text exports and QR code images are **not** encrypted: anyone who gets them can generate
your codes. Handle them carefully and delete them after use.

## Deleting your data

Use **Settings → Erase all data**, or remove the extension. Both permanently delete everything stored in
your browser. If sync was on, also delete the copy in Google Drive: choose **Settings → Google Drive
sync → Disconnect** and then **Delete it**, or delete Keyfort's hidden app data from Google Drive as
described above.

## Contact

Questions about this policy or the extension:

- Email: [saham.dev@yahoo.com](mailto:saham.dev@yahoo.com)
- Website: [sahamali.dev](https://sahamali.dev)
