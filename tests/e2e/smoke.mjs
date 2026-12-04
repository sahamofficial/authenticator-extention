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
await cp(join(HERE, '../fake-drive.js'), join(SITE, 'fake-drive.js'));
await writeFile(join(SITE, 'fixtures.js'), `window.__fixtures = ${JSON.stringify(fixtures)};`);
await writeFile(join(SITE, 'shim.js'), `(() => {
  const listeners = [];
  const fire = (changes, area) => setTimeout(() => listeners.forEach((l) => l(changes, area)), 0);
  const area = (name, data = {}) => { return {
    async get(keys) { const ks = keys == null ? Object.keys(data) : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {}; for (const k of ks) if (k in data) out[k] = structuredClone(data[k]); return out; },
    async set(obj) { const c = {}; for (const [k, v] of Object.entries(obj)) { c[k] = { oldValue: data[k], newValue: structuredClone(v) }; data[k] = structuredClone(v); } fire(c, name); },
    async remove(keys) { const c = {}; for (const k of [].concat(keys)) if (k in data) { c[k] = { oldValue: data[k] }; delete data[k]; } if (Object.keys(c).length) fire(c, name); },
    async clear() { const c = {}; for (const k of Object.keys(data)) { c[k] = { oldValue: data[k] }; delete data[k]; } fire(c, name); },
  }; };
  const preload = JSON.parse(sessionStorage.getItem('__preloadLocal') || '{}');
  sessionStorage.removeItem('__preloadLocal');
  window.__alarms = {};
  window.chrome = {
    storage: { local: area('local', preload), session: area('session'), onChanged: { addListener: (l) => listeners.push(l) } },
    alarms: { create: async (n, o) => { window.__alarms[n] = o; }, clear: async (n) => { delete window.__alarms[n]; return true; } },
    runtime: { id: 'test', getManifest: () => ({ version: '1.0.0', oauth2: { client_id: 'test.apps.googleusercontent.com' } }), getURL: (p) => '/' + p, sendMessage: async () => { throw new Error('no service worker'); } },
    identity: {
      getRedirectURL: () => 'https://testextensionid.chromiumapp.org/',
      launchWebAuthFlow: async ({ url }) => { const q = new URL(url).searchParams; return q.get('redirect_uri') + '#access_token=test-token&expires_in=3599&scope=' + encodeURIComponent(q.get('scope')) + '&state=' + q.get('state'); },
    },
    tabs: { create: (o) => { window.__opened = o.url; }, captureVisibleTab: async () => window.__capture },
  };
  window.close = () => { window.__closed = true; };
  window.__downloads = [];
  HTMLAnchorElement.prototype.click = function () { if (this.download) window.__downloads.push(this.download); };
})();`);
let html = await readFile(join(SITE, 'popup.html'), 'utf8');
html = html.replace('<script src="vendor/jsQR.js"></script>', '<script src="shim.js"></script><script src="fixtures.js"></script><script src="vendor/jsQR.js"></script>');
html = html.replace('<script type="module" src="popup.js"></script>', '<script type="module">import { createFakeDrive } from "./fake-drive.js"; window.__drive = createFakeDrive(); const realFetch = window.fetch; window.fetch = (u, i) => (String(u).includes(\'googleapis.com/\') ? window.__drive.fetch(u, i) : realFetch(u, i));</script><script type="module" src="popup.js"></script>');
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
const decodeShownQr = `(async () => {
  const img = document.getElementById('qr-image'); await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  return jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data || null;
})()`;
const submitDialog = `document.getElementById('dialog-form').requestSubmit()`;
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

  await step('setup rejects short, non-numeric and mismatched PINs', async () => {
    for (const bad of ['123', '12ab', '123456789']) {
      await ev(`document.getElementById('setup-pin').value='${bad}'; document.getElementById('setup-confirm').value='${bad}'; document.getElementById('setup-form').requestSubmit()`);
      if (!(await ev(`document.getElementById('setup-error').textContent === 'Use 4 to 8 digits'`))) throw new Error(`accepted ${bad}`);
    }
    await ev(`document.getElementById('setup-pin').value='1234'; document.getElementById('setup-confirm').value='1235'; document.getElementById('setup-form').requestSubmit()`);
    if (!(await ev(`document.getElementById('setup-error').textContent.includes("don't match")`))) throw new Error('no mismatch error');
  });

  await step('create vault', async () => {
    await ev(`document.getElementById('setup-pin').value='2580'; document.getElementById('setup-confirm').value='2580'; document.getElementById('setup-form').requestSubmit()`);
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

  const order = async () => (await ev(rows)).map((r) => r.name.split(' · ')[0]);
  const savedOrder = `import('./lib/vault.js').then(async v => (await v.loadAccounts(await v.getUnlockedKey())).map(a => a.issuer))`;
  const expectOrder = async (expected, label) => {
    const shown = await order();
    if (JSON.stringify(shown) !== JSON.stringify(expected)) throw new Error(`${label} shown: ${JSON.stringify(shown)}`);
    await new Promise((r) => setTimeout(r, 150)); // let the save finish
    const saved = await ev(savedOrder);
    if (JSON.stringify(saved) !== JSON.stringify(expected)) throw new Error(`${label} saved: ${JSON.stringify(saved)}`);
  };
  const card = (issuer) => `[...document.querySelectorAll('#account-list .account')].find(li => li.querySelector('.name').textContent.startsWith('${issuer}'))`;

  await step('accounts keep the order they were added in', async () => {
    await expectOrder(['Amazon', 'GitHub', 'Corp VPN', 'Dropbox'], 'insertion order');
  });

  await step('search filters and hides reorder controls', async () => {
    await ev(`{ const s = document.getElementById('search'); s.value = 'drop'; s.dispatchEvent(new Event('input')) }`);
    const shown = await ev(`[...document.querySelectorAll('#account-list .account')].filter(li => !li.hidden).length`);
    if (shown !== 1) throw new Error(`shown ${shown}`);
    if (await ev(`getComputedStyle(${card('Dropbox')}.querySelector('.move-up')).display !== 'none'`)) throw new Error('move buttons visible while searching');
    if (await ev(`${card('Dropbox')}.draggable`)) throw new Error('draggable while searching');
    await ev(`{ const s = document.getElementById('search'); s.value = ''; s.dispatchEvent(new Event('input')) }`);
  });

  await step('arrow buttons move accounts and are disabled at the ends', async () => {
    if (!(await ev(`${card('Amazon')}.querySelector('.move-up').disabled`))) throw new Error('first move-up enabled');
    if (!(await ev(`${card('Dropbox')}.querySelector('.move-down').disabled`))) throw new Error('last move-down enabled');
    await ev(`${card('Amazon')}.querySelector('.move-down').click()`);
    await expectOrder(['GitHub', 'Amazon', 'Corp VPN', 'Dropbox'], 'after move down');
    await ev(`${card('Dropbox')}.querySelector('.move-up').click()`);
    await expectOrder(['GitHub', 'Amazon', 'Dropbox', 'Corp VPN'], 'after move up');
    await ev(`${card('Corp VPN')}.focus(); ${card('Corp VPN')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))`);
    await expectOrder(['GitHub', 'Amazon', 'Corp VPN', 'Dropbox'], 'after Alt+Up');
  });

  const drag = (from, to, { after = false, cancel = false } = {}) => `(() => {
    const dt = new DataTransfer();
    const src = ${card(from)}, dst = ${card(to)};
    const r = dst.getBoundingClientRect();
    const after = ${after}, cancel = ${cancel};
    const y = after ? r.bottom - 2 : r.top + 2, x = after ? r.right - 2 : r.left + 2;
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    if (!cancel) dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    else dt.dropEffect = 'none';
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  })()`;

  await step('drag and drop reorders accounts', async () => {
    await ev(drag('Dropbox', 'GitHub'));
    await expectOrder(['Dropbox', 'GitHub', 'Amazon', 'Corp VPN'], 'after drag to top');
    await ev(drag('Dropbox', 'Corp VPN', { after: true }));
    await expectOrder(['GitHub', 'Amazon', 'Corp VPN', 'Dropbox'], 'after drag to bottom');
  });

  await step('cancelled drag puts the card back', async () => {
    await ev(drag('Dropbox', 'GitHub', { cancel: true }));
    await expectOrder(['GitHub', 'Amazon', 'Corp VPN', 'Dropbox'], 'after cancelled drag');
  });

  await step('sort A–Z from settings', async () => {
    await ev(`document.getElementById('btn-settings').click()`);
    await waitFor(visible('view-settings'), 'settings');
    await ev(`document.getElementById('sort-az').click()`);
    await ev(`document.querySelector('#view-settings [data-back]').click()`);
    await expectOrder(['Amazon', 'Corp VPN', 'Dropbox', 'GitHub'], 'after sort');
  });

  await step('layout toggles between list and grid and is remembered', async () => {
    await ev(`document.getElementById('btn-layout').click()`);
    if ((await ev(`document.body.dataset.layout`)) !== 'grid') throw new Error('not grid');
    if ((await ev(`getComputedStyle(document.querySelector('#view-main .topbar .actions')).opacity`)) !== '1') throw new Error('toolbar hidden');
    if (await ev(`[...document.querySelectorAll('#account-list .code')].some(c => c.getClientRects().length > 1 || c.offsetHeight > 40)`)) throw new Error('code wraps in grid');
    await new Promise((r) => setTimeout(r, 100));
    if ((await ev(`chrome.storage.local.get('settings').then(r => r.settings.layout)`)) !== 'grid') throw new Error('layout not saved');
    const cols = await ev(`getComputedStyle(document.getElementById('account-list')).gridTemplateColumns.split(' ').length`);
    if (cols !== 2) throw new Error(`popup grid has ${cols} columns`);
    await new Promise((r) => setTimeout(r, 700));
    await shot('08-grid-popup');
    // Full-tab view at desktop size
    await ev(`document.body.classList.add('full')`);
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 500));
    const wide = await ev(`getComputedStyle(document.getElementById('account-list')).gridTemplateColumns.split(' ').length`);
    if (wide < 3) throw new Error(`full-page grid has only ${wide} columns`);
    await shot('09-grid-full');
    await ev(`document.getElementById('btn-layout').click()`);
    await new Promise((r) => setTimeout(r, 500));
    await shot('10-list-full');
    if ((await ev(`document.body.dataset.layout`)) !== 'list') throw new Error('not list');
    await ev(`document.body.classList.remove('full')`);
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false });
  });

  await step('theme button and setting switch light/dark', async () => {
    const theme = () => ev(`document.documentElement.dataset.theme`);
    const bg = () => ev(`getComputedStyle(document.body).backgroundColor`);
    const startBg = await bg();
    if ((await ev(`document.documentElement.dataset.themePref`)) !== 'system') throw new Error('default is not system');
    const start = await theme();
    const other = start === 'dark' ? 'light' : 'dark';
    await ev(`document.getElementById('btn-theme').click()`);
    if ((await theme()) !== other || (await bg()) === startBg) throw new Error(`toggle 1 -> ${await theme()} ${await bg()}`);
    if ((await ev(`localStorage.getItem('theme')`)) !== other) throw new Error('preference not saved');
    await new Promise((r) => setTimeout(r, 500)); // let the colour transition finish
    await shot(`11-theme-${other}`);
    await ev(`document.getElementById('btn-theme').click()`);
    if ((await theme()) !== start || (await bg()) !== startBg) throw new Error('toggle 2');
    // Back to "Same as system", then the OS theme changes
    await ev(`document.getElementById('btn-settings').click()`);
    if ((await ev(`document.getElementById('s-theme').value`)) !== start) throw new Error('settings select out of sync');
    await ev(`{ const s = document.getElementById('s-theme'); s.value = 'system'; s.dispatchEvent(new Event('change')) }`);
    if ((await ev(`localStorage.getItem('theme')`)) !== null) throw new Error('system pref not cleared');
    for (const scheme of ['dark', 'light']) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await waitFor(`document.documentElement.dataset.theme === '${scheme}'`, `follow system ${scheme}`, 3000);
    }
    await send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`document.querySelector('#view-settings [data-back]').click()`);
  });

  await step('screenshots', async () => {
    await new Promise((r) => setTimeout(r, 700));
    await shot('04-list');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 140 });
    await new Promise((r) => setTimeout(r, 300));
    await shot('04b-list-hover');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 590 });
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

  await step('account QR code decodes to its otpauth link and downloads as PNG', async () => {
    await ev(`${card('GitHub')}.querySelector('.edit').click()`);
    await waitFor(visible('view-edit'), 'edit view');
    await ev(`document.getElementById('e-show-qr').click()`);
    await waitFor(`document.getElementById('qr-dialog').open`, 'qr dialog');
    const text = await ev(decodeShownQr);
    if (!text?.startsWith('otpauth://totp/GitHub%3Awork-account?secret=JBSWY3DPEHPK3PXP')) throw new Error(`decoded: ${text}`);
    await shot('12-account-qr');
    await ev(`document.getElementById('qr-download').click()`);
    await waitFor(`__downloads.includes('keyfort-qr-github.png')`, 'png download');
    await ev(`document.getElementById('qr-close').click()`);
    if (await ev(`document.getElementById('qr-dialog').open || document.getElementById('qr-image').hasAttribute('src')`)) throw new Error('qr not cleared');
    await ev(`document.querySelector('#view-edit [data-back]').click()`);
  });

  await step('export all accounts as Google Authenticator QR codes', async () => {
    await ev(`document.getElementById('btn-settings').click(); document.getElementById('export-qr').click()`);
    await waitFor(`document.getElementById('dialog').open`, 'warning');
    await ev(submitDialog);
    await waitFor(`document.getElementById('qr-dialog').open`, 'qr dialog');
    const text = await ev(decodeShownQr);
    const parsed = await ev(`import('./lib/migration.js').then(m => m.parseMigrationUri(${JSON.stringify(text)}).accounts.map(a => a.issuer + '|' + a.label + '|' + a.secret).sort())`);
    const expected = await ev(`import('./lib/vault.js').then(async v => (await v.loadAccounts(await v.getUnlockedKey())).map(a => a.issuer + '|' + a.label + '|' + a.secret).sort())`);
    if (JSON.stringify(parsed) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(parsed)} vs ${JSON.stringify(expected)}`);
    await shot('13-export-qr');
    await ev(`document.getElementById('qr-download').click()`);
    await waitFor(`__downloads.some(n => /^keyfort-transfer-\\d{4}-\\d{2}-\\d{2}\\.png$/.test(n))`, 'transfer png');
    await ev(`document.getElementById('qr-close').click()`);
  });

  await step('Google Drive sync: connect, upload changes, disconnect and delete', async () => {
    await waitFor(visible('sync-off'), 'sync off');
    await ev(`window.__opened = null; document.getElementById('sync-connect').click()`);
    if ((await ev('window.__opened')) !== '/popup.html?full=1#connect-drive') throw new Error('popup did not hand sign-in to a tab');
    await ev(`document.body.classList.add('full'); document.getElementById('sync-connect').click()`);
    await waitFor(`document.getElementById('sync-text').textContent.startsWith('Synced')`, 'synced status');
    if ((await ev(`document.getElementById('sync-account').textContent`)) !== 'Google account: me@example.com') throw new Error('account not shown');
    const body = await ev(`[...__drive.files.values()][0].body`);
    if (!body.includes('"keyfort-sync"') || body.includes('JBSWY3DPEHPK3PXP')) throw new Error('drive file is not encrypted vault');
    await ev(`document.getElementById('toast').classList.remove('show'); document.getElementById('sync-card').scrollIntoView({ block: 'center' })`);
    await new Promise((r) => setTimeout(r, 300));
    await shot('14-sync-settings');
    // A change in the popup reaches Drive.
    const before = await ev(`[...__drive.files.values()][0].body`);
    await ev(`document.querySelector('#view-settings [data-back]').click()`);
    await ev(`${card('Corp VPN')}.querySelector('.edit').click()`);
    await ev(`document.getElementById('e-issuer').value = 'Corp VPN EU'; document.getElementById('edit-form').requestSubmit()`);
    await waitFor(`[...__drive.files.values()][0].body !== ${JSON.stringify(before)}`, 'upload after edit');
    // Disconnect and delete the copy in Drive.
    await ev(`document.getElementById('btn-settings').click(); document.getElementById('sync-disconnect').click()`);
    await waitFor(`document.getElementById('dialog').open`, 'confirm');
    await ev(submitDialog);
    await waitFor(`document.getElementById('dialog-title').textContent.includes('Delete the copy')`, 'delete question');
    await ev(submitDialog);
    await waitFor(`__drive.files.size === 0 && !document.getElementById('sync-off').hidden`, 'disconnected');
    await ev(`document.body.classList.remove('full')`);
    await ev(`document.querySelector('#view-settings [data-back]').click()`);
  });

  await step('lock, wrong PIN, unlock', async () => {
    await ev(`document.getElementById('btn-lock').click()`);
    await waitFor(visible('view-unlock'), 'unlock view');
    if (await ev(`chrome.storage.session.get('vaultKey').then(r => Boolean(r.vaultKey))`)) throw new Error('key still in session');
    if ((await ev(`document.getElementById('unlock-label').textContent`)) !== 'PIN') throw new Error('unlock asks for a password');
    await ev(`document.getElementById('unlock-pin').value = '0000'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`document.getElementById('unlock-error').textContent === 'Wrong PIN'`, 'wrong PIN error');
    await shot('07-unlock');
    await ev(`document.getElementById('unlock-pin').value = '2580'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`${rows}.length === 3`, 'rows after unlock');
  });

  await step('page reloads cleanly', async () => {
    await send('Page.reload');
    // Shim storage is in-page memory, so a reload resets it; just verify the page boots cleanly again.
    await waitFor(visible('view-setup'), 'setup after reload (fresh shim)');
  });

  await step('restore from Google Drive on a new computer', async () => {
    await ev(`(async () => {
      const c = await import('./lib/crypto.js');
      const accounts = [{ id: 'r1', type: 'totp', issuer: 'Restored', label: 'me', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 }];
      const { envelope } = await c.sealWithPassword('97531', { accounts, deleted: {}, orderAt: 0 }, 1000);
      __drive.files.set('f1', { name: 'keyfort-vault.json', body: JSON.stringify({ format: 'keyfort-sync', version: 1, envelope: { ...envelope, auth: 'pin' } }), modifiedTime: Date.now() });
    })()`);
    await ev(`window.__opened = null; document.getElementById('setup-drive').click()`);
    if ((await ev('window.__opened')) !== '/popup.html?full=1#restore-drive') throw new Error('popup did not hand restore to a tab');
    await ev(`document.body.classList.add('full'); document.getElementById('setup-drive').click()`);
    await waitFor(`document.getElementById('dialog').open && document.getElementById('dialog-title').textContent === 'Restore from Google Drive'`, 'PIN dialog');
    await ev(`document.querySelector('#dialog-inputs input').value = 'nope'; ${submitDialog}`);
    await waitFor(`document.getElementById('dialog-error').textContent === 'Wrong PIN'`, 'wrong PIN');
    if ((await ev(`document.querySelector('#dialog-inputs input').inputMode`)) !== 'numeric') throw new Error('PIN field without number keypad');
    await ev(`document.querySelector('#dialog-inputs input').value = '97531'; ${submitDialog}`);
    await waitFor(`${rows}.length === 1 && ${rows}[0].name === 'Restored · me'`, 'restored row');
    if (!(await ev(`chrome.storage.local.get('sync').then(r => r.sync.enabled)`))) throw new Error('sync not on after restore');
    await ev(`chrome.storage.local.clear(); document.body.classList.remove('full')`);
  });

  await step('auto-lock expiry is honoured on open', async () => {
    await ev(`(async () => {
      const v = await import('./lib/vault.js');
      await v.createVault('1234');
      await chrome.storage.session.set({ lastActivity: Date.now() - 16 * 60000 });
      return v.getUnlockedKey();
    })().then(k => k === null)`).then((locked) => { if (!locked) throw new Error('expired session not locked'); });
  });

  await step('backup round-trip and change PIN', async () => {
    const ok = await ev(`(async () => {
      const v = await import('./lib/vault.js');
      const accounts = [{ id: '1', type: 'totp', issuer: 'A', label: 'b', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 }];
      const backup = await v.createBackup('backup-pass', accounts);
      const back = await v.readBackup('backup-pass', JSON.parse(JSON.stringify(backup)));
      let wrong = false; try { await v.readBackup('nope', backup); } catch (e) { wrong = e.message === 'Wrong password'; }
      const key = await v.changePin('1234', '987654');
      await v.saveAccounts(key, accounts);
      await v.lock();
      const { accounts: reopened } = await v.unlock('987654');
      let oldFails = false; try { await v.unlock('1234'); } catch { oldFails = true; }
      return back[0].secret === 'JBSWY3DPEHPK3PXP' && wrong && reopened.length === 1 && oldFails;
    })()`);
    if (!ok) throw new Error('backup/PIN flow failed');
  });

  await step('a vault from 1.0 unlocks with its password once, then must get a PIN', async () => {
    const legacy = await ev(`(async () => {
      const c = await import('./lib/crypto.js');
      const accounts = [{ id: 'l1', type: 'totp', issuer: 'Legacy', label: 'me', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 }];
      return JSON.stringify((await c.sealWithPassword('old password', { accounts }, 1000)).envelope);
    })()`);
    await ev(`sessionStorage.setItem('__preloadLocal', JSON.stringify({ vault: ${legacy}, settings: { manualOrder: true } }))`);
    await send('Page.reload');
    await waitFor(`${visible('view-unlock')} && document.getElementById('unlock-label').textContent === 'Password'`, 'password unlock for 1.0 vault');
    await ev(`document.getElementById('unlock-pin').value = 'old password'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`document.getElementById('dialog').open && document.getElementById('dialog-title').textContent === 'Choose a PIN'`, 'choose PIN dialog');
    if (await ev(`!document.getElementById('dialog-cancel').hidden`)) throw new Error('PIN dialog can be cancelled');
    await shot('15-choose-pin');
    await ev(`{ const [a, b] = document.querySelectorAll('#dialog-inputs input'); a.value = '12'; b.value = '12'; } ${submitDialog}`);
    await waitFor(`document.getElementById('dialog-error').textContent === 'Use 4 to 8 digits'`, 'PIN rule');
    await ev(`{ const [a, b] = document.querySelectorAll('#dialog-inputs input'); a.value = '8642'; b.value = '8642'; } ${submitDialog}`);
    await waitFor(`${rows}.length === 1 && ${rows}[0].name === 'Legacy · me'`, 'accounts after PIN set');
    if (!(await ev(`chrome.storage.local.get('vault').then(r => r.vault.auth === 'pin')`))) throw new Error('vault not switched to PIN');
    await ev(`document.getElementById('btn-lock').click()`);
    await waitFor(`${visible('view-unlock')} && document.getElementById('unlock-label').textContent === 'PIN'`, 'PIN unlock after upgrade');
    await ev(`document.getElementById('unlock-pin').value = '8642'; document.getElementById('unlock-form').requestSubmit()`);
    await waitFor(`${rows}.length === 1`, 'unlocked with new PIN');
  });

  await step('full-tab mode: upload routes open a tab from popup', async () => {
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/popup.html` });
    await waitFor(visible('view-setup'), 'setup');
    await ev(`document.getElementById('setup-pin').value='2580'; document.getElementById('setup-confirm').value='2580'; document.getElementById('setup-form').requestSubmit()`);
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
