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
