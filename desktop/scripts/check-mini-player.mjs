import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { EventEmitter } from "node:events";
import { LOCAL_ARTWORK_MAX_LENGTH, onlyProgressChanged, sanitizePlaybackState } from "../src/playback.mjs";
import { catalogTrack } from "../../src/utils/catalogShape.mjs";

// Execute the actual Electron lifecycle functions with controlled window events.
// No display server, network, account data or installed app is required.
const source = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
function between(start, end) {
  const from = source.indexOf(`function ${start}(`);
  const to = source.indexOf(`function ${end}(`, from);
  assert(from >= 0 && to > from, `Find production functions ${start}–${end}`);
  return source.slice(from, to);
}
function harness(hasTrack = true) {
  const windows = [], errors = [], timers = new Map(); let timerId = 0;
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.visible = options.show; this.destroyed = false;
      this.messages = [];
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.send = (...message) => this.messages.push(message);
      this.loading = new Promise((resolve, reject) => { this.loaded = resolve; this.failed = reject; });
      windows.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; }
    show() { assert(!this.destroyed); this.visible = true; }
    destroy() { this.destroyed = true; this.hide(); this.emit("closed"); }
    loadURL() { return this.loading; }
    getBounds() { return { width: 360, height: 148 }; }
    setPosition() {}
    setMenu() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
  }
  const context = vm.createContext({
    BrowserWindow: Window, path, __dirname: "/isolated", MINI_PARTITION: "test",
    resourceIconPath: () => "/isolated/icon.png",
    screen: { getCursorScreenPoint: () => ({ x: 24, y: 24 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    sanitizePlaybackState: () => ({ hasTrack: false, playing: false, canPlay: false }),
    console: { error() {} }, store: null, showOfflineScreen() {},
    session: { fromPartition: () => ({}) }, app: { isPackaged: true }, logger: null,
    dialog: { showErrorBox: (...args) => errors.push(args) },
    installAppearanceProtocol() {}, installLocalPages() {}, localPageUrl: name => `heykasa-ui://bundled/${name}`, denyGuestContents() {}, installPopupGuard() {},
    resolvedAppearance: () => null, updateTrayMenu() {}, updateThumbar() {}, refreshAppearanceAccent() {}, syncMediaKeys() {},
    setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(`let miniWindow = null, miniReady = false, miniRendered = false, miniReadyTimer = null, miniUserHidden = true;
    let mainWindow = null, tray = null, quitting = false, playbackState = { hasTrack: ${hasTrack} };
    ${between("hideMiniPlayer", "showMainWindow")}
    ${between("broadcastPlayback", "positionMiniPlayer")}
    ${between("positionMiniPlayer", "thumbarIcon")}`, context);
  const crashStart = source.indexOf('window.webContents.on("render-process-gone"');
  const crashHandler = source.slice(crashStart, source.indexOf('window.on("closed"', crashStart));
  context.window = { webContents: new EventEmitter(), isDestroyed: () => false, setTitle() {} };
  context.PRODUCT_NAME = "HeyKasa";
  const navigationStart = source.indexOf('window.webContents.on("did-finish-load"');
  const navigationEnd = source.indexOf('window.once("ready-to-show"', navigationStart);
  vm.runInContext(source.slice(navigationStart, navigationEnd), context);
  vm.runInContext(crashHandler, context);
  return { windows, errors, timers, call: (code) => vm.runInContext(code, context),
    navigateMain(event) {
      vm.runInContext("mainWindow = window", context);
      context.window.webContents.emit(event);
    },
    crashMain() {
      vm.runInContext("mainWindow = window", context);
      context.window.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    },
    rendered(window = windows.at(-1)) {
      context.renderEvent = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
      return vm.runInContext("markMiniPlayerRendered(renderEvent)", context);
    },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

{
  const h = harness(); h.call("toggleMiniPlayer()");
  const w = h.windows[0]; w.emit("ready-to-show"); h.rendered(w);
  h.navigateMain("did-navigate-in-page");
  assert.equal(w.visible, true, "An in-page route change keeps the current playback controls");
  h.navigateMain("did-navigate");
  assert.equal(w.visible, false, "Replacing the playback document dismisses stale controls");
  assert.equal(h.call("playbackState.hasTrack"), false);
}

{
  const h = harness(); h.call("toggleMiniPlayer()");
  const w = h.windows[0]; w.emit("ready-to-show"); h.rendered(w);
  assert.equal(w.visible, true);
  h.crashMain();
  assert.equal(w.visible, false, "A crashed playback renderer leaves no live mini player");
  assert.equal(h.call("playbackState.hasTrack"), false);
}

{
  const h = harness(); h.call("toggleMiniPlayer()");
  const w = h.windows[0]; w.emit("ready-to-show"); h.rendered(w);
  assert.equal(w.visible, true);
  h.call("playbackState.hasTrack = false; broadcastPlayback()");
  assert.equal(w.visible, false, "An exhausted queue must dismiss the always-on-top controller");
  h.call("playbackState.hasTrack = true; broadcastPlayback()");
  assert.equal(w.visible, false, "Starting another track must not reopen the controller");
  h.call("toggleMiniPlayer()");
  assert.equal(w.visible, true, "The user can reopen the controller for the new track");
}

{
  const h = harness(); h.call("broadcastPlayback()");
  assert.equal(h.windows.length, 0, "Playback/startup never creates a mini window");
  const empty = harness(false); empty.call("toggleMiniPlayer()");
  assert.equal(empty.windows.length, 0, "No empty controller without a track");
}
{
  const h = harness(); h.call("toggleMiniPlayer()");
  const w = h.windows[0]; assert.equal(w.visible, false, "Do not expose the blank loading window");
  w.loaded(); w.webContents.emit("did-finish-load"); await tick();
  assert.equal(w.visible, false, "Loaded HTML must still wait for its first frame");
  w.emit("ready-to-show"); assert.equal(w.visible, false, "A painted background is not a rendered controller");
  h.rendered(w); assert.equal(w.visible, true);
  assert.equal(h.timers.size, 0, "Rendered controls cancel the readiness deadline");
  assert(w.messages.some(([event]) => event === "heykasa:playback:state"));
  h.call("toggleMiniPlayer()"); assert.equal(w.visible, false);
  h.call("toggleMiniPlayer()"); assert.equal(w.visible, true);
  assert.equal(h.windows.length, 1, "Reuse the ready controller");
}
for (const cancel of ["toggleMiniPlayer()", "hideMiniPlayer()", "playbackState.hasTrack = false"]) {
  const h = harness(); h.call("toggleMiniPlayer()"); h.call(cancel);
  h.windows[0].emit("ready-to-show");
  h.rendered();
  assert.equal(h.windows[0].visible, false, `No delayed popup after ${cancel}`);
}
{
  const h = harness(); h.call("toggleMiniPlayer()");
  const old = h.windows[0]; old.destroy(); h.call("toggleMiniPlayer()");
  old.emit("ready-to-show"); old.emit("closed"); old.failed(new Error("old load cancelled"));
  await tick(); assert.equal(h.errors.length, 0);
  assert.equal(h.rendered(old), false, "Retired renderers cannot acknowledge a replacement window");
  h.windows[1].emit("ready-to-show"); h.rendered(); assert.equal(h.windows[1].visible, true, "Stale events cannot clear a replacement window");
}
for (const crash of [false, true]) {
  const h = harness(); h.call("toggleMiniPlayer()"); const w = h.windows[0];
  if (crash) { w.emit("ready-to-show"); w.webContents.emit("render-process-gone", {}, { reason: "crashed" }); }
  else w.failed(new Error("local controller file missing"));
  await tick(); assert.equal(w.destroyed, true); assert.equal(w.visible, false);
  assert.equal(h.errors.length, 1, "A failed controller gives an explicit error, not an empty window");
}
{
  const h = harness(); h.call("toggleMiniPlayer()"); h.call("hideMiniPlayer()");
  h.windows[0].failed(new Error("cancelled load")); await tick();
  assert.equal(h.errors.length, 0, "A cancelled controller does not interrupt the main app");
}
{
  const h = harness(); h.call("toggleMiniPlayer()"); const w = h.windows[0];
  h.rendered(); assert.equal(w.visible, false, "Controls must also wait for the first frame");
  w.emit("ready-to-show"); assert.equal(w.visible, true);
}
{
  const h = harness(); h.call("toggleMiniPlayer()"); const w = h.windows[0]; w.emit("ready-to-show");
  assert.equal(h.call("markMiniPlayerRendered({sender: {}, senderFrame: {}})"), false);
  assert.equal(h.call("markMiniPlayerRendered({sender: miniWindow.webContents, senderFrame: {}})"), false);
  assert.equal(w.visible, false, "Other windows and subframes cannot acknowledge rendered controls");
  assert.equal(h.timers.size, 1);
  for (const expire of [...h.timers.values()]) expire();
  assert.equal(w.destroyed, true); assert.equal(w.visible, false);
  assert.equal(h.errors.length, 1, "A stalled renderer produces an error instead of a blank controller");
}
{
  // Media keys are taken only while a song is loaded, and each key sends its own command.
  const keys = new Map(), sent = [];
  const context = vm.createContext({
    globalShortcut: { isRegistered: key => keys.has(key), register: (key, run) => keys.set(key, run), unregister: key => keys.delete(key) },
    sendPlaybackCommand: command => sent.push(command),
  });
  const start = source.indexOf("const MEDIA_KEYS");
  vm.runInContext(`let playbackState = { hasTrack: false }; ${source.slice(start, source.indexOf("function broadcastPlayback(", start))}`, context);
  vm.runInContext("syncMediaKeys()", context); assert.equal(keys.size, 0);
  vm.runInContext("playbackState.hasTrack = true; syncMediaKeys(); syncMediaKeys()", context); assert.equal(keys.size, 3);
  for (const run of keys.values()) run();
  assert.deepEqual(sent, ["play-pause", "skip", "prev"]);
  vm.runInContext("playbackState.hasTrack = false; syncMediaKeys()", context); assert.equal(keys.size, 0);
}
{
  // A catalog song (MusicBrainz artist ids, artists[], bpm, key) reaches the mini player, tray and
  // title as the same title/artist/artwork state a YouTube song does; the extra fields never pass through.
  const track = catalogTrack({ _id: "dQw4w9WgXcQ", title: "California Love", durationSec: 280, bpm: 92, key: "F minor",
    artists: [{ name: "2Pac", mbid: "382f1005-e9ab-4684-afd4-0bdae4ee37f2" }, { name: "Dr. Dre", mbid: "5f6ab597-f57a-40da-be9e-adad48708203" }] });
  // The same report useDesktopPlaybackBridge sends for state.player.youtubeVideo.
  const state = sanitizePlaybackState({ hasTrack: true, playing: true, canPlay: true, canSkip: true, canPrev: true,
    title: track.title, artist: track.channel, artwork: track.thumbnail, ...track });
  assert.deepEqual(state, { duration: 280, hasTrack: true, playing: true, canPlay: true, canSkip: true, canPrev: true,
    title: "California Love", artist: "2Pac, Dr. Dre", artwork: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" });
  assert.equal(sanitizePlaybackState({ hasTrack: true, title: "Untitled", artist: catalogTrack({ _id: "x", title: "Untitled" }).channel }).artist, "");
}
{
  // Progress for the mini player's line: whole seconds, clamped, left out when not finite.
  const report = { hasTrack: true, playing: true, canPlay: true, title: "A", position: 12.9, duration: 200.2 };
  assert.deepEqual([sanitizePlaybackState(report).position, sanitizePlaybackState(report).duration], [12, 200]);
  assert.deepEqual([sanitizePlaybackState({ ...report, position: -4, duration: 1e9 }).position, sanitizePlaybackState({ ...report, position: -4, duration: 1e9 }).duration], [0, 86400]);
  for (const bad of [NaN, Infinity, "12", null, undefined, {}]) {
    const state = sanitizePlaybackState({ ...report, position: bad, duration: bad });
    assert.equal("position" in state, false, `position ${String(bad)} is dropped`);
    assert.equal("duration" in state, false, `duration ${String(bad)} is dropped`);
  }
  assert.equal("position" in sanitizePlaybackState(null), false);
  const a = sanitizePlaybackState(report), b = sanitizePlaybackState({ ...report, position: 13 });
  assert.equal(onlyProgressChanged(a, b), true, "a tick only moves the line");
  assert.equal(onlyProgressChanged(a, sanitizePlaybackState({ ...report, playing: false })), false, "pause refreshes tray/thumbar/title");
  assert.equal(onlyProgressChanged(sanitizePlaybackState(null), a), false, "the first track refreshes everything");
  const reportStart = source.indexOf('secureHandle("heykasa:playback:report"');
  const reportHandler = source.slice(reportStart, source.indexOf("ipcMain.handle", reportStart));
  assert.match(reportHandler, /onlyProgressChanged\(previous, playbackState\)/);
  assert.match(reportHandler, /miniWindow\.webContents\.send\("heykasa:playback:state", playbackState\)/, "progress-only reports still reach the mini player");
  // The mini player draws the phones' 2px line and updates it from heykasa:playback:state without re-rendering the controls.
  const html = fs.readFileSync(new URL("../src/miniPlayer.html", import.meta.url), "utf8");
  assert.match(html, /\.progress \{ position: absolute; left: 11px; right: 11px; bottom: 0; height: 2px;/);
  assert.match(html, /<div class="progress" aria-hidden="true"><span id="progress"/);
  assert.match(html, /position \/ duration/);
  assert.match(html, /if \(key === renderedKey && line\) \{ line\.style\.width = progressWidth\(state\); return; \}/);
  for (const id of ["prev", "play", "skip", "open", "hide"]) assert.match(html, new RegExp(`id="${id}"`), `keeps #${id}`);
}
{
  // A "Your files" cover is a small base64 data: image; nothing else gets past https.
  const artwork = (value) => sanitizePlaybackState({ hasTrack: true, title: "A", artwork: value }).artwork;
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  for (const ok of [png, "data:image/jpeg;base64,/9j/4AAQ", "data:image/webp;base64,UklGRg=="]) assert.equal(artwork(ok), ok);
  // The largest whole base64 payload under the cap; one more group goes over it.
  const atCap = `data:image/jpeg;base64,${"A".repeat(Math.floor((LOCAL_ARTWORK_MAX_LENGTH - 23) / 4) * 4)}`;
  assert(atCap.length <= LOCAL_ARTWORK_MAX_LENGTH && atCap.length + 4 > LOCAL_ARTWORK_MAX_LENGTH);
  assert(artwork(atCap) === atCap, "a cover at the cap is accepted");
  for (const [bad, why] of [
    [`${atCap}AAAA`, "oversized"],
    ["data:image/svg+xml;base64,PHN2Zy8+", "SVG"],
    ["data:image/svg+xml,<svg onload=alert(1)>", "inline SVG"],
    ["data:text/html;base64,PGI+", "HTML"],
    ["data:image/gif;base64,R0lGODlh", "other image type"],
    ["data:image/png,AAAA", "not base64"],
    ["data:image/png;base64,", "empty"],
    ["data:image/png;base64,AAA", "bad base64 length"],
    ["data:image/png;base64,AA=A", "padding inside"],
    ["data:image/png;base64,AAAA\" onerror=\"x", "markup after the image"],
    ["data:image/png;base64,AAAA\nAAAA", "line break"],
    ["data:image/png;charset=utf-8;base64,AAAA", "extra parameter"],
    ["DATA:image/png;base64,AAAA", "upper-case scheme"],
    [` ${png}`, "leading space"],
    ["javascript:alert(1)", "javascript:"],
    ["http://i.ytimg.com/vi/x/hqdefault.jpg", "http:"],
    ["file:///C:/cover.png", "file:"],
    ["blob:https://heykasa.app/1", "blob:"],
    [{ toString: () => png }, "non-string"],
  ]) assert.equal(artwork(bad), "", `rejects ${why}`);
  assert.equal(artwork(" https://i.ytimg.com/vi/x/hqdefault.jpg "), "https://i.ytimg.com/vi/x/hqdefault.jpg");
  assert.equal(artwork(`https://i.ytimg.com/${"a".repeat(900)}`).length, 500, "https artwork stays capped at 500");
}
console.log("PASS: opt-in startup, rendered controls and first-frame readiness, cancellation, reuse, stale windows, stalled rendering, file failure, renderer crash, catalog song state, progress reports and local artwork");
