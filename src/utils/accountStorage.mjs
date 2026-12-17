export const ACCOUNT_DATA_CLEARED = "heykasa:account-data-cleared";
export const ACCOUNT_LOGOUT_KEY = "heykasa:account-logout";
let activeOwner;
let generation = 0;
const generationListeners = new Set();
const ownerListeners = new Set();

// undefined until the session is known, then "account:<id>" or null (signed out).
export function getActiveAccountOwner() { return activeOwner; }
export function setActiveAccountOwner(owner) {
  const changed = owner !== activeOwner;
  activeOwner = owner;
  if (changed) for (const listener of [...ownerListeners]) listener(owner);
}
export function subscribeActiveAccountOwner(listener) {
  ownerListeners.add(listener);
  return () => ownerListeners.delete(listener);
}
export function accountStorageGeneration() { return generation; }
export function subscribeAccountStorageGeneration(listener) {
  generationListeners.add(listener);
  return () => generationListeners.delete(listener);
}
export function canWriteAccountCache(owner) {
  return typeof owner === "string" && (!owner.startsWith("account:") || activeOwner === undefined || activeOwner === owner);
}

export function clearAccountStorage(storage) {
  if (!storage) return;
  const keys = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && (/^(?:heykasa:history:v1:|heykasa:playback:v1:|HayKasa-home-recommendations-v3:)(?:account:|account%3A)/.test(key)
      || /^heykasa\.library\.view:account:/.test(key)
      || ["HayKasa-track-cache-v1", "heykasa.jam", "songHistory", "HayKasa-home-recommendations-v2:authenticated", "HayKasa-kasa-mix-picks-v1"].includes(key))) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

export function clearLocalAccountCaches({ notify = true, broadcast = false } = {}) {
  // Through the setter, so code waiting for the owner (Your files) hears that it is now "nobody".
  setActiveAccountOwner(null);
  generation += 1;
  if (typeof window !== "undefined") {
    for (const name of ["localStorage", "sessionStorage"]) {
      try { clearAccountStorage(window[name]); } catch { /* Storage may be disabled. */ }
    }
    // Every cache the service worker fills for the offline library (LIBRARY_API_CACHE, SONG_DETAILS_CACHE, LIBRARY_PAGE_CACHE,
    // THUMBNAIL_CACHE in offlineLibrary.mjs; inlined, QA harnesses load this file bare): this account's library, pages and covers.
    try { for (const name of ["library-api", "library-songs", "library-pages", "thumbnails"]) window.caches?.delete(name).catch(() => {}); } catch { /* Cache Storage may be disabled. */ }
    if (notify) window.dispatchEvent(new Event(ACCOUNT_DATA_CLEARED));
    if (broadcast) {
      try { window.localStorage.setItem(ACCOUNT_LOGOUT_KEY, `${Date.now()}:${Math.random()}`); } catch { /* Optional cross-tab cleanup. */ }
    }
  }
  // React scopes must observe every generation, including the initial guest
  // cleanup. `notify: false` still suppresses destructive playback-reset events.
  for (const listener of [...generationListeners]) listener();
}
