// Client audit fixes: Remote device ids per tab, Jam devices in presence, "Your files" per account.
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { answerDeviceIdQuestions, askDeviceIdTaken, canMoveMusic, remotePresence } from "../src/utils/remote.mjs";
import { tagReadLimit } from "../src/utils/localFiles.mjs";

// In-memory BroadcastChannel: a message reaches every other channel with the same name, never the sender.
function bus() {
  const channels = new Set();
  return class FakeChannel {
    constructor() { this.listeners = new Set(); channels.add(this); }
    addEventListener(_type, fn) { this.listeners.add(fn); }
    removeEventListener(_type, fn) { this.listeners.delete(fn); }
    close() { channels.delete(this); }
    postMessage(data) { for (const other of channels) if (other !== this) queueMicrotask(() => other.listeners.forEach((fn) => fn({ data }))); }
  };
}

test("a duplicated tab learns its copied device id is taken; a lone tab keeps its id", async () => {
  const Channel = bus();
  const original = new Channel();
  answerDeviceIdQuestions(original, () => "tab-one-id");
  assert.equal(await askDeviceIdTaken(new Channel(), "tab-one-id", 50), true, "the original tab answers for its id");
  assert.equal(await askDeviceIdTaken(new Channel(), "another-id", 50), false, "nobody answers for an unused id");
  assert.equal(await askDeviceIdTaken(new (bus())(), "tab-one-id", 20), false, "a reload with no other tab keeps its id");
  // The original id moves on (it changed after a claim): the old one is free again.
  let current = "first-id-0";
  const moving = new Channel();
  answerDeviceIdQuestions(moving, () => current);
  current = "second-id-0";
  assert.equal(await askDeviceIdTaken(new Channel(), "first-id-0", 50), false);
});

test("presence says when a device is in a Jam, and such a device can't take or give music", () => {
  const device = "11111111-2222-3333-4444-555555555555";
  assert.equal(remotePresence({ deviceId: device, jam: true }).jam, true);
  for (const jam of [false, "true", 1, undefined]) assert.equal("jam" in remotePresence({ deviceId: device, jam }), false, String(jam));
  assert.equal(canMoveMusic(remotePresence({ deviceId: device, jam: true })), false);
  assert.equal(canMoveMusic(remotePresence({ deviceId: device })), true);
});

test("phones read tags only from smaller files", () => {
  assert.ok(tagReadLimit(true) < tagReadLimit(false));
  assert.equal(tagReadLimit(false), 100 * 1024 * 1024);
});

test("Your files: one database per account, guests keep the old one, sign-out stops playback", async () => {
  const src = new URL("../src/", import.meta.url).href;
  register(`data:text/javascript,${encodeURIComponent(`
    export const resolve = (specifier, context, next) => specifier === "react"
      ? { url: "data:text/javascript,export const useSyncExternalStore = () => {};", shortCircuit: true }
      : next(specifier.startsWith("@/") ? ${JSON.stringify(src)} + specifier.slice(2) : specifier, context);
  `)}`);
  const windowListeners = {};
  globalThis.window = { addEventListener: (type, fn) => { windowListeners[type] = fn; }, dispatchEvent: (event) => windowListeners[event.type]?.(event) };
  const opened = [];
  globalThis.indexedDB = { open: (name) => { opened.push(name); const request = {}; queueMicrotask(() => { request.error = new Error("blocked"); request.onerror(); }); return request; } };
  const events = {};
  const played = [];
  globalThis.Audio = class {
    addEventListener(name, fn) { events[name] = fn; }
    removeAttribute() { this.src = ""; }
    load() {}
    play() { played.push(this.src); events.play(); return Promise.resolve(); }
    pause() { events.pause?.(); }
  };
  globalThis.URL.createObjectURL = (blob) => `blob:${blob.name}`;
  globalThis.URL.revokeObjectURL = () => {};

  const storage = await import("../src/utils/accountStorage.mjs");
  const files = await import("../src/utils/localFiles.mjs");
  const store = await import("../src/components/LocalFiles/localPlayerStore.js");

  assert.equal(files.localFilesDbName("account:abc123"), "heykasa-your-files:abc123");
  assert.equal(files.localFilesDbName(null), "heykasa-your-files");
  assert.equal(files.localFilesDbName("guest"), "heykasa-your-files");

  // While the session loads, the list waits instead of opening the guest database.
  const listing = files.listLocalFiles().catch(() => "failed");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(opened, [], "nothing opened before the owner is known");
  storage.setActiveAccountOwner("account:abc123");
  assert.equal(await listing, "failed");
  assert.deepEqual(opened, ["heykasa-your-files:abc123"]);

  store.setFiles([{ id: "a", title: "A", blob: { name: "a" } }]);
  store.play("a");
  assert.equal(store.getLocalPlayerState().playing, true);
  storage.clearLocalAccountCaches();
  assert.equal(store.getLocalPlayerState().playing, false, "sign-out stops the file");
  assert.equal(store.getLocalPlayerState().currentId, null);
  assert.deepEqual(store.getLocalPlayerState().files, [], "the old account's list is dropped");
  delete globalThis.window;
});

test("offline Retry asks a route the service worker never caches, so a failed retry says Still offline", async () => {
  const { readFileSync } = await import("node:fs");
  const { offlineStrategy } = await import("../src/utils/offlineLibrary.mjs");
  const source = readFileSync(new URL("../src/components/Homepage/OnlineStatus.jsx", import.meta.url), "utf8");
  const route = source.match(/await fetch\("([^"]+)", \{ cache: "no-store" \}\)/)?.[1];
  assert.ok(route?.startsWith("/api/"), "Retry fetches an /api route (network-only in sw.js)");
  assert.equal(offlineStrategy({ url: route }), null, `${route} is not cached for offline`);
  assert.ok(readFileSync(new URL(`../src/app${route}/route.js`, import.meta.url), "utf8").includes("export async function GET"), `${route} answers GET`);
});

test("deleting an account deletes its Your files database, never the guest one", async () => {
  const { deleteLocalFilesDb } = await import("../src/utils/localFiles.mjs");
  const saved = globalThis.indexedDB;
  const deleted = [];
  globalThis.indexedDB = { deleteDatabase: (name) => { deleted.push(name); const request = {}; queueMicrotask(() => request.onblocked()); return request; } };
  await deleteLocalFilesDb("account:abc123");
  await deleteLocalFilesDb(null);
  await deleteLocalFilesDb("guest");
  assert.deepEqual(deleted, ["heykasa-your-files:abc123"]);
  delete globalThis.indexedDB;
  await deleteLocalFilesDb("account:abc123"); // no IndexedDB: resolves, no throw
  globalThis.indexedDB = saved;
  const { readFileSync } = await import("node:fs");
  const form = readFileSync(new URL("../src/components/DeleteAccountForm.jsx", import.meta.url), "utf8");
  assert.match(form, /async function clearLocalAccountData\(\) \{[\s\S]*?await deleteLocalFilesDb\(getActiveAccountOwner\(\)\);[\s\S]*?persistor\.pause\(\)/, "the success path deletes it before the owner is cleared");
  assert.ok(form.indexOf("await clearLocalAccountData()") > form.indexOf('data?.success !== true'), "only after the server confirms");
});

test("a page restored from the back/forward cache asks for its device id again", async () => {
  const src = new URL("../src/", import.meta.url).href;
  register(`data:text/javascript,${encodeURIComponent(`
    export const resolve = (specifier, context, next) => specifier === "./supabaseClient"
      ? next(${JSON.stringify(src)} + "utils/supabaseClient.js", context) : next(specifier, context);
  `)}`);
  const Channel = bus();
  const listeners = {};
  const store = new Map();
  globalThis.window = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  globalThis.sessionStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  globalThis.BroadcastChannel = Channel;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://qa.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "qa-public-key";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false });
  const remote = await import(`../src/utils/remoteClient.mjs?bfcache`);
  await remote.connectRemote(() => {});
  const id = remote.selfDeviceId();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
  listeners.pageshow({ persisted: true });
  await settle();
  assert.equal(remote.selfDeviceId(), id, "restored with no other tab: its old channel is closed, so it keeps its id");
  // While this page sat in the cache, a duplicated tab took the same id (nobody answered it).
  answerDeviceIdQuestions(new Channel(), () => id);
  listeners.pageshow({ persisted: false });
  await settle();
  assert.equal(remote.selfDeviceId(), id, "an ordinary pageshow changes nothing");
  listeners.pageshow({ persisted: true });
  await settle();
  assert.notEqual(remote.selfDeviceId(), id, "restored page takes a new id");
  for (const name of ["window", "sessionStorage", "BroadcastChannel"]) delete globalThis[name];
  globalThis.fetch = realFetch;
});

test("a guest's first cache clear tells code waiting for the account owner (Your files) that it is nobody", async () => {
  const storage = await import(`../src/utils/accountStorage.mjs?guest-owner=${Date.now()}`);
  const heard = [];
  // Your files subscribes before the app's account boundary runs (child effects run first).
  const stop = storage.subscribeActiveAccountOwner((owner) => heard.push(owner));
  assert.equal(storage.getActiveAccountOwner(), undefined, "unknown until the session loads");
  // AccountPrivacyBoundary for a guest: clear, then set null.
  storage.clearLocalAccountCaches({ notify: false });
  storage.setActiveAccountOwner(null);
  stop();
  assert.deepEqual(heard, [null], "waiters hear null once, so the guest list loads instead of waiting forever");
});

test("a database blip (lookupUnavailable) keeps the signed-in account's data; another account in the JWT still clears", async () => {
  const src = new URL("../src/", import.meta.url).href;
  const boundaryUrl = `${src}components/AccountPrivacyBoundary.jsx`;
  // Hooks run inline: each call of the component is one render, effects run at once, one ref kept across renders.
  register(`data:text/javascript,${encodeURIComponent(`
    const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
    export const resolve = (specifier, context, next) => {
      if (context.parentURL === ${JSON.stringify(boundaryUrl)}) {
        if (specifier === "react") return stub("export const useRef = (value) => (globalThis.qaRef ??= { current: value }); export const useEffect = (fn) => { fn(); };");
        if (specifier === "next-auth/react") return stub("export const useSession = () => globalThis.qaSession;");
      }
      return next(specifier.startsWith("@/") ? ${JSON.stringify(src)} + specifier.slice(2) : specifier, context);
    };
    export const load = (url, context, next) => url === ${JSON.stringify(boundaryUrl)}
      ? next(url, { ...context, format: "module" }) : next(url, context);
  `)}`);
  const cleared = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent: (event) => cleared.push(event.type) };
  const storage = await import("../src/utils/accountStorage.mjs");
  const { default: Boundary } = await import(boundaryUrl);
  const render = (status, user) => { globalThis.qaSession = { status, data: user ? { user } : null }; Boundary(); };

  render("authenticated", { id: "abc" });
  assert.equal(storage.getActiveAccountOwner(), "account:abc");
  cleared.length = 0;
  render("authenticated", { lookupUnavailable: true }); // blip: no id from the database lookup
  assert.equal(storage.getActiveAccountOwner(), "account:abc", "still this account");
  assert.deepEqual(cleared, [], "no ACCOUNT_DATA_CLEARED during the blip");
  render("authenticated", { id: "abc" });
  assert.deepEqual(cleared, [], "recovering is not a switch either");
  render("authenticated", { id: "other", lookupUnavailable: true });
  assert.equal(storage.getActiveAccountOwner(), "account:other", "a JWT for another account is a real switch");
  assert.ok(cleared.includes(storage.ACCOUNT_DATA_CLEARED));

  globalThis.qaRef = undefined; // first load during a blip: the JWT id is used as usual
  render("authenticated", { id: "first", lookupUnavailable: true });
  assert.equal(storage.getActiveAccountOwner(), "account:first");
  delete globalThis.window;
  delete globalThis.qaSession;
  delete globalThis.qaRef;
});

test("a song the server skipped for now (pendingIds) shows its retry screen, never 'removed'", async () => {
  const { readFileSync } = await import("node:fs");
  const { default: ts } = await import("typescript");
  const src = new URL("../src/", import.meta.url).href;
  const landingUrl = `${src}components/SongLanding.jsx`;
  const source = ts.transpileModule(readFileSync(new URL(landingUrl), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  // Hooks are a tiny inline runtime; elements are plain { type, props } objects; the server answer is globalThis.qaResponse.
  register(`data:text/javascript,${encodeURIComponent(`
    let landing;
    export const initialize = (data) => { landing = data.source; };
    const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
    const landingStubs = {
      "react": "export const useState = (value) => globalThis.qaState(value); export const useEffect = (fn) => { globalThis.qaEffects.push(fn); };",
      "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
      "react-redux": "export const useDispatch = () => () => {};",
      "lucide-react": "export const Play = () => null;",
      "@/components/StatusScreen/StatusScreen": "export default function StatusScreen() {}",
      "@/utils/playHome": "export const playHomeTracks = () => {};",
    };
    export const resolve = (specifier, context, next) => {
      if (context.parentURL === ${JSON.stringify(landingUrl)} && specifier in landingStubs) return stub(landingStubs[specifier]);
      if (specifier === "@/services/http") return stub("export const requestJson = async () => globalThis.qaResponse;");
      if (!specifier.startsWith("@/")) return next(specifier, context);
      const path = specifier.slice(2);
      return next(${JSON.stringify(src)} + path + (/\\.[a-z]+$/.test(path) ? "" : ".js"), context);
    };
    export const load = (url, context, next) => url === ${JSON.stringify(landingUrl)}
      ? { format: "module", source: landing, shortCircuit: true } : next(url, context);
  `)}`, { data: { source } });
  const { hydrateYouTubeTracks } = await import("../src/services/libraryApi.js");
  const { default: SongLanding } = await import(landingUrl);
  const id = "abcdefghijk";

  globalThis.qaResponse = { tracks: [], pendingIds: [id] };
  const [pending] = await hydrateYouTubeTracks([id], { retainUnavailable: true });
  assert.equal(pending.metadataPending, true, "skipped, not gone");
  assert.notEqual(pending.unavailableReason, "Video unavailable or private");

  const screen = async (response) => {
    globalThis.qaResponse = response;
    const slots = [];
    let slot = 0;
    globalThis.qaState = (initial) => { const key = slot++; if (!(key in slots)) slots[key] = initial; return [slots[key], (value) => { slots[key] = value; }]; };
    const render = () => { slot = 0; globalThis.qaEffects = []; return SongLanding({ id }); };
    render();
    globalThis.qaEffects.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
    return render().props;
  };
  assert.match((await screen({ tracks: [], pendingIds: [id] })).message, /couldn’t load this song’s details right now/);
  assert.equal((await screen({ tracks: [] })).title, "This song isn’t available", "a song the server didn't skip is still missing");
  for (const name of ["qaResponse", "qaState", "qaEffects"]) delete globalThis[name];
});

test("logging out offline keeps everything; this device's data is cleared only after the server signed it out", async () => {
  const src = new URL("../src/", import.meta.url).href;
  const signOutUrl = `${src}utils/signOut.js`;
  register(`data:text/javascript,${encodeURIComponent(`
    const stub = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
    const stubs = {
      "next-auth/react": "export const signOut = (options) => globalThis.qaSignOut(options);",
      "@/services/http": "export const invalidateClientCache = () => globalThis.qaOrder.push('cache');",
      "./nativePlaybackAuthorization.mjs": "export const revokeDeviceNativePlaybackGrants = async () => { globalThis.qaOrder.push('revoke'); return true; };",
    };
    export const resolve = (specifier, context, next) => context.parentURL === ${JSON.stringify(signOutUrl)} && specifier in stubs
      ? stub(stubs[specifier])
      : next(specifier === "./userError" ? "./userError.js" : specifier, context);
  `)}`);
  const storage = await import("../src/utils/accountStorage.mjs");
  const { signOutWithPrivacy } = await import(signOutUrl);
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const setOnline = (onLine) => Object.defineProperty(globalThis, "navigator", { value: { onLine }, configurable: true });
  globalThis.window = { dispatchEvent() {}, location: { href: "/library" } };
  globalThis.qaOrder = [];
  storage.setActiveAccountOwner("account:abc");
  let generation = storage.accountStorageGeneration();

  setOnline(false);
  globalThis.qaSignOut = async () => { globalThis.qaOrder.push("signout"); };
  await assert.rejects(signOutWithPrivacy({ callbackUrl: "/" }), (error) => error.message === "You’re offline. Connect to the internet to log out.");
  assert.deepEqual(globalThis.qaOrder, [], "no request, nothing cleared");
  assert.equal(storage.getActiveAccountOwner(), "account:abc");
  assert.equal(storage.accountStorageGeneration(), generation);

  setOnline(true);
  globalThis.qaSignOut = async () => { globalThis.qaOrder.push("signout"); throw new Error("sign-out request failed"); };
  await assert.rejects(signOutWithPrivacy({ callbackUrl: "/" }));
  assert.equal(storage.accountStorageGeneration(), generation, "a failed request leaves the caches alone");
  assert.equal(storage.getActiveAccountOwner(), "account:abc");

  globalThis.qaOrder = [];
  globalThis.qaSignOut = async (options) => { globalThis.qaOrder.push(`signout:${options.redirect}`); return { url: "https://heykasa.test/" }; };
  await signOutWithPrivacy({ callbackUrl: "/" });
  assert.deepEqual(globalThis.qaOrder, ["revoke", "signout:false", "cache"], "revoke while signed in, then sign out, then clear");
  assert.equal(storage.accountStorageGeneration(), generation + 1);
  assert.equal(storage.getActiveAccountOwner(), null);
  assert.equal(globalThis.window.location.href, "https://heykasa.test/", "then goes where next-auth said");
  assert.deepEqual(await signOutWithPrivacy({ redirect: false }), { url: "https://heykasa.test/" }, "redirect: false hands back the result");

  if (navigator) Object.defineProperty(globalThis, "navigator", navigator); else delete globalThis.navigator;
  for (const name of ["window", "qaOrder", "qaSignOut"]) delete globalThis[name];
});
