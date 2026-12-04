// Mutual exclusion shared by every Keyfort page and the service worker (Web Locks are per-origin).
const chains = new Map();

export function withLock(name, fn) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request(name, () => fn());
  // Fallback for environments without Web Locks: serialise within this context only.
  const run = (chains.get(name) || Promise.resolve()).then(fn);
  chains.set(name, run.catch(() => {}));
  return run;
}
