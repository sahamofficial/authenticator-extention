// In-memory stand-in for the parts of the Google Drive API Keyfort uses (appDataFolder only).
// Used by the unit tests and served to the e2e page. Install with globalThis.fetch = drive.fetch.
export function createFakeDrive({ token = 'test-token' } = {}) {
  const files = new Map(); // id -> { name, body, modifiedTime }
  let nextId = 1;
  const drive = {
    files,
    token,
    offline: false,
    requests: [],
    revoked: false,
    async fetch(input, init = {}) {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const method = (init.method || 'GET').toUpperCase();
      drive.requests.push(`${method} ${url.pathname}`);
      if (drive.offline) throw new TypeError('Failed to fetch');
      const json = (status, body) =>
        new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.hostname === 'oauth2.googleapis.com') {
        drive.revoked = true;
        return json(200, {});
      }
      const auth = (init.headers || {}).Authorization || (init.headers || {}).authorization;
      if (auth !== `Bearer ${drive.token}`) return json(401, { error: { message: 'Invalid Credentials' } });

      const path = url.pathname;
      if (method === 'GET' && path === '/drive/v3/about') return json(200, { user: { emailAddress: 'me@example.com', displayName: 'Me' } });
      if (method === 'GET' && path === '/drive/v3/files') {
        if (url.searchParams.get('spaces') !== 'appDataFolder') return json(403, { error: { message: 'appDataFolder only' } });
        const name = /name='([^']+)'/.exec(url.searchParams.get('q') || '')?.[1];
        const list = [...files.entries()]
          .filter(([, f]) => !name || f.name === name)
          .sort((a, b) => b[1].modifiedTime - a[1].modifiedTime)
          .map(([id, f]) => ({ id, modifiedTime: new Date(f.modifiedTime).toISOString() }));
        return json(200, { files: list });
      }
      const fileMatch = /^\/(upload\/)?drive\/v3\/files\/([^/]+)$/.exec(path);
      if (fileMatch) {
        const id = decodeURIComponent(fileMatch[2]);
        const file = files.get(id);
        if (!file) return json(404, { error: { message: 'File not found' } });
        if (method === 'GET' && url.searchParams.get('alt') === 'media') return new Response(file.body, { status: 200 });
        if (method === 'PATCH') {
          file.body = String(init.body);
          file.modifiedTime = Date.now();
          return json(200, { id });
        }
        if (method === 'DELETE') {
          files.delete(id);
          return new Response(null, { status: 204 });
        }
      }
      if (method === 'POST' && path === '/upload/drive/v3/files') {
        const body = String(init.body);
        const boundary = /boundary=(\S+)/.exec(init.headers['Content-Type'])[1];
        const parts = body.split(`--${boundary}`).slice(1, -1).map((p) => p.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''));
        const meta = JSON.parse(parts[0]);
        if (!meta.parents?.includes('appDataFolder')) return json(403, { error: { message: 'appDataFolder only' } });
        const id = `file${nextId++}`;
        files.set(id, { name: meta.name, body: parts[1], modifiedTime: Date.now() });
        return json(200, { id });
      }
      return json(400, { error: { message: `Unhandled ${method} ${path}` } });
    },
    /** The decoded JSON of the single Keyfort file, or undefined. */
    content() {
      const f = [...files.values()][0];
      return f && JSON.parse(f.body);
    },
  };
  return drive;
}
