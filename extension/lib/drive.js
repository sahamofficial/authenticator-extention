// Google sign-in (chrome.identity) and the Drive "appDataFolder": a hidden folder only Keyfort can
// read or write. Keyfort never sees the rest of the user's Drive. Only encrypted data is uploaded.
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FILE_NAME = 'keyfort-vault.json';

/** Sign-in is missing or was revoked; the user has to connect again. */
export class AuthError extends Error {}

function friendlyAuthError(message = '') {
  if (/did not approve|canceled|cancelled|closed/i.test(message)) return 'Google sign-in was cancelled.';
  if (/bad client id|invalid_client|OAuth2 not granted|client_id/i.test(message)) {
    return 'Google sign-in is not set up for this copy of Keyfort (OAuth client ID).';
  }
  if (/not signed in|user is not signed/i.test(message)) return 'Sign in to Chrome with your Google account first.';
  return message || 'Google sign-in failed.';
}

export async function getToken(interactive = false) {
  if (!chrome.identity?.getAuthToken) {
    throw new AuthError('Google Drive sync needs Google Chrome. This browser does not support Chrome sign-in.');
  }
  let result;
  try {
    result = await chrome.identity.getAuthToken({ interactive });
  } catch (err) {
    throw new AuthError(interactive ? friendlyAuthError(err.message) : 'Sign in to Google again to keep syncing.');
  }
  const token = typeof result === 'string' ? result : result?.token;
  if (!token) throw new AuthError('Sign in to Google again to keep syncing.');
  return token;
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
    // The cached token expired or was revoked: drop it and try once with a fresh one.
    await chrome.identity.removeCachedAuthToken({ token });
    return request(url, init, false);
  }
  if (res.status === 401) throw new AuthError('Sign in to Google again to keep syncing.');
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
  let token = null;
  try {
    token = await getToken(false);
  } catch {
    return;
  }
  await chrome.identity.removeCachedAuthToken({ token });
  try {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' });
  } catch {
    /* offline: the token expires on its own within an hour */
  }
}
