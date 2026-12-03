// End-to-end smoke test: serves the extension pages with a chrome.* API shim and drives them in
// headless Chrome/Edge over the DevTools protocol. Screenshots are written to tests/e2e/.out/.
// Usage: npm install && npm run test:e2e   (set BROWSER=/path/to/chrome to choose a browser)
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, cp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import QRCode from 'qrcode';

const HERE = import.meta.dirname;
const EXT = join(HERE, '../../extension');
const OUT = join(HERE, '.out');
const SITE = join(OUT, 'site');

// ---------- fixtures ----------
const ascii = (s) => [...new TextEncoder().encode(s)];
function varint(n) { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; }
const fv = (f, v) => [...varint(f * 8), ...varint(v)];
const fb = (f, b) => [...varint(f * 8 + 2), ...varint(b.length), ...b];
const param = (secret, name, issuer) => [...fb(1, ascii(secret)), ...fb(2, ascii(name)), ...fb(3, ascii(issuer)), ...fv(4, 1), ...fv(5, 1), ...fv(6, 2)];
const migration = `otpauth-migration://offline?data=${encodeURIComponent(Buffer.from([
  ...fb(1, param('migration-secret-one!', 'alice@corp.com', 'Corp VPN')),
  ...fb(1, param('migration-secret-two!', 'Dropbox:bob', 'Dropbox')),
  ...fv(2, 1), ...fv(3, 1), ...fv(4, 0),
]).toString('base64'))}`;

await rm(OUT, { recursive: true, force: true });
await mkdir(SITE, { recursive: true });
await cp(EXT, SITE, { recursive: true });
const fixtures = {
  pageQr: await QRCode.toDataURL('otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub', { margin: 4, scale: 6 }),
  migrationQr: await QRCode.toDataURL(migration, { margin: 4, scale: 4 }),
};
await writeFile(join(SITE, 'fixtures.js'), `window.__fixtures = ${JSON.stringify(fixtures)};`);
await writeFile(join(SITE, 'shim.js'), `(() => {
  const listeners = [];
  const fire = (changes, area) => setTimeout(() => listeners.forEach((l) => l(changes, area)), 0);
  const area = (name) => { const data = {}; return {
    async get(keys) { const ks = keys == null ? Object.keys(data) : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {}; for (const k of ks) if (k in data) out[k] = structuredClone(data[k]); return out; },
    async set(obj) { const c = {}; for (const [k, v] of Object.entries(obj)) { c[k] = { oldValue: data[k], newValue: structuredClone(v) }; data[k] = structuredClone(v); } fire(c, name); },
    async remove(keys) { const c = {}; for (const k of [].concat(keys)) if (k in data) { c[k] = { oldValue: data[k] }; delete data[k]; } if (Object.keys(c).length) fire(c, name); },
    async clear() { const c = {}; for (const k of Object.keys(data)) { c[k] = { oldValue: data[k] }; delete data[k]; } fire(c, name); },
  }; };
  window.__alarms = {};
  window.chrome = {
    storage: { local: area('local'), session: area('session'), onChanged: { addListener: (l) => listeners.push(l) } },
    alarms: { create: async (n, o) => { window.__alarms[n] = o; }, clear: async (n) => { delete window.__alarms[n]; return true; } },
    runtime: { getManifest: () => ({ version: '1.0.0' }), getURL: (p) => '/' + p },
    tabs: { create: (o) => { window.__opened = o.url; }, captureVisibleTab: async () => window.__capture },
  };
  window.close = () => { window.__closed = true; };
})();`);
let html = await readFile(join(SITE, 'popup.html'), 'utf8');
html = html.replace('<script src="vendor/jsQR.js"></script>', '<script src="shim.js"></script><script src="fixtures.js"></script><script src="vendor/jsQR.js"></script>');
await writeFile(join(SITE, 'popup.html'), html);

// ---------- server ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  try {
    const path = join(SITE, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const PORT = server.address().port;

// ---------- browser ----------
const BROWSER =
  process.env.BROWSER ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => existsSync(p));
if (!BROWSER) throw new Error('No Chrome or Edge found. Set BROWSER=/path/to/chrome');
const DEBUG_PORT = 9400 + Math.floor(Math.random() * 400);
const browser = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${join(OUT, 'profile')}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });

let targets;
for (let i = 0; i < 50 && !targets; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try { targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json(); } catch {}
}
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0;
const pending = new Map();
const problems = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) problems.push(`console.${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !String(m.params.entry.url).endsWith('/favicon.ico')) problems.push(`log: ${m.params.entry.text} ${m.params.entry.url || ''}`);
};
const send = (method, params = {}) => new Promise((res) => { const id = ++nextId; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(`${expression}\n=> ${r.result.exceptionDetails.exception?.description}`);
  return r.result.result.value;
}
async function waitFor(expression, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await ev(expression).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(`PASS ${name}`); }
  catch (err) { results.push(`FAIL ${name}: ${err.message}`); throw err; }
}
const visible = (id) => `!document.getElementById('${id}').hidden`;
const toastText = `document.getElementById('toast').textContent`;
const rows = `[...document.querySelectorAll('#account-list .account')].map(li => ({name: li.querySelector('.name').textContent, code: li.querySelector('.code').textContent}))`;

await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false });

try {
  await step('first run shows setup', async () => {
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/popup.html` });
    await waitFor(visible('view-setup'), 'setup view');
    await shot('01-setup');
  });

  await step('setup rejects short / mismatched passwords', async () => {
    await ev(`document.getElementById('setup-password').value='short'; document.getElementById('setup-confirm').value='short'; document.getElementById('setup-form').requestSubmit()`);
    if (!(await ev(`document.getElementById('setup-error').textContent.includes('8 characters')`))) throw new Error('no length error');
    await ev(`document.getElementById('setup-password').value='password123'; document.getElementById('setup-confirm').value='password124'; document.getElementById('setup-form').requestSubmit()`);
    if (!(await ev(`document.getElementById('setup-error').textContent.includes("don't match")`))) throw new Error('no mismatch error');
  });

  await step('create vault', async () => {
    await ev(`document.getElementById('setup-password').value='correct horse'; document.getElementById('setup-confirm').value='correct horse'; document.getElementById('setup-form').requestSubmit()`);
    await waitFor(visible('view-main'), 'main view');
    await waitFor(visible('empty'), 'empty state');
    const stored = await ev(`chrome.storage.local.get('vault').then(r => JSON.stringify(r.vault))`);
    if (!stored.includes('"iterations":600000')) throw new Error('vault not stored with PBKDF2 600k');
    if (!(await ev(`'autolock' in window.__alarms`))) throw new Error('auto-lock alarm not armed');
    await shot('02-empty');
  });

  await step('add via pasted otpauth link', async () => {
    await ev(`document.getElementById('btn-add').click()`);
    await ev(`document.querySelector('[data-tab=link]').click()`);
    await ev(`document.getElementById('link-input').value='otpauth://totp/Amazon:me%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Amazon'; document.getElementById('link-form').requestSubmit()`);
    await waitFor(visible('view-main'), 'main after link import');
    await waitFor(`${rows}.length === 1 && /^\\d{3} \\d{3}$/.test(${rows}[0].code)`, 'one row with a 6-digit code');
  });

  await step('code matches RFC value computed independently', async () => {
    // secret = base32("12345678901234567890"); compare with the lib in the page at a fixed time
    const v = await ev(`import('./lib/totp.js').then(m => m.totpFromBytes(new TextEncoder().encode('12345678901234567890'), {time: 59000, digits: 8}))`);
    if (v !== '94287082') throw new Error(v);
  });

  await step('scan QR code on page (captureVisibleTab)', async () => {
    await ev(`window.__capture = __fixtures.pageQr; document.getElementById('btn-add').click(); document.getElementById('scan-page').click()`);
    await waitFor(`${rows}.length === 2`, 'two rows');
    await waitFor(`${toastText}.includes('Added 1 account')`, 'toast');
  });

  await step('scan Google Authenticator export QR (2 accounts)', async () => {
    await ev(`window.__capture = __fixtures.migrationQr; document.getElementById('btn-add').click(); document.getElementById('scan-page').click()`);
    await waitFor(`${rows}.length === 4`, 'four rows');
    const names = (await ev(rows)).map((r) => r.name);
    if (!names.includes('Dropbox · bob') || !names.includes('Corp VPN · alice@corp.com')) throw new Error(JSON.stringify(names));
  });

  await step('duplicate scan is skipped', async () => {
    await ev(`window.__capture = __fixtures.pageQr; document.getElementById('btn-add').click(); document.getElementById('scan-page').click()`);
    await waitFor(`${toastText}.includes('Nothing new') && ${toastText}.includes('1 already saved')`, 'duplicate toast');
    if ((await ev(`${rows}.length`)) !== 4) throw new Error('row count changed');
  });

  await step('non-OTP QR shows error', async () => {
    await ev(`document.getElementById('btn-add').click(); window.__capture = 'data:image/png;base64,' + btoa('nope'); document.getElementById('scan-page').click()`);
    await waitFor(`document.getElementById('scan-error').textContent.length > 0`, 'scan error');
    await shot('03-add');
    await ev(`document.querySelector('#view-add [data-back]').click()`);
  });

  await step('search filters and sorts', async () => {
    const names = (await ev(rows)).map((r) => r.name.split(' · ')[0]);
    if (JSON.stringify(names) !== JSON.stringify(['Amazon', 'Corp VPN', 'Dropbox', 'GitHub'])) throw new Error(JSON.stringify(names));
    await ev(`{ const s = document.getElementById('search'); s.value = 'drop'; s.dispatchEvent(new Event('input')) }`);
    const shown = await ev(`[...document.querySelectorAll('#account-list .account')].filter(li => !li.hidden).length`);
    if (shown !== 1) throw new Error(`shown ${shown}`);
    await ev(`{ const s = document.getElementById('search'); s.value = ''; s.dispatchEvent(new Event('input')) }`);
    await new Promise((r) => setTimeout(r, 700));
    await shot('04-list');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await new Promise((r) => setTimeout(r, 600));
    await shot('04-list-light');
    await ev(`document.getElementById('btn-add').click()`);
    await shot('03b-add-light');
    await ev(`document.querySelector('#view-add [data-back]').click()`);
  });

  await step('edit renames account', async () => {
    await ev(`[...document.querySelectorAll('#account-list .account')].find(li => li.textContent.includes('GitHub')).querySelector('.edit').click()`);
    await waitFor(visible('view-edit'), 'edit view');
    await ev(`document.getElementById('e-show-secret').click()`);
    if ((await ev(`document.getElementById('e-secret').textContent`)) !== 'JBSW Y3DP EHPK 3PXP') throw new Error('secret display');
    await shot('05-edit');
    await ev(`document.getElementById('e-label').value = 'work-account'; document.getElementById('edit-form').requestSubmit()`);
    await waitFor(`${rows}.some(r => r.name === 'GitHub · work-account')`, 'renamed row');
  });

  await step('delete via confirmation dialog', async () => {
    await ev(`[...document.querySelectorAll('#account-list .account')].find(li => li.textContent.includes('Amazon')).querySelector('.edit').click()`);
    await ev(`document.getElementById('edit-delete').click()`);
    await waitFor(`document.getElementById('dialog').open`, 'dialog open');
    await shot('06-dialog');
    await ev(`document.getElementById('dialog-form').requestSubmit()`);
    await waitFor(`${rows}.length === 3`, 'three rows');
  });

  await step('lock, wrong password, unlock', async () => {
    await ev(`document.getElementById('btn-lock').click()`);
    await waitFor(visible('view-unlock'), 'unlock view');
    if (await ev(`chrome.storage.session.get('vaultKey').then(r => Boolean(r.vaultKey))`)) throw new Error('key still in session');
    await ev(`document.getElementById('unlock-password').value = 'wrong horse'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`document.getElementById('unlock-error').textContent === 'Wrong password'`, 'wrong password error');
    await shot('07-unlock');
    await ev(`document.getElementById('unlock-password').value = 'correct horse'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`${rows}.length === 3`, 'rows after unlock');
  });

  await step('page reloads cleanly', async () => {
    await send('Page.reload');
    // Shim storage is in-page memory, so a reload resets it; just verify the page boots cleanly again.
    await waitFor(visible('view-setup'), 'setup after reload (fresh shim)');
  });

  await step('auto-lock expiry is honoured on open', async () => {
    await ev(`(async () => {
      const v = await import('./lib/vault.js');
      await v.createVault('password123');
      await chrome.storage.session.set({ lastActivity: Date.now() - 16 * 60000 });
      return v.getUnlockedKey();
    })().then(k => k === null)`).then((locked) => { if (!locked) throw new Error('expired session not locked'); });
  });

  await step('backup round-trip and change password', async () => {
    const ok = await ev(`(async () => {
      const v = await import('./lib/vault.js');
      const accounts = [{ id: '1', type: 'totp', issuer: 'A', label: 'b', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 }];
      const backup = await v.createBackup('backup-pass', accounts);
      const back = await v.readBackup('backup-pass', JSON.parse(JSON.stringify(backup)));
      let wrong = false; try { await v.readBackup('nope', backup); } catch (e) { wrong = e.message === 'Wrong password'; }
      const key = await v.changePassword('password123', 'new-password-1');
      await v.saveAccounts(key, accounts);
      await v.lock();
      const { accounts: reopened } = await v.unlock('new-password-1');
      let oldFails = false; try { await v.unlock('password123'); } catch { oldFails = true; }
      return back[0].secret === 'JBSWY3DPEHPK3PXP' && wrong && reopened.length === 1 && oldFails;
    })()`);
    if (!ok) throw new Error('backup/password flow failed');
  });

  await step('full-tab mode: upload routes open a tab from popup', async () => {
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/popup.html` });
    await waitFor(visible('view-setup'), 'setup');
    await ev(`document.getElementById('setup-password').value='correct horse'; document.getElementById('setup-confirm').value='correct horse'; document.getElementById('setup-form').requestSubmit()`);
    await waitFor(visible('view-main'), 'main');
    await ev(`document.getElementById('btn-add').click(); document.getElementById('scan-image').click()`);
    if ((await ev('window.__opened')) !== '/popup.html?full=1#scan' || !(await ev('window.__closed'))) throw new Error('did not open full page');
  });
} catch {
  /* reported below */
} finally {
  console.log(results.join('\n'));
  console.log(problems.length ? `\nBrowser problems:\n${problems.join('\n')}` : '\nNo console errors or exceptions.');
  ws.close();
  browser.kill();
  server.close();
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
}
