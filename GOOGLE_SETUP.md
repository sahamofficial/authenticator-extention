# Setting up Google sign-in for Drive sync

Drive sync signs in with Google's normal web sign-in, opened through `chrome.identity.launchWebAuthFlow`.
Google sends the user back to `https://<extension-id>.chromiumapp.org/`, an address Chrome reserves for
the extension. That needs an **OAuth client ID** of type **Web application** that allows this address.
Until you add one, "Connect Google Drive" shows "Google sign-in is not set up for this copy of Keyfort".
Everything else keeps working.

Keyfort's extension ID is **`hafdedhofmdejpocnikidjkfalldjmna`**, so its redirect URI is
**`https://hafdedhofmdejpocnikidjkfalldjmna.chromiumapp.org/`** (with the slash at the end).

You do this once. It takes about 15 minutes.

## 1. Find your extension ID

Open the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole), click
Keyfort, and copy the **Item ID** (32 letters, e.g. `abcdefghijklmnopabcdefghijklmnop`).

## 2. Create a Google Cloud project and turn on the Drive API

1. Go to <https://console.cloud.google.com/>, then use the project picker → **New project**. Name it "Keyfort".
2. **APIs & Services → Library**, search for **Google Drive API**, and click **Enable**.

## 3. Configure the consent screen (Google Auth Platform)

1. **Google Auth Platform → Branding**: app name **Keyfort**, your support email, home page
   `https://sahamali.dev` (or the listing URL), privacy policy URL (the hosted `PRIVACY.md`), and your
   developer contact email. Leave the logo empty for now: adding one triggers a brand review.
2. **Audience**: User type **External**. Click **Publish app** so it is **In production**. In
   "Testing" mode only listed test users can sign in, and their sign-in expires after 7 days.
3. **Data access → Add or remove scopes**: add `https://www.googleapis.com/auth/drive.appdata`
   ("See, create, and delete its own configuration data in your Google Drive"). That's the only scope
   Keyfort uses. It can't see any of the user's own Drive files.
4. If the console says the app needs verification, submit it from **Verification Center**. Keyfort
   doesn't use any restricted scope, so no paid security assessment is involved. Until Google approves
   it, users may see a "Google hasn't verified this app" screen they can click through.

## 4. Create the OAuth client

1. **Google Auth Platform → Clients → Create client**.
2. Application type: **Web application**. Name: "Keyfort".
3. Leave **Authorized JavaScript origins** empty. Under **Authorized redirect URIs**, add
   `https://<your extension ID>.chromiumapp.org/` (for Keyfort:
   `https://hafdedhofmdejpocnikidjkfalldjmna.chromiumapp.org/`), including the slash at the end.
4. Click **Create** and copy the **Client ID** (ends in `.apps.googleusercontent.com`). You don't need the
   client secret; Keyfort doesn't use it.

Don't use the "Chrome Extension" client type. Its sign-in relies on a custom URI scheme that Google now
blocks on new clients ("Error 400: invalid_request. Custom URI scheme is not supported on Chrome apps").

## 5. Put the client ID in the manifest

In `extension/manifest.json`, replace the placeholder:

```json
"oauth2": {
  "client_id": "123456789012-abc123.apps.googleusercontent.com",
  "scopes": ["https://www.googleapis.com/auth/drive.appdata"]
}
```

Then `npm run package` and upload the new zip.

## Testing before you publish (unpacked)

An unpacked copy gets a different extension ID, so its redirect URI isn't on the client and Google
rejects its sign-in. To give it the published ID:

1. In the developer dashboard, open Keyfort → **Package** → **View public key**, and copy the key
   (the long base64 text between the BEGIN/END lines, joined into one line).
2. Add it to `extension/manifest.json` as a top-level `"key": "MIIBIjANBg…"` entry.
3. Reload the unpacked extension. `chrome://extensions` should now show the same ID as the store.

`npm run package` strips the `key` entry from the zip it builds, so you can leave it in while you work.
Don't keep the published and the unpacked copy enabled at the same time, because they share an ID.

Google's access tokens last an hour. Keyfort keeps them only in memory and renews them silently in the
background. If Google needs the user again (for example, they signed out of Google), sync pauses and
Keyfort shows a "Sign in" button.

This works in Chrome, Edge and Brave. Some browsers hide the `chrome.identity` API from extensions
(Brave does when **Allow Google login for extensions** is off in `brave://settings/extensions`). Keyfort
then signs in through an ordinary tab instead. The first time, it asks for the optional permission to read
that tab's address on `<extension-id>.chromiumapp.org`, where Google sends the user back. The silent
hourly renewal then opens a background tab for a moment and closes it. Disconnecting gives the
permission back.
