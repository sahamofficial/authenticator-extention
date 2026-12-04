// The vault's decrypted contents and how two copies of it are merged. No chrome.* APIs (unit-tested).
//
// payload = {
//   accounts: [{ id, ..., updatedAt }],  // in display order; updatedAt = ms of the last change
//   deleted:  { [id]: ms },              // tombstones, so a deletion reaches other computers
//   orderAt:  ms,                        // when the order was last changed by hand (drag, sort)
// }
// Accounts from versions before sync have no updatedAt; they count as changed at time 0.

export function normalizePayload(value) {
  return {
    accounts: Array.isArray(value?.accounts) ? value.accounts : [],
    deleted: value?.deleted && typeof value.deleted === 'object' ? value.deleted : {},
    orderAt: Number(value?.orderAt) || 0,
  };
}

/** JSON with sorted keys, so equal data always gives an equal string. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const content = ({ updatedAt, ...rest }) => canonical(rest);
const stamp = (acc) => Number(acc.updatedAt) || 0;
const alive = (acc, deleted) => !(Number(deleted[acc.id]) >= stamp(acc));
const fingerprint = (acc) => `${acc.type}:${acc.secret}`;

export function samePayload(a, b) {
  return canonical(normalizePayload(a)) === canonical(normalizePayload(b));
}

function sameOrder(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Apply what the user did on this page (base → next) on top of what is stored now (current),
 * which may hold changes another window or a sync made in the meantime.
 */
export function applyLocalChanges(current, base, next, now = Date.now()) {
  const cur = normalizePayload(structuredClone(current));
  const baseById = new Map(normalizePayload(base).accounts.map((a) => [a.id, a]));
  const nextIds = new Set(next.map((a) => a.id));
  const byId = new Map(cur.accounts.map((a) => [a.id, a]));
  const deleted = { ...cur.deleted };

  for (const acc of next) {
    const before = baseById.get(acc.id);
    if (!before || content(before) !== content(acc)) byId.set(acc.id, { ...structuredClone(acc), updatedAt: now });
  }
  for (const id of baseById.keys()) {
    if (!nextIds.has(id)) {
      byId.delete(id);
      deleted[id] = now;
    }
  }

  let order;
  let orderAt = cur.orderAt;
  const kept = (ids) => ids.filter((id) => nextIds.has(id) && baseById.has(id));
  const baseOrder = kept([...baseById.keys()]);
  const nextOrder = kept(next.map((a) => a.id));
  if (!sameOrder(baseOrder, nextOrder)) {
    // Reordered here: this order wins; anything added elsewhere meanwhile goes at the end.
    order = [...next.map((a) => a.id), ...cur.accounts.map((a) => a.id).filter((id) => !nextIds.has(id))];
    orderAt = now;
  } else {
    order = [...cur.accounts.map((a) => a.id), ...next.map((a) => a.id).filter((id) => !cur.accounts.some((a) => a.id === id))];
  }
  const accounts = [...new Set(order)].map((id) => byId.get(id)).filter((a) => a && alive(a, deleted));
  return { accounts, deleted, orderAt };
}

/**
 * Merge two copies of the vault. Per account the newest change wins, deletions win over older
 * edits, the most recent manual order wins, and the same key added on two computers is kept once.
 * merge(a, b) and merge(b, a) give the same result, so every computer converges.
 */
export function mergePayloads(a, b) {
  a = normalizePayload(a);
  b = normalizePayload(b);
  const deleted = { ...a.deleted };
  for (const [id, t] of Object.entries(b.deleted)) deleted[id] = Math.max(Number(deleted[id]) || 0, Number(t) || 0);

  const byId = new Map();
  for (const acc of [...a.accounts, ...b.accounts]) {
    const other = byId.get(acc.id);
    if (!other || stamp(acc) > stamp(other) || (stamp(acc) === stamp(other) && canonical(acc) > canonical(other))) {
      byId.set(acc.id, acc);
    }
  }

  const ids = (p) => p.accounts.map((x) => x.id);
  const aFirst = a.orderAt > b.orderAt || (a.orderAt === b.orderAt && ids(a).join() <= ids(b).join());
  const [winner, loser] = aFirst ? [a, b] : [b, a];
  const order = [...new Set([...ids(winner), ...ids(loser)])];

  // Same secret added separately on two computers: keep the copy with the smallest id everywhere.
  const keep = new Map();
  for (const acc of byId.values()) {
    if (!alive(acc, deleted)) continue;
    const fp = fingerprint(acc);
    const held = keep.get(fp);
    if (!held || acc.id < held.id) keep.set(fp, acc);
  }
  for (const acc of byId.values()) {
    if (alive(acc, deleted) && keep.get(fingerprint(acc)) !== acc) {
      deleted[acc.id] = Math.max(Number(deleted[acc.id]) || 0, stamp(acc));
    }
  }

  const accounts = order.map((id) => byId.get(id)).filter((acc) => alive(acc, deleted));
  return { accounts: structuredClone(accounts), deleted, orderAt: Math.max(a.orderAt, b.orderAt) };
}
