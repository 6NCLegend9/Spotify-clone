import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { assertTrustedIpcEvent, buildTrustedOrigins, configureSessionPermissions, shouldGrantRendererPermission } from "../src/security.mjs";

// Every native IPC entry point must check its sender. secureHandle does that for the page's
// channels; the only raw handlers allowed are the mini player's, which call
// assertMiniOrTrustedIpcEvent (or, for :ready, check the exact mini frame).
const source = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
const trusted = buildTrustedOrigins({ appUrl: "https://heykasa.vercel.app", isPackaged: true });
const APP = "https://heykasa.vercel.app/library";
const frame = (url, parent = null) => ({ url, parent });

test("main.mjs registers no raw IPC handler outside secureHandle and heykasa:mini:*", () => {
  const raw = [...source.matchAll(/ipcMain\.(handle|on|once|handleOnce)\(\s*([^,]+),/g)].map(match => match[2].trim());
  assert(raw.length > 0);
  const stray = raw.filter(channel => channel !== "channel" && !/^"heykasa:mini:[a-z-]+"$/.test(channel));
  assert.deepEqual(stray, [], "use secureHandle (it checks the sender) for new channels");
  // The one variable channel is secureHandle's own, and it asserts first.
  const secure = source.slice(source.indexOf("function secureHandle("), source.indexOf("function secureHandle(") + 200);
  assert.match(secure, /ipcMain\.handle\(channel, async \(event, \.\.\.args\) => \{\n\s+assertTrustedIpcEvent\(event, trustedOrigins\);/);
  // Every raw mini handler (except :ready, which checks the exact mini frame) asserts before acting.
  for (const match of source.matchAll(/ipcMain\.handle\("(heykasa:mini:[a-z-]+)", \(event[^)]*\) => ([^\n]*)\n?([^\n]*)/g)) {
    const [, channel, sameLine, nextLine] = match;
    if (channel === "heykasa:mini:ready") assert.match(sameLine, /markMiniPlayerRendered\(event\)/);
    else assert.match(nextLine, /assertMiniOrTrustedIpcEvent\(event\);/, channel);
  }
});

test("assertTrustedIpcEvent accepts only the app's top frame", () => {
  assert.doesNotThrow(() => assertTrustedIpcEvent({ senderFrame: frame(APP) }, trusted));
  for (const [why, event] of [
    ["other origin", { senderFrame: frame("https://evil.example/") }],
    ["look-alike host", { senderFrame: frame("https://heykasa.vercel.app.evil.example/") }],
    ["http on the app host", { senderFrame: frame("http://heykasa.vercel.app/") }],
    ["YouTube player subframe", { senderFrame: frame("https://www.youtube-nocookie.com/embed/x", frame(APP)) }],
    ["same-origin subframe", { senderFrame: frame(APP, frame(APP)) }],
    ["mini player page", { senderFrame: frame("heykasa-ui://bundled/miniPlayer.html") }],
    ["frame already gone, URL from the window", { senderFrame: null, sender: { getURL: () => APP } }],
    ["no event", undefined],
  ]) assert.throws(() => assertTrustedIpcEvent(event, trusted), /untrusted/, why);
  // A loopback dev site is trusted only for unpackaged builds.
  const dev = buildTrustedOrigins({ appUrl: "http://127.0.0.1:3003", isPackaged: false });
  assert.doesNotThrow(() => assertTrustedIpcEvent({ senderFrame: frame("http://127.0.0.1:3003/") }, dev));
  assert.throws(() => assertTrustedIpcEvent({ senderFrame: frame("http://127.0.0.1:3003/") }, trusted));
});

test("assertMiniOrTrustedIpcEvent lets only the real mini window through besides the app", () => {
  const start = source.indexOf("function assertMiniOrTrustedIpcEvent(");
  const end = source.indexOf("function updateTrayMenu(", start);
  assert(start >= 0 && end > start);
  const mini = { webContents: { id: 2 }, isDestroyed: () => false };
  const context = vm.createContext({ assertTrustedIpcEvent, trustedOrigins: trusted, miniWindow: mini });
  vm.runInContext(source.slice(start, end), context);
  const check = event => context.assertMiniOrTrustedIpcEvent(event);
  const miniUrl = "heykasa-ui://bundled/miniPlayer.html";
  assert.doesNotThrow(() => check({ sender: mini.webContents, senderFrame: frame(miniUrl) }));
  assert.doesNotThrow(() => check({ sender: { id: 1 }, senderFrame: frame(APP) }), "the app itself");
  assert.throws(() => check({ sender: { id: 3 }, senderFrame: frame(miniUrl) }), /untrusted/, "another window loading the mini page");
  assert.throws(() => check({ sender: { id: 3 }, senderFrame: frame("https://evil.example/") }), /untrusted/);
  context.miniWindow = { webContents: mini.webContents, isDestroyed: () => true };
  assert.throws(() => check({ sender: mini.webContents, senderFrame: frame(miniUrl) }), /untrusted/, "a closed mini window");
});

test("permissions: the app's top frame gets clipboard write, fullscreen, notifications and wake lock; nothing else", () => {
  const ask = (permission, requestingUrl = APP, isMainFrame = true) => shouldGrantRendererPermission({ permission, requestingUrl, isMainFrame }, trusted);
  for (const permission of ["screen-wake-lock", "clipboard-sanitized-write", "fullscreen", "notifications"]) {
    assert.equal(ask(permission), true, permission);
    assert.equal(ask(permission, "https://evil.example/"), false, `${permission} from another origin`);
    assert.equal(ask(permission, APP, false), false, `${permission} from a subframe`);
  }
  for (const permission of ["clipboard-read", "media", "geolocation", "openExternal", "midiSysex", "display-capture", "hid", "unknown", ""]) {
    assert.equal(ask(permission), false, permission);
  }
  // Both Electron hooks use the same rule; device pickers stay closed.
  const handlers = {};
  configureSessionPermissions({
    setPermissionRequestHandler: fn => { handlers.request = fn; },
    setPermissionCheckHandler: fn => { handlers.check = fn; },
    setDevicePermissionHandler: fn => { handlers.device = fn; },
  }, trusted);
  const request = (permission, details) => { let granted; handlers.request(null, permission, value => { granted = value; }, details); return granted; };
  assert.equal(request("fullscreen", { requestingUrl: APP, isMainFrame: true }), true);
  assert.equal(request("fullscreen", { requestingUrl: APP, isMainFrame: false }), false);
  assert.equal(request("media", { requestingUrl: APP, isMainFrame: true }), false);
  assert.equal(handlers.check(null, "notifications", "https://heykasa.vercel.app", { requestingUrl: APP, isMainFrame: true }), true);
  assert.equal(handlers.check(null, "notifications", "https://evil.example", { requestingUrl: "https://evil.example/", isMainFrame: true }), false);
  assert.equal(handlers.check(null, "clipboard-read", "https://heykasa.vercel.app", { requestingUrl: APP, isMainFrame: true }), false);
  assert.equal(handlers.device(), false);
});
