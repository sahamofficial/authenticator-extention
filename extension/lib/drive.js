// Google sign-in and the Drive "appDataFolder": a hidden folder only Keyfort can read or write.
// Keyfort never sees the rest of the user's Drive. Only encrypted data is uploaded.
//
// Sign-in is Google's normal web sign-in, which redirects to https://<extension-id>.chromiumapp.org/
// with the token in the URL fragment. It needs an OAuth client of type "Web application" whose ID is
// manifest.oauth2.client_id. Google's tokens last an hour; they are kept in memory-only session storage
// and renewed silently (prompt=none) when they run out.
//
// Normally the sign-in runs through chrome.identity.launchWebAuthFlow. Some browsers hide
// chrome.identity (Brave does when "Allow Google login for extensions" is off), so there it runs in an
// ordinary tab: the redirect address doesn't exist, the tab
// stops on an error page, and Keyfort reads the token from the tab's URL and closes it. Reading that
// URL needs the optional host permission for the extension's own chromiumapp.org address.
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const TOKEN_KEY = 'googleToken';
export const FILE_NAME = 'keyfort-vault.json';

/** Sign-in is missing or was revoked; the user has to connect again. */
export class AuthError extends Error {}

const SIGN_IN_AGAIN = 'Sign in to Google again to keep syncing.';
const TRY_AGAIN = 'Google sign-in failed. Please try again.';

function friendlyAuthError(message = '') {
  if (/did not approve|canceled|cancelled|closed|access_denied/i.test(message)) return 'Google sign-in was cancelled.';
  if (/permission to finish/i.test(message)) return 'Keyfort needs your permission to finish Google sign-in in this browser.';
  if (/timed out/i.test(message)) return 'Google sign-in took too long. Please try again.';
  if (/invalid_client|redirect_uri|unauthorized_client|client_id/i.test(message)) {
    return 'Google sign-in is not set up for this copy of Keyfort (OAuth client ID or redirect URI).';
  }
  return message || TRY_AGAIN;
}

async function cachedToken() {
  const { [TOKEN_KEY]: t } = await chrome.storage.session.get(TOKEN_KEY);
  return t?.token && t.expiresAt - 60000 > Date.now() ? t.token : null;
}

async function forgetToken() {
  await chrome.storage.session.remove(TOKEN_KEY);
}

const hasIdentity = () => Boolean(chrome.identity?.launchWebAuthFlow);
const redirectUri = () => chrome.identity?.getRedirectURL?.() || `https://${chrome.runtime.id}.chromiumapp.org/`;
const tabPermission = () => ({ origins: [`https://${chrome.runtime.id}.chromiumapp.org/*`] });

/** True when sign-in has to use a tab (no chrome.identity) and the user hasn't allowed that yet. */
export async function needsTabPermission() {
  if (hasIdentity()) return false;
  return !(await chrome.permissions.contains(tabPermission()));
}

/** Ask for the tab sign-in permission. Must run in response to a click. */
export async function requestTabPermission() {
  return chrome.permissions.request(tabPermission());
}

/** Sign in through an ordinary tab and return the URL Google redirected it to. */
async function tabAuthFlow(url, interactive) {
  if (!chrome.tabs?.create || !chrome.permissions) {
    throw new Error("This browser doesn't let extensions sign in to Google.");
  }
  if (!(await chrome.permissions.contains(tabPermission()))) throw new Error('permission to finish Google sign-in was not given');
  const prefix = redirectUri();
  const tab = await chrome.tabs.create({ url, active: interactive });
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (err, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      chrome.tabs.remove(tab.id).catch(() => {});
      if (err) reject(err);
      else resolve(result);
    };
    const onUpdated = (id, info, t) => {
      const at = info.url || t?.url || '';
      if (id === tab.id && at.startsWith(prefix)) finish(null, at);
    };
    const onRemoved = (id) => {
      if (id === tab.id) finish(new Error('The sign-in tab was closed'));
    };
    // Silent renewal gets 15 seconds; a person signing in gets 10 minutes.
    const timer = setTimeout(() => finish(new Error('Google sign-in timed out')), interactive ? 600000 : 15000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

function authFlow(url, interactive) {
  if (hasIdentity()) {
    return chrome.identity.launchWebAuthFlow({
      url,
      interactive,
      // Let Google's silent sign-in finish its redirects instead of giving up on the first page load.
      ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 15000 }),
    });
  }
  return tabAuthFlow(url, interactive);
}

async function webSignIn(interactive) {
  const clientId = chrome.runtime.getManifest().oauth2?.client_id;
  if (!clientId || clientId.startsWith('YOUR_CLIENT_ID')) throw new AuthError(friendlyAuthError('client_id'));
  const state = crypto.randomUUID();
  const { sync } = await chrome.storage.local.get('sync');
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'token',
    redirect_uri: redirectUri(),
    scope: SCOPE,
    state,
    prompt: interactive ? 'select_account' : 'none',
  });
  if (sync?.email) params.set('login_hint', sync.email);

  let redirect;
  try {
    redirect = await authFlow(`${AUTH}?${params}`, interactive);
  } catch (err) {
    throw new AuthError(interactive ? friendlyAuthError(err.message) : SIGN_IN_AGAIN);
  }
  const result = new URLSearchParams(new URL(redirect).hash.slice(1));
  if (result.get('state') !== state) throw new AuthError(interactive ? TRY_AGAIN : SIGN_IN_AGAIN);
  if (result.get('error')) throw new AuthError(interactive ? friendlyAuthError(result.get('error')) : SIGN_IN_AGAIN);
  const token = result.get('access_token');
  if (!token) throw new AuthError(interactive ? TRY_AGAIN : SIGN_IN_AGAIN);
  if (!(result.get('scope') || SCOPE).split(' ').includes(SCOPE)) {
    throw new AuthError('Keyfort needs permission to use its Google Drive app folder. Connect again and allow it.');
  }
  const expiresAt = Date.now() + (Number(result.get('expires_in')) || 3600) * 1000;
  await chrome.storage.session.set({ [TOKEN_KEY]: { token, expiresAt } });
  return token;
}

/** A Google access token. interactive = show Google's sign-in window (do it from a full tab, not the popup). */
export async function getToken(interactive = false) {
  if (!interactive) {
    const token = await cachedToken();
    if (token) return token;
  }
  return webSignIn(interactive);
}

async function request(url, init = {}, retry = true) {
  const token = await getToken(false);
  let res;
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error("Couldn't reach Google Drive. Check your internet connection.");
  }
  if (res.status === 401 && retry) {
    // The token expired early or was revoked: drop it and try once with a fresh one.
    await forgetToken();
    return request(url, init, false);
  }
  if (res.status === 401) throw new AuthError(SIGN_IN_AGAIN);
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).error?.message || '';
    } catch {
      /* no JSON body */
    }
    throw new Error(`Google Drive error ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return res;
}

/** { email, name } of the connected Google account (best effort). */
export async function getUser() {
  try {
    const { user } = await (await request(`${API}/about?fields=user(emailAddress,displayName)`)).json();
    return { email: user?.emailAddress || '', name: user?.displayName || '' };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    return { email: '', name: '' };
  }
}

/** The vault file's id, or null if this Google account has none yet. */
export async function findFile() {
  const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const res = await request(`${API}/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=10`);
  const { files } = await res.json();
  return files?.[0]?.id || null;
}

export async function download(id) {
  const res = await request(`${API}/files/${encodeURIComponent(id)}?alt=media`);
  try {
    return await res.json();
  } catch {
    throw new Error('The Keyfort file in Google Drive is damaged.');
  }
}

export async function create(data) {
  const boundary = `keyfort${crypto.randomUUID().replace(/-/g, '')}`;
  const metadata = { name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}\r\n--${boundary}--`;
  const res = await request(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return (await res.json()).id;
}

export async function update(id, data) {
  await request(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function remove(id) {
  await request(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Forget the token here and revoke Keyfort's access to the Google account. */
export async function signOut() {
  let token = await cachedToken();
  if (!token) {
    try {
      token = await webSignIn(false); // silently, just to have something to revoke
    } catch {
      /* not signed in any more: nothing to revoke */
    }
  }
  await forgetToken();
  if (!hasIdentity()) await chrome.permissions?.remove(tabPermission()).catch(() => {});
  if (!token) return;
  try {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' });
  } catch {
    /* offline: the token expires on its own within an hour */
  }
}
