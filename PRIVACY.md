# OTP Vault: Privacy Policy

_Last updated: 4 December 2026_

OTP Vault is a browser extension that generates two-factor authentication (2FA) codes. This policy
explains what data it handles. In short: **all of your data stays on your device, encrypted, and is never
sent to us or anyone else.**

## What the extension stores

- **Your 2FA accounts**: the issuer and account names, secret keys and code settings you add. They are
  encrypted with AES-256-GCM using a key derived from your password (PBKDF2-SHA256, 600,000 iterations)
  and stored in your browser's local extension storage.
- **Settings**: your auto-lock preference.
- **While unlocked**: the encryption key is held in the browser's in-memory session storage. It is
  removed when the vault locks or the browser closes.

Your password itself is never stored.

## What the extension does not do

- It makes no network requests. It has no servers, analytics, tracking, advertising or remote code.
- It does not collect, sell, share or transfer any personal or sensitive data to the developer or to
  third parties.
- It does not read the content of the websites you visit.

## Permissions

- **storage**: saves the encrypted vault and settings on your device.
- **alarms**: locks the vault automatically after the inactivity period you choose.
- **activeTab**: when you click "Scan QR code on this page", the extension captures one image of the
  current tab to find the QR code. The image is processed in memory on your device and discarded.
- **Camera** (asked only when you choose webcam scanning): video frames are processed on your device to
  read a QR code. Nothing is recorded or transmitted.

## Backups and exports

Backup and export files are created only when you ask for them and are saved wherever you choose.
Encrypted backups are protected by the password you set for them. Plain-text exports are not encrypted.
Handle them carefully and delete them after use.

## Deleting your data

Use **Settings → Erase all data**, or remove the extension. Both permanently delete everything it stored.

## Contact

Questions about this policy or the extension:

- Email: [saham.dev@yahoo.com](mailto:saham.dev@yahoo.com)
- Website: [sahamali.dev](https://sahamali.dev)
