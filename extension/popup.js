import * as vault from './lib/vault.js';
import { codeForAccount, secondsRemaining, clearKeyCache } from './lib/totp.js';
import { makeAccount, parseOtpauthUri, buildOtpauthUri } from './lib/otpauth.js';
import { isMigrationUri, parseMigrationUri, buildMigrationUris } from './lib/migration.js';
import { decodeQrFromBlob, decodeQrFromDataUrl, QrScanner } from './lib/qr.js';
import { qrCanvas, canvasToPngBlob } from './lib/qrimage.js';
import { canonical } from './lib/syncmodel.js';
import * as sync from './lib/sync.js';
import * as drive from './lib/drive.js';

const $ = (id) => document.getElementById(id);
const isFull = new URLSearchParams(location.search).has('full');
const MIN_PASSWORD = 8; // backup files only
const VIEWS = ['setup', 'unlock', 'main', 'add', 'camera', 'edit', 'settings'];
const RING_CIRC = 2 * Math.PI * 10;

const ICONS = {
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
};
const RING_SVG =
  '<svg viewBox="0 0 26 26" aria-hidden="true"><circle class="track" cx="13" cy="13" r="10"/>' +
  `<circle class="bar" cx="13" cy="13" r="10" stroke-dasharray="${RING_CIRC}"/></svg>`;

const state = {
  key: null,
  accounts: [],
  view: null,
  rows: new Map(),
  editingId: null,
  tickTimer: null,
  ticking: false,
  scanner: null,
  layout: 'list',
  dragging: null,
  pendingRoute: location.hash.slice(1),
};

// ---------- small helpers ----------

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function iconButton(name, label) {
  const b = el('button', 'icon-btn');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return b;
}

function setError(id, message) {
  $(id).textContent = message || '';
}

let toastTimer;
function toast(message, ms = 2200) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

async function busy(button, label, fn) {
  // Option buttons contain an icon and title; only swap their subtitle line.
  const target = button.querySelector('small') || button;
  const old = target.textContent;
  button.disabled = true;
  target.textContent = label;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    target.textContent = old;
  }
}

const PIN_INPUT = { placeholder: 'PIN', inputMode: 'numeric', maxLength: 8, pin: true };

function pinProblem(pin, confirm) {
  if (!vault.PIN_PATTERN.test(pin)) return 'Use 4 to 8 digits';
  if (pin !== confirm) return "The PINs don't match";
  return '';
}

// Backup files keep a password: they can be copied anywhere, where a short PIN would be easy to guess.
function passwordProblem(password, confirm) {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters`;
  if (password !== confirm) return "The passwords don't match";
  return '';
}

function displayName(acc) {
  return acc.issuer || acc.label || 'account';
}

function formatCode(code) {
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  if (code.length >= 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  return code;
}

// Avatar colours that sit well with the royal blue/cream theme (all readable with white letters).
const AVATAR_COLORS = ['#014baa', '#5a6fb0', '#8a6a12', '#b4532a', '#2f7a68', '#6d4c8a', '#0e7490', '#a2394a', '#4f6b3a', '#9a5b13'];

function colorFor(text) {
  let h = 0;
  for (const ch of text.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Open this page in a full browser tab (needed for file pickers and the webcam). */
function openFullPage(route) {
  chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?full=1#${route}`) });
  window.close();
}

// ---------- dialog ----------

function ask({ title, message = '', inputs = [], okLabel = 'OK', cancelLabel = 'Cancel', danger = false, cancel = true, validate }) {
  const dlg = $('dialog');
  const form = $('dialog-form');
  const ok = $('dialog-ok');
  const cancelBtn = $('dialog-cancel');
  $('dialog-title').textContent = title;
  $('dialog-message').textContent = message;
  $('dialog-message').hidden = !message;
  setError('dialog-error', '');
  const box = $('dialog-inputs');
  box.replaceChildren();
  const fields = inputs.map((spec) => {
    const input = el('input');
    input.type = spec.type || 'password';
    if (spec.inputMode) input.inputMode = spec.inputMode;
    if (spec.maxLength) input.maxLength = spec.maxLength;
    if (spec.pin) input.classList.add('pin');
    input.placeholder = spec.placeholder || '';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', spec.placeholder || title);
    box.append(input);
    return input;
  });
  box.hidden = fields.length === 0;
  ok.textContent = okLabel;
  ok.classList.toggle('danger', danger);
  ok.classList.toggle('primary', !danger);
  cancelBtn.hidden = !cancel;
  cancelBtn.textContent = cancelLabel;

  return new Promise((resolve) => {
    const finish = (value) => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onCancel);
      dlg.close();
      resolve(value);
    };
    const onCancel = (e) => {
      e.preventDefault();
      finish(null);
    };
    const onSubmit = async (e) => {
      e.preventDefault();
      const values = fields.map((f) => f.value);
      if (validate) {
        ok.disabled = true;
        try {
          const problem = await validate(values);
          if (problem) return setError('dialog-error', problem);
        } catch (err) {
          return setError('dialog-error', err.message);
        } finally {
          ok.disabled = false;
        }
      }
      finish(values);
    };
    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onCancel);
    dlg.showModal();
    (fields[0] || ok).focus();
  });
}

// ---------- navigation ----------

function show(name) {
  if (state.view === 'camera' && name !== 'camera') stopCamera();
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== name;
  state.view = name;
  if (name === 'setup') $('setup-pin').focus();
  if (name === 'unlock') $('unlock-pin').focus();
  if (name === 'main' && state.accounts.length) $('search').focus();
}

for (const b of document.querySelectorAll('[data-back]')) {
  b.addEventListener('click', () => show(b.dataset.back));
}

async function onUnlocked() {
  // Older versions always showed accounts A–Z; keep that order the first time custom ordering exists.
  const settings = await vault.getSettings();
  if (!settings.manualOrder) {
    state.accounts = sortedAccounts();
    if (state.accounts.length) await persist();
    await vault.saveSettings({ manualOrder: true });
  }
  renderList();
  startTicking();
  syncInBackground();
  const route = state.pendingRoute;
  state.pendingRoute = '';
  if (isFull) history.replaceState(null, '', location.pathname + location.search);
  if (route === 'scan') openAdd('scan');
  else if (route === 'camera') startCamera();
  else if (route === 'restore') openSettings().then(() => toast('Choose “Restore from a backup file”', 3500));
  else if (route === 'connect-drive') openSettings().then(() => connectDrive($('sync-connect')));
  else if (route === 'reconnect-drive') openSettings().then(reconnectGoogle);
  else show('main');
}

function lockUi() {
  closeQr();
  state.key = null;
  state.accounts = [];
  clearKeyCache();
  stopTicking();
  state.rows.clear();
  $('account-list').replaceChildren();
  $('unlock-pin').value = '';
  setError('unlock-error', '');
  refreshUnlockView();
  show('unlock');
}

/** Vaults from before PINs unlock once with their old password, then switch to a PIN. */
async function refreshUnlockView() {
  const pin = await vault.usesPin();
  $('unlock-label').textContent = pin ? 'PIN' : 'Password';
  $('unlock-intro').textContent = pin
    ? 'Enter your PIN to see your codes.'
    : 'Keyfort now uses a PIN. Enter your old password one last time, then choose a PIN.';
  $('unlock-pin').inputMode = pin ? 'numeric' : 'text';
  $('unlock-pin').classList.toggle('pin', pin);
  $('forgot-pin').textContent = pin ? 'Forgot PIN?' : 'Forgot password?';
}

async function choosePin() {
  // Not optional: keep asking until a PIN is set (Esc closes the dialog, so ask again).
  let done = false;
  while (!done) {
    done = Boolean(
      await ask({
        title: 'Choose a PIN',
        message: 'Keyfort now unlocks with a PIN instead of a password. Choose a PIN of 4 to 8 digits. There is no way to recover a forgotten PIN.',
        inputs: [PIN_INPUT, { ...PIN_INPUT, placeholder: 'Confirm PIN' }],
        okLabel: 'Set PIN',
        cancel: false,
        validate: async ([pin, confirm]) => {
          const problem = pinProblem(pin, confirm);
          if (problem) return problem;
          state.key = await vault.setPin(state.key, pin);
          return '';
        },
      }),
    );
  }
  toast('PIN set. Use it to unlock Keyfort from now on.', 3500);
}

async function lockNow() {
  await vault.lock();
  lockUi();
}

const listKey = (list) => canonical(list.map(({ updatedAt, ...acc }) => acc));

// Saves run one after another, so a quick burst of moves can't land out of order.
let saveChain = Promise.resolve();
function persist() {
  const run = saveChain.then(async () => {
    const sent = listKey(state.accounts);
    const saved = await vault.saveAccounts(state.key, state.accounts);
    // The stored list can hold changes synced in meanwhile; show them unless the user moved on.
    if (listKey(state.accounts) === sent && listKey(saved) !== sent) {
      state.accounts = saved;
      renderList();
    }
    syncInBackground();
  });
  saveChain = run.catch(() => {});
  return run;
}

// ---------- setup / unlock ----------

$('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = $('setup-pin').value;
  const problem = pinProblem(pin, $('setup-confirm').value);
  if (problem) return setError('setup-error', problem);
  setError('setup-error', '');
  await busy(e.target.querySelector('[type=submit]'), 'Creating…', async () => {
    state.key = await vault.createVault(pin);
    state.accounts = [];
  });
  $('setup-pin').value = '';
  $('setup-confirm').value = '';
  await onUnlocked();
});

$('unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('unlock-pin');
  if (!input.value) return setError('unlock-error', `Enter your ${$('unlock-label').textContent}`);
  let needsPin = false;
  try {
    await busy(e.target.querySelector('[type=submit]'), 'Unlocking…', async () => {
      const result = await vault.unlock(input.value);
      state.key = result.key;
      state.accounts = result.accounts;
      needsPin = result.needsPin;
    });
  } catch (err) {
    setError('unlock-error', err.message);
    input.select();
    return;
  }
  input.value = '';
  setError('unlock-error', '');
  if (needsPin) await choosePin();
  await onUnlocked();
});

async function confirmErase() {
  const answer = await ask({
    title: 'Erase all data?',
    message:
      'This permanently deletes every account saved in Keyfort. You could lose access to sites that use these codes.\n\nType ERASE to confirm.',
    inputs: [{ type: 'text', placeholder: 'ERASE' }],
    okLabel: 'Erase everything',
    danger: true,
    validate: ([t]) => (t.trim().toUpperCase() === 'ERASE' ? '' : 'Type ERASE to confirm'),
  });
  if (!answer) return;
  if ((await sync.getState()).enabled) await sync.disconnect().catch(() => {});
  await vault.resetVault();
  lockUi();
  show('setup');
  toast('All data erased');
}

$('forgot-pin').addEventListener('click', confirmErase);

// ---------- code list ----------

function sortedAccounts() {
  return [...state.accounts].sort(
    (a, b) =>
      displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base' }) ||
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
  );
}

function buildRow(acc) {
  const li = el('li', 'account');
  li.tabIndex = 0;
  const title = displayName(acc);

  const avatar = el('div', 'avatar');
  avatar.textContent = (title.trim()[0] || '?').toUpperCase();
  avatar.style.background = colorFor(title);

  const info = el('div', 'info');
  const name = el('div', 'name');
  if (acc.issuer) {
    const strong = el('strong');
    strong.textContent = acc.issuer;
    name.append(strong);
    if (acc.label) name.append(` · ${acc.label}`);
  } else {
    name.textContent = acc.label;
  }
  name.title = acc.issuer && acc.label ? `${acc.issuer} · ${acc.label}` : title;
  const code = el('div', 'code');
  code.textContent = '––– –––';
  info.append(name, code);

  const side = el('div', 'side');
  const row = { el: li, code, account: acc, value: null, counter: null, ring: null };
  if (acc.type === 'hotp') {
    const next = iconButton('refresh', 'Next code');
    next.classList.add('timer');
    next.addEventListener('click', (ev) => {
      ev.stopPropagation();
      nextHotp(acc.id);
    });
    side.append(next);
  } else {
    const ring = el('div', 'ring timer');
    ring.innerHTML = RING_SVG;
    const seconds = el('span');
    ring.append(seconds);
    side.append(ring);
    row.ring = ring;
    row.ringBar = ring.querySelector('.bar');
    row.ringText = seconds;
  }
  const actions = el('div', 'row-actions');
  const up = iconButton('up', 'Move up');
  const down = iconButton('down', 'Move down');
  const edit = iconButton('edit', 'Rename or edit');
  up.classList.add('move-up');
  down.classList.add('move-down');
  edit.classList.add('edit');
  up.addEventListener('click', (ev) => {
    ev.stopPropagation();
    moveAccount(acc.id, -1, 'move-up');
  });
  down.addEventListener('click', (ev) => {
    ev.stopPropagation();
    moveAccount(acc.id, 1, 'move-down');
  });
  edit.addEventListener('click', (ev) => {
    ev.stopPropagation();
    openEdit(acc.id);
  });
  actions.append(up, down, edit);
  side.append(actions);
  row.up = up;
  row.down = down;

  li.dataset.id = acc.id;
  li.draggable = true;
  li.append(avatar, info, side);
  li.setAttribute('aria-label', `${name.title}. Press Enter to copy the code, Alt+Up or Alt+Down to move.`);
  li.addEventListener('click', () => copyCode(acc.id));
  li.addEventListener('keydown', (ev) => {
    if (ev.target !== li) return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      copyCode(acc.id);
    } else if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault();
      moveAccount(acc.id, ev.key === 'ArrowUp' ? -1 : 1, null);
    }
  });
  li.addEventListener('dragstart', (ev) => {
    state.dragging = { id: acc.id, before: state.accounts.map((a) => a.id).join() };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', acc.id);
    requestAnimationFrame(() => li.classList.add('dragging'));
  });
  li.addEventListener('dragend', () => finishDrag());
  row.search = `${acc.issuer} ${acc.label}`.toLowerCase();
  return row;
}

function renderList() {
  const list = $('account-list');
  // Keep already-computed codes so re-rendering (e.g. after a move) doesn't flash placeholders.
  const previous = new Map([...state.rows].map(([id, r]) => [id, r]));
  list.replaceChildren();
  state.rows.clear();
  state.accounts.forEach((acc, i) => {
    const row = buildRow(acc);
    const old = previous.get(acc.id);
    if (old?.value && old.account.secret === acc.secret && old.account.counter === acc.counter) {
      row.value = old.value;
      row.counter = old.counter;
      row.code.textContent = formatCode(old.value);
    }
    row.up.disabled = i === 0;
    row.down.disabled = i === state.accounts.length - 1;
    list.append(row.el);
    state.rows.set(acc.id, row);
  });
  applyFilter();
  tick();
}

function visibleRows() {
  return [...state.rows.values()].filter((r) => !r.el.hidden);
}

function applyFilter() {
  const q = $('search').value.trim().toLowerCase();
  // Reordering a filtered list is confusing, so it's switched off while searching.
  $('account-list').classList.toggle('filtering', Boolean(q));
  for (const row of state.rows.values()) {
    row.el.hidden = Boolean(q) && !row.search.includes(q);
    row.el.draggable = !q;
  }
  const hasAccounts = state.accounts.length > 0;
  $('empty').hidden = hasAccounts;
  $('search').parentElement.hidden = !hasAccounts;
  $('no-results').hidden = !hasAccounts || visibleRows().length > 0;
}

async function updateRow(row, now) {
  const acc = row.account;
  try {
    const counter = acc.type === 'hotp' ? acc.counter : Math.floor(now / 1000 / acc.period);
    if (row.counter !== counter) {
      row.counter = counter;
      row.value = await codeForAccount(acc, now);
      row.code.textContent = formatCode(row.value);
    }
    if (row.ring) {
      const remaining = secondsRemaining(acc.period, now);
      row.ringBar.style.transition = remaining === acc.period ? 'none' : '';
      row.ringBar.style.strokeDashoffset = String(RING_CIRC * (1 - remaining / acc.period));
      row.ringText.textContent = String(remaining);
      const expiring = remaining <= 5;
      row.ring.classList.toggle('expiring', expiring);
      row.code.classList.toggle('expiring', expiring);
    }
  } catch (err) {
    row.value = null;
    row.code.textContent = 'Invalid key';
    console.error(err);
  }
}

async function tick() {
  if (!state.key || state.ticking) return;
  state.ticking = true;
  try {
    const now = Date.now();
    await Promise.all([...state.rows.values()].map((row) => updateRow(row, now)));
  } finally {
    state.ticking = false;
  }
}

function startTicking() {
  stopTicking();
  state.tickTimer = setInterval(tick, 500);
}

function stopTicking() {
  clearInterval(state.tickTimer);
  state.tickTimer = null;
}

async function copyCode(id) {
  const row = state.rows.get(id);
  if (!row?.value) return;
  try {
    await navigator.clipboard.writeText(row.value);
  } catch {
    return toast("Couldn't copy the code");
  }
  row.el.classList.add('copied');
  setTimeout(() => row.el.classList.remove('copied'), 600);
  toast(`Copied code for ${displayName(row.account)}`);
}

async function nextHotp(id) {
  const acc = state.accounts.find((a) => a.id === id);
  if (!acc) return;
  acc.counter += 1;
  await persist();
  const row = state.rows.get(id);
  if (row) await updateRow(row, Date.now());
  copyCode(id);
}

// ---------- ordering ----------

async function moveAccount(id, delta, refocusClass) {
  if ($('search').value.trim()) return;
  const i = state.accounts.findIndex((a) => a.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.accounts.length) return;
  [state.accounts[i], state.accounts[j]] = [state.accounts[j], state.accounts[i]];
  renderList();
  const row = state.rows.get(id);
  const button = refocusClass && row.el.querySelector(`.${refocusClass}`);
  (button && !button.disabled ? button : row.el).focus();
  row.el.scrollIntoView({ block: 'nearest' });
  await persist();
}

const list = $('account-list');
list.addEventListener('dragover', (ev) => {
  if (!state.dragging) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'move';
  const dragged = state.rows.get(state.dragging.id)?.el;
  const target = ev.target.closest('.account');
  if (!dragged || !target || target === dragged) return;
  const r = target.getBoundingClientRect();
  const after = state.layout === 'grid' ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2;
  if (after ? target.nextElementSibling !== dragged : target.previousElementSibling !== dragged) {
    target[after ? 'after' : 'before'](dragged);
  }
});
list.addEventListener('drop', (ev) => {
  if (!state.dragging) return;
  ev.preventDefault();
  state.dragging.dropped = true;
});

async function finishDrag() {
  const drag = state.dragging;
  state.dragging = null;
  if (!drag) return;
  // Esc or dropping outside the list: put the card back where it was.
  if (!drag.dropped) return renderList();
  const ids = [...list.children].map((li) => li.dataset.id);
  if (ids.join() === drag.before) return renderList();
  const byId = new Map(state.accounts.map((a) => [a.id, a]));
  state.accounts = ids.map((id) => byId.get(id)).filter(Boolean);
  renderList();
  await persist();
}

$('sort-az').addEventListener('click', async () => {
  if (state.accounts.length < 2) return toast('Nothing to sort yet');
  state.accounts = sortedAccounts();
  renderList();
  await persist();
  toast('Accounts sorted A–Z');
});

// ---------- layout ----------

function applyLayout(layout) {
  state.layout = layout === 'grid' ? 'grid' : 'list';
  document.body.dataset.layout = state.layout;
  const next = state.layout === 'grid' ? 'list' : 'grid';
  const label = `Switch to ${next} view`;
  const b = $('btn-layout');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[next]}</svg>`;
}

$('btn-layout').addEventListener('click', async () => {
  applyLayout(state.layout === 'grid' ? 'list' : 'grid');
  await vault.saveSettings({ layout: state.layout });
});

$('btn-open-tab').addEventListener('click', () => openFullPage('codes'));

// ---------- theme (applied by theme.js; these controls just change the preference) ----------

function updateThemeControls() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  const b = $('btn-theme');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[dark ? 'sun' : 'moon']}</svg>`;
  $('s-theme').value = window.otpTheme.preference();
}

$('btn-theme').addEventListener('click', () => {
  window.otpTheme.set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});
$('s-theme').addEventListener('change', () => window.otpTheme.set($('s-theme').value));
window.addEventListener('themechange', updateThemeControls);
updateThemeControls();

$('search').addEventListener('input', applyFilter);
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const first = visibleRows()[0];
    if (first) copyCode(first.account.id);
  }
});
$('btn-add').addEventListener('click', () => openAdd('scan'));
$('btn-add-empty').addEventListener('click', () => openAdd('scan'));
$('btn-settings').addEventListener('click', () => openSettings());
$('btn-lock').addEventListener('click', lockNow);

// ---------- importing ----------

function fingerprint(acc) {
  return `${acc.type}:${acc.secret}`;
}

/** Parse text containing otpauth:// and/or otpauth-migration:// links, one per line. */
function parseLinks(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error('Paste at least one link');
  const result = { accounts: [], skipped: [], moreBatches: null };
  const prefix = (i) => (lines.length > 1 ? `Line ${i + 1}: ` : '');
  lines.forEach((line, i) => {
    try {
      if (isMigrationUri(line)) {
        const r = parseMigrationUri(line);
        result.accounts.push(...r.accounts);
        result.skipped.push(...r.skipped);
        if (r.batchIndex + 1 < r.batchSize) result.moreBatches = { index: r.batchIndex + 1, size: r.batchSize };
      } else if (/^otpauth:\/\//i.test(line)) {
        result.accounts.push(parseOtpauthUri(line));
      } else {
        result.skipped.push(`${prefix(i)}not an otpauth:// link`);
      }
    } catch (err) {
      result.skipped.push(`${prefix(i)}${err.message}`);
    }
  });
  return result;
}

function parseScanned(text) {
  if (!/^otpauth(-migration)?:\/\//i.test(text.trim())) {
    throw new Error("That QR code isn't a two-factor setup code.");
  }
  return parseLinks(text);
}

/** Add parsed accounts (skipping duplicates), save, and return a summary. */
async function addParsed(parsed) {
  if (!parsed.accounts.length) throw new Error(parsed.skipped[0] || 'No accounts found');
  const existing = new Set(state.accounts.map(fingerprint));
  let added = 0;
  let dupes = 0;
  for (const acc of parsed.accounts) {
    const fp = fingerprint(acc);
    if (existing.has(fp)) {
      dupes++;
      continue;
    }
    existing.add(fp);
    state.accounts.push(acc);
    added++;
  }
  if (added) {
    await persist();
    renderList();
  }
  let message = added ? `Added ${added} account${added === 1 ? '' : 's'}` : 'Nothing new to add';
  if (dupes) message += ` · ${dupes} already saved`;
  if (parsed.skipped.length) message += ` · ${parsed.skipped.length} skipped`;
  return { message, skipped: parsed.skipped, moreBatches: parsed.moreBatches };
}

async function finishImport(summary) {
  if (summary.moreBatches) {
    openAdd('scan');
    toast(`${summary.message}. Now scan QR code ${summary.moreBatches.index + 1} of ${summary.moreBatches.size}.`, 5000);
  } else {
    show('main');
    toast(summary.message, 3500);
  }
  if (summary.skipped.length) {
    await ask({ title: 'Some accounts were skipped', message: summary.skipped.join('\n'), cancel: false });
  }
}

async function importScannedText(text) {
  await finishImport(await addParsed(parseScanned(text)));
}

// ---------- add view ----------

function selectTab(name) {
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
  const first = document.querySelector(`[data-panel="${name}"] input, [data-panel="${name}"] textarea`);
  first?.focus();
}

function openAdd(tab = 'scan') {
  for (const id of ['scan-error', 'manual-error', 'link-error']) setError(id, '');
  show('add');
  selectTab(tab);
}

for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => selectTab(b.dataset.tab));
}

async function withScan(button, fn) {
  setError('scan-error', '');
  try {
    await busy(button, 'Scanning…', fn);
  } catch (err) {
    setError('scan-error', err.message);
  }
}

$('scan-page').addEventListener('click', (e) => {
  const button = e.currentTarget;
  withScan(button, async () => {
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab({ format: 'png' });
    } catch {
      throw new Error("This tab can't be scanned. Browser pages such as chrome:// and the Web Store are off-limits.");
    }
    const text = await decodeQrFromDataUrl(dataUrl);
    if (!text) throw new Error('No QR code found. Make sure the whole code is visible on screen, then try again.');
    await importScannedText(text);
  });
});

$('scan-image').addEventListener('click', () => {
  if (!isFull) return openFullPage('scan');
  $('image-input').click();
});

async function scanImageFile(file, button) {
  await withScan(button, async () => {
    const text = await decodeQrFromBlob(file);
    if (!text) throw new Error('No QR code found in that image.');
    await importScannedText(text);
  });
}

$('image-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) await scanImageFile(file, $('scan-image'));
});

const dropzone = $('dropzone');
dropzone.addEventListener('click', () => $('image-input').click());
for (const type of ['dragenter', 'dragover']) {
  dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    dropzone.classList.add('over');
  });
}
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('over'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('over');
  const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
  if (file) scanImageFile(file, $('scan-image'));
  else setError('scan-error', 'Drop an image file');
});

document.addEventListener('paste', async (e) => {
  if (!state.key || !['main', 'add'].includes(state.view)) return;
  const image = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (image) {
    e.preventDefault();
    if (state.view !== 'add') openAdd('scan');
    return scanImageFile(image.getAsFile(), $('scan-image'));
  }
  const text = e.clipboardData?.getData('text') || '';
  if (e.target.closest?.('#manual-form, #link-form')) return;
  if (/^otpauth(-migration)?:\/\//i.test(text.trim())) {
    e.preventDefault();
    try {
      await finishImport(await addParsed(parseLinks(text)));
    } catch (err) {
      toast(err.message, 4000);
    }
  }
});

$('scan-camera').addEventListener('click', () => {
  if (!isFull) return openFullPage('camera');
  startCamera();
});

$('m-type').addEventListener('change', () => {
  const hotp = $('m-type').value === 'hotp';
  $('m-period-wrap').hidden = hotp;
  $('m-counter-wrap').hidden = !hotp;
});

$('manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const acc = makeAccount({
      type: $('m-type').value,
      issuer: $('m-issuer').value,
      label: $('m-label').value,
      secret: $('m-secret').value,
      algorithm: $('m-algorithm').value,
      digits: $('m-digits').value,
      period: $('m-period').value,
      counter: $('m-counter').value,
    });
    await finishImport(await addParsed({ accounts: [acc], skipped: [] }));
    e.target.reset();
    $('m-type').dispatchEvent(new Event('change'));
  } catch (err) {
    setError('manual-error', err.message);
  }
});

$('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await finishImport(await addParsed(parseLinks($('link-input').value)));
    $('link-input').value = '';
  } catch (err) {
    setError('link-error', err.message);
  }
});

// ---------- webcam ----------

async function startCamera() {
  show('camera');
  const status = $('camera-status');
  status.textContent = 'Starting camera…';
  const seen = new Set();
  const scanner = new QrScanner($('camera-video'), async (text) => {
    if (seen.has(text)) return;
    seen.add(text);
    try {
      const summary = await addParsed(parseScanned(text));
      if (summary.moreBatches) {
        status.textContent = `${summary.message}. Now show QR code ${summary.moreBatches.index + 1} of ${summary.moreBatches.size}.`;
        return;
      }
      stopCamera();
      await finishImport(summary);
    } catch (err) {
      status.textContent = `${err.message} Still scanning…`;
    }
  });
  state.scanner = scanner;
  try {
    await scanner.start();
    status.textContent = 'Hold the QR code inside the frame.';
  } catch (err) {
    if (err.name === 'NotAllowedError') status.textContent = 'Camera access was blocked. Allow it using the camera icon in the address bar, then reload this page.';
    else if (err.name === 'NotFoundError') status.textContent = 'No camera was found.';
    else status.textContent = `Couldn't start the camera: ${err.message}`;
  }
}

function stopCamera() {
  state.scanner?.stop();
  state.scanner = null;
}

// ---------- edit ----------

function editingAccount() {
  return state.accounts.find((a) => a.id === state.editingId);
}

function openEdit(id) {
  state.editingId = id;
  const acc = editingAccount();
  if (!acc) return;
  $('e-issuer').value = acc.issuer;
  $('e-label').value = acc.label;
  $('e-details').textContent =
    acc.type === 'hotp'
      ? `Counter-based · ${acc.algorithm} · ${acc.digits} digits · counter ${acc.counter}`
      : `Time-based · ${acc.algorithm} · ${acc.digits} digits · new code every ${acc.period}s`;
  $('e-secret').hidden = true;
  $('e-secret').textContent = '';
  $('e-show-secret').hidden = false;
  $('e-copy-link').hidden = true;
  setError('edit-error', '');
  show('edit');
  $('e-issuer').focus();
}

$('edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const acc = editingAccount();
  if (!acc) return show('main');
  const issuer = $('e-issuer').value.trim();
  const label = $('e-label').value.trim();
  if (!issuer && !label) return setError('edit-error', 'Enter an issuer or an account name');
  acc.issuer = issuer;
  acc.label = label;
  await persist();
  renderList();
  show('main');
  toast('Saved');
});

$('e-show-secret').addEventListener('click', () => {
  const acc = editingAccount();
  if (!acc) return;
  $('e-secret').textContent = acc.secret.match(/.{1,4}/g).join(' ');
  $('e-secret').hidden = false;
  $('e-show-secret').hidden = true;
  $('e-copy-link').hidden = false;
});

$('e-copy-link').addEventListener('click', async () => {
  const acc = editingAccount();
  if (!acc) return;
  await navigator.clipboard.writeText(buildOtpauthUri(acc));
  toast('otpauth link copied');
});

$('edit-delete').addEventListener('click', async () => {
  const acc = editingAccount();
  if (!acc) return;
  const ok = await ask({
    title: `Delete ${displayName(acc)}?`,
    message:
      "You won't be able to get codes for this account any more. Turn off two-factor authentication on the site, or move it to another app, first.",
    okLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  state.accounts = state.accounts.filter((a) => a.id !== acc.id);
  await persist();
  renderList();
  show('main');
  toast('Account deleted');
});

// ---------- settings ----------

async function openSettings() {
  const settings = await vault.getSettings();
  $('s-autolock').value = String(settings.autoLockMinutes);
  for (const id of ['p-current', 'p-new', 'p-confirm']) $(id).value = '';
  setError('pin-error', '');
  show('settings');
}

$('s-autolock').addEventListener('change', async () => {
  await vault.saveSettings({ autoLockMinutes: Number($('s-autolock').value) });
  await vault.touch();
  toast('Auto-lock updated');
});

$('pin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const problem = pinProblem($('p-new').value, $('p-confirm').value);
  if (problem) return setError('pin-error', problem);
  try {
    await busy(e.target.querySelector('[type=submit]'), 'Changing…', async () => {
      state.key = await vault.changePin($('p-current').value, $('p-new').value);
    });
  } catch (err) {
    return setError('pin-error', err.message === 'Wrong PIN' ? 'Your current PIN is incorrect' : err.message);
  }
  for (const id of ['p-current', 'p-new', 'p-confirm']) $(id).value = '';
  setError('pin-error', '');
  toast('PIN changed');
  syncInBackground();
});

$('backup-export').addEventListener('click', async (e) => {
  if (!state.accounts.length) return toast('There are no accounts to back up yet');
  const button = e.currentTarget;
  const answer = await ask({
    title: 'Export encrypted backup',
    message: "Choose a password of at least 8 characters for the backup file. You'll need it to restore. Backup files can be copied anywhere, so they use a password rather than your PIN.",
    inputs: [{ placeholder: 'Backup password' }, { placeholder: 'Confirm backup password' }],
    okLabel: 'Export',
    validate: ([a, b]) => passwordProblem(a, b),
  });
  if (!answer) return;
  await busy(button, 'Encrypting…', async () => {
    const backup = await vault.createBackup(answer[0], state.accounts);
    download(`keyfort-backup-${today()}.json`, JSON.stringify(backup, null, 2), 'application/json');
  });
  toast('Backup exported');
});

$('backup-import').addEventListener('click', () => {
  if (!isFull) return openFullPage('restore');
  $('backup-input').click();
});

$('backup-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const text = await file.text();
  let backup = null;
  try {
    backup = JSON.parse(text);
  } catch {
    /* not JSON: try plain otpauth links below */
  }
  try {
    if (vault.isBackup(backup)) {
      let restored = null;
      const answer = await ask({
        title: 'Restore backup',
        message: `Enter the password for ${file.name}.`,
        inputs: [{ placeholder: 'Backup password' }],
        okLabel: 'Restore',
        validate: async ([pw]) => {
          restored = await vault.readBackup(pw, backup);
          return '';
        },
      });
      if (!answer) return;
      const accounts = [];
      const skipped = [];
      for (const a of restored) {
        try {
          accounts.push(makeAccount(a));
        } catch (err) {
          skipped.push(`${displayName(a)}: ${err.message}`);
        }
      }
      await finishImport(await addParsed({ accounts, skipped }));
    } else if (/otpauth(-migration)?:\/\//i.test(text)) {
      await finishImport(await addParsed(parseLinks(text)));
    } else {
      throw new Error('This file is not a Keyfort backup or a list of otpauth:// links');
    }
  } catch (err) {
    toast(err.message, 4000);
  }
});

$('export-plain').addEventListener('click', async () => {
  if (!state.accounts.length) return toast('There are no accounts to export yet');
  const ok = await ask({
    title: 'Export without encryption?',
    message:
      'The file will contain every secret key in readable form. Anyone who gets it can generate your codes. Delete it as soon as you have imported it elsewhere.',
    okLabel: 'Export anyway',
    danger: true,
  });
  if (!ok) return;
  download(`keyfort-export-${today()}.txt`, `${state.accounts.map(buildOtpauthUri).join('\n')}\n`, 'text/plain');
});

$('reset-vault').addEventListener('click', confirmErase);

// ---------- QR export ----------

const qr = { items: [], index: 0, canvas: null };

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'account';
}

function renderQr() {
  const item = qr.items[qr.index];
  qr.canvas = qrCanvas(item.text, item.caption, { ecc: item.ecc });
  $('qr-image').src = qr.canvas.toDataURL('image/png');
  $('qr-image').alt = item.caption.join(', ');
  $('qr-page').textContent = `QR code ${qr.index + 1} of ${qr.items.length}`;
  $('qr-prev').disabled = qr.index === 0;
  $('qr-next').disabled = qr.index === qr.items.length - 1;
}

function showQr({ title, hint, items }) {
  qr.items = items;
  qr.index = 0;
  $('qr-title').textContent = title;
  $('qr-hint').textContent = hint;
  $('qr-pager').hidden = items.length < 2;
  $('qr-download-all').hidden = items.length < 2;
  renderQr();
  $('qr-dialog').showModal();
  $('qr-download').focus();
}

function closeQr() {
  // Drop the images: they contain secret keys.
  qr.items = [];
  qr.canvas = null;
  $('qr-image').removeAttribute('src');
  if ($('qr-dialog').open) $('qr-dialog').close();
}

async function downloadQr(index) {
  const item = qr.items[index];
  const canvas = index === qr.index ? qr.canvas : qrCanvas(item.text, item.caption, { ecc: item.ecc });
  download(item.filename, await canvasToPngBlob(canvas), 'image/png');
}

$('qr-prev').addEventListener('click', () => {
  qr.index = Math.max(0, qr.index - 1);
  renderQr();
});
$('qr-next').addEventListener('click', () => {
  qr.index = Math.min(qr.items.length - 1, qr.index + 1);
  renderQr();
});
$('qr-close').addEventListener('click', closeQr);
$('qr-dialog').addEventListener('close', closeQr);
$('qr-download').addEventListener('click', () => downloadQr(qr.index));
$('qr-download-all').addEventListener('click', async () => {
  for (let i = 0; i < qr.items.length; i++) {
    await downloadQr(i);
    await new Promise((r) => setTimeout(r, 250)); // Chrome drops downloads started too quickly
  }
  toast(`Downloaded ${qr.items.length} images`);
});

$('e-show-qr').addEventListener('click', () => {
  const acc = editingAccount();
  if (!acc) return;
  showQr({
    title: displayName(acc),
    hint: 'Scan this with any authenticator app to add the account there. Anyone with this code can generate your codes, so delete downloaded copies once you have used them.',
    items: [
      {
        text: buildOtpauthUri(acc),
        caption: [acc.issuer || acc.label, acc.issuer ? acc.label : ''].filter(Boolean),
        filename: `keyfort-qr-${slug(displayName(acc))}.png`,
        ecc: 'M',
      },
    ],
  });
});

$('export-qr').addEventListener('click', async () => {
  if (!state.accounts.length) return toast('There are no accounts to export yet');
  const ok = await ask({
    title: 'Export as QR codes?',
    message:
      'The QR codes contain every secret key. Anyone who sees or gets the images can generate your codes. Only show them to your own phone, and delete downloaded images after importing them.',
    okLabel: 'Show QR codes',
    danger: true,
  });
  if (!ok) return;
  const { uris, unsupported } = buildMigrationUris(state.accounts);
  const unsupportedNote = unsupported.length
    ? `\n\nNot included (Google Authenticator's format can't hold their settings): ${unsupported.map(displayName).join(', ')}. Use “Show QR code” on each account's edit screen instead.`
    : '';
  if (!uris.length) {
    return ask({ title: 'Nothing to export', message: unsupportedNote.trim(), cancel: false });
  }
  const count = state.accounts.length - unsupported.length;
  showQr({
    title: `Export ${count} account${count === 1 ? '' : 's'}`,
    hint:
      `In Google Authenticator choose Transfer accounts → Import accounts and scan ${uris.length > 1 ? 'each code in turn' : 'this code'}. Other apps that import Google Authenticator exports work too.` +
      unsupportedNote,
    items: uris.map((text, i) => ({
      text,
      caption: ['Keyfort export', uris.length > 1 ? `QR code ${i + 1} of ${uris.length}` : today()],
      filename: `keyfort-transfer-${today()}${uris.length > 1 ? `-${i + 1}-of-${uris.length}` : ''}.png`,
      ecc: 'L',
    })),
  });
});

// ---------- Google Drive sync ----------

function timeAgo(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return new Date(ms).toLocaleDateString();
}

let syncView = { enabled: false };
function renderSync(st = { enabled: false }) {
  syncView = st || { enabled: false };
  const on = Boolean(syncView.enabled);
  $('sync-off').hidden = on;
  $('sync-on').hidden = !on;
  const status = syncView.status;
  let text = 'Turning on…';
  let dot = 'busy';
  if (status === 'ok') {
    text = syncView.lastSync ? `Synced ${timeAgo(syncView.lastSync)}` : 'Synced';
    dot = 'ok';
  } else if (status === 'error') {
    text = `Last sync failed: ${syncView.error}`;
    dot = 'bad';
  } else if (status === 'needs-pin') {
    text = 'Paused: enter the PIN from your other computer';
    dot = 'bad';
  } else if (status === 'signed-out') {
    text = 'Paused: sign in to Google again';
    dot = 'bad';
  }
  $('sync-text').textContent = text;
  $('sync-dot').className = `dot ${dot}`;
  $('sync-account').textContent = syncView.email ? `Google account: ${syncView.email}` : '';

  const banner = on && (status === 'needs-pin' || status === 'signed-out');
  $('sync-banner').hidden = !banner;
  if (banner) {
    $('sync-banner-text').textContent =
      status === 'needs-pin' ? 'Sync paused: your Keyfort PIN was changed on another computer.' : 'Sync paused: Google sign-in expired.';
    $('sync-banner-btn').textContent = status === 'needs-pin' ? 'Enter PIN' : 'Sign in';
  }
}

function syncInBackground() {
  if (!state.key || !syncView.enabled) return;
  sync.requestSync().catch((err) => console.warn('sync failed', err));
}

/** Ask for the PIN of the copy in Drive and merge it in. Returns true if done. */
async function askDrivePin(connecting) {
  const answer = await ask({
    title: connecting ? 'Keyfort is already in this Google Drive' : 'Enter your Keyfort PIN',
    message: connecting
      ? 'Enter the Keyfort PIN you use on your other computer. Its accounts will be merged with the ones here, and this computer will use that PIN from now on.'
      : 'Your Keyfort PIN was changed on another computer. Enter the new PIN to keep syncing. This computer will use it from now on.',
    inputs: [{ ...PIN_INPUT, placeholder: 'PIN from your other computer' }],
    okLabel: connecting ? 'Merge and sync' : 'Continue',
    validate: async ([pw]) => {
      if (!pw) return 'Enter the PIN';
      const result = await sync.joinWithPin(state.key, pw);
      if (result) {
        state.key = result.key;
        state.accounts = result.accounts;
        renderList();
      }
      return '';
    },
  });
  return Boolean(answer);
}

// Google's sign-in window takes focus, and Chrome closes the toolbar popup when it loses focus, which
// would cut the flow off halfway. So sign-in steps run in a full tab (checked via the body class, which
// init sets for ?full pages).
const inTab = () => document.body.classList.contains('full');

/**
 * Browsers that hide chrome.identity (e.g. Brave with "Allow Google login for extensions" off) sign in
 * through an ordinary tab, which needs a permission
 * the user grants once. The dialog's button supplies the click the permission prompt requires.
 */
async function allowTabSignIn() {
  if (!(await drive.needsTabPermission())) return true;
  const ok = await ask({
    title: 'Allow Google sign-in',
    message:
      "This browser doesn't have Chrome's built-in sign-in for extensions, so Keyfort signs in to Google in a normal tab instead.\n\n" +
      `After you click Continue, a small box opens under the address bar asking to let Keyfort read ${chrome.runtime.id}.chromiumapp.org, where Google sends you back after signing in. Click Allow there. Keyfort only uses it to receive the sign-in, then closes the tab.\n\n` +
      "In Brave you can skip this step by turning on \"Allow Google login for extensions\" in Settings → Extensions.",
    okLabel: 'Continue',
  });
  if (!ok) return false;
  // The browser's prompt is small and sits up by the address bar; point at it until it's answered.
  const hint = document.createElement('div');
  hint.className = 'perm-hint';
  hint.setAttribute('role', 'status');
  const card = document.createElement('div');
  const arrow = document.createElement('b');
  arrow.textContent = '↑';
  card.append(arrow, 'Click Allow in the box your browser opened under the address bar to continue signing in to Google.');
  hint.append(card);
  document.body.append(hint);
  let allowed;
  try {
    allowed = await drive.requestTabPermission();
  } finally {
    hint.remove();
  }
  if (allowed) return true;
  toast('Google sign-in needs that permission in this browser', 4000);
  return false;
}

async function connectDrive(button) {
  if (!inTab()) return openFullPage('connect-drive');
  if (!(await allowTabSignIn())) return;
  return busy(button, 'Connecting…', async () => {
    try {
      const result = await sync.connect();
      if (result !== 'needs-pin') return toast(result === 'uploaded' ? 'Google Drive sync is on' : 'Synced with Google Drive', 3000);
      if (await askDrivePin(true)) return toast('Merged and synced with Google Drive', 3000);
      const replace = await ask({
        title: 'Replace the copy in Google Drive?',
        message:
          "If you've forgotten the other computer's PIN, you can replace the copy in Google Drive with this computer's accounts. The accounts stored in Drive will be lost.",
        okLabel: 'Replace Drive copy',
        cancelLabel: "Don't connect",
        danger: true,
      });
      if (replace) {
        await sync.replaceRemote();
        toast('Google Drive sync is on', 3000);
      } else {
        await sync.disconnect();
      }
    } catch (err) {
      toast(err.message, 5000);
    }
  });
}

$('sync-connect').addEventListener('click', (e) => connectDrive(e.currentTarget));

$('sync-now').addEventListener('click', (e) => {
  busy(e.currentTarget, 'Syncing…', async () => {
    const st = await sync.requestSync();
    if (st.status === 'ok') toast('Synced');
    else if (st.status === 'needs-pin') await askDrivePin(false);
    else if (st.status === 'signed-out') await reconnectGoogle();
    else toast(st.error || 'Sync failed', 5000);
  });
});

async function reconnectGoogle() {
  if (!inTab()) return openFullPage('reconnect-drive');
  if (!(await allowTabSignIn())) return;
  try {
    await sync.signIn();
    const st = await sync.requestSync();
    toast(st.status === 'ok' ? 'Synced' : st.error || 'Sync failed', 3500);
  } catch (err) {
    toast(err.message, 5000);
  }
}

$('sync-banner-btn').addEventListener('click', async () => {
  if (syncView.status === 'needs-pin') {
    if (await askDrivePin(false)) toast('Synced with Google Drive');
  } else {
    await reconnectGoogle();
  }
});

$('sync-disconnect').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const ok = await ask({
    title: 'Disconnect Google Drive?',
    message: 'Sync stops on this computer and Keyfort loses access to your Google account. Your accounts stay on this computer.',
    okLabel: 'Disconnect',
  });
  if (!ok) return;
  const remove = await ask({
    title: 'Delete the copy in Google Drive?',
    message:
      'Keyfort keeps an encrypted copy of your vault in a hidden folder of your Google Drive. Delete it if you no longer sync any computer. Other computers still connected will upload theirs again.',
    okLabel: 'Delete it',
    cancelLabel: 'Keep it',
    danger: true,
  });
  await busy(button, 'Disconnecting…', async () => {
    try {
      await sync.disconnect({ deleteRemote: Boolean(remove) });
      toast(remove ? 'Disconnected and deleted the Drive copy' : 'Disconnected from Google Drive', 3000);
    } catch (err) {
      toast(err.message, 5000);
    }
  });
});

async function restoreFromDrive(button) {
  if (!inTab()) return openFullPage('restore-drive');
  if (!(await allowTabSignIn())) return;
  return busy(button, 'Connecting…', async () => {
    let remote;
    try {
      remote = await sync.findRemoteForRestore();
    } catch (err) {
      return toast(err.message, 5000);
    }
    if (!remote) {
      await sync.disconnect().catch(() => {});
      return ask({
        title: 'Nothing to restore',
        message: 'This Google account has no Keyfort data. Create a vault here, then turn on Google Drive sync in Settings.',
        cancel: false,
      });
    }
    const answer = await ask({
      title: 'Restore from Google Drive',
      message: `Found your encrypted Keyfort vault${remote.email ? ` in ${remote.email}` : ''}. Enter the PIN you use for Keyfort on your other computer.`,
      inputs: [{ ...PIN_INPUT, placeholder: 'Keyfort PIN' }],
      okLabel: 'Restore',
      validate: async ([pw]) => {
        if (!pw) return 'Enter the PIN';
        const result = await sync.restoreFromRemote(remote, pw);
        state.key = result.key;
        state.accounts = result.accounts;
        return '';
      },
    });
    if (!answer) return;
    await onUnlocked();
    toast(`Restored ${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'} · sync is on`, 3500);
  });
}

$('setup-drive').addEventListener('click', (e) => restoreFromDrive(e.currentTarget));

// ---------- activity, cross-tab sync, startup ----------

let lastTouch = 0;
function activity() {
  if (!state.key) return;
  const now = Date.now();
  if (now - lastTouch > 15000) {
    lastTouch = now;
    vault.touch();
  }
}
document.addEventListener('pointerdown', activity);
document.addEventListener('keydown', activity);

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session' && changes.vaultKey && !changes.vaultKey.newValue && state.key) {
    lockUi();
    return;
  }
  if (area === 'local' && changes.sync) renderSync(changes.sync.newValue);
  if (area !== 'local' || !changes.vault) return;
  const next = changes.vault.newValue;
  if (!next) {
    if (state.view !== 'setup') {
      lockUi();
      show('setup');
    }
    return;
  }
  if (state.key && !vault.isOwnWrite(next)) {
    try {
      state.accounts = await vault.loadAccounts(state.key);
      renderList();
    } catch {
      lockUi(); // the PIN was changed in another window
    }
  }
});

async function init() {
  if (isFull) document.body.classList.add('full');
  applyLayout((await vault.getSettings()).layout);
  $('version').textContent = `Keyfort ${chrome.runtime.getManifest().version}`;
  renderSync(await sync.getState());
  if (!(await vault.hasVault())) {
    show('setup');
    if (state.pendingRoute === 'restore-drive') {
      state.pendingRoute = '';
      history.replaceState(null, '', location.pathname + location.search);
      restoreFromDrive($('setup-drive'));
    }
    return;
  }
  const key = await vault.getUnlockedKey();
  await refreshUnlockView();
  if (!key) return show('unlock');
  try {
    state.accounts = await vault.loadAccounts(key);
    state.key = key;
  } catch {
    await vault.lock();
    return show('unlock');
  }
  await vault.touch();
  await onUnlocked();
}

init().catch((err) => {
  console.error(err);
  toast(`Something went wrong: ${err.message}`, 6000);
});
