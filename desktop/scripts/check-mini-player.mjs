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
    getBounds() { return { x: 0, y: 0, width: 380, height: 104 }; }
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
  vm.runInContext(`let miniWindow = null, miniReady = false, miniRendered = false, miniReadyTimer = null, miniUserHidden = true, miniUserPlaced = false;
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
{
  // Dragging by hand marks the window as placed, hiding and showing keeps that, a new window starts by the tray.
  const h = harness(); h.call("toggleMiniPlayer()");
  const w = h.windows[0]; w.emit("ready-to-show"); h.rendered(w);
  assert.equal(h.call("miniUserPlaced"), false, "a fresh mini player opens by the tray icon");
  w.emit("will-move");
  assert.equal(h.call("miniUserPlaced"), true, "a move by hand is remembered");
  h.call("toggleMiniPlayer()"); h.call("toggleMiniPlayer()");
  assert.equal(w.visible, true);
  assert.equal(h.call("miniUserPlaced"), true, "hiding and showing keeps the place");
  let menuPrevented = false;
  w.emit("system-context-menu", { preventDefault() { menuPrevented = true; } });
  assert.equal(menuPrevented, true, "right-click on the drag area opens no Windows title-bar menu");
  w.destroy();
  assert.equal(h.call("miniUserPlaced"), false, "a new mini window opens by the tray icon again");
  h.call("toggleMiniPlayer()"); w.emit("will-move");
  assert.equal(h.call("miniUserPlaced"), false, "a retired window cannot mark the new one as placed");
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
  // Another app holds MediaPlayPause: Next/Previous are still ours and must be released at the end.
  const keys = new Map();
  const context = vm.createContext({
    globalShortcut: {
      isRegistered: key => keys.has(key),
      register: (key, run) => { if (key === "MediaPlayPause") return false; keys.set(key, run); return true; },
      unregister: key => keys.delete(key),
    },
    sendPlaybackCommand() {},
  });
  const start = source.indexOf("const MEDIA_KEYS");
  vm.runInContext(`let playbackState = { hasTrack: false }; ${source.slice(start, source.indexOf("function broadcastPlayback(", start))}`, context);
  vm.runInContext("playbackState.hasTrack = true; syncMediaKeys(); syncMediaKeys()", context);
  assert.deepEqual([...keys.keys()].sort(), ["MediaNextTrack", "MediaPreviousTrack"]);
  vm.runInContext("playbackState.hasTrack = false; syncMediaKeys()", context);
  assert.equal(keys.size, 0, "Next/Previous are released although Play/Pause was never ours");
}
{
  // Another app holds MediaPlayPause at the first song and lets it go later: the next sync takes it,
  // keys already ours are not registered again, and the end of playback releases all three.
  const keys = new Map(), attempts = [];
  let taken = true;
  const context = vm.createContext({
    globalShortcut: {
      register: (key, run) => {
        attempts.push(key);
        if (keys.has(key) || (key === "MediaPlayPause" && taken)) return false;
        keys.set(key, run); return true;
      },
      unregister: key => keys.delete(key),
    },
    sendPlaybackCommand() {},
  });
  const start = source.indexOf("const MEDIA_KEYS");
  vm.runInContext(`let playbackState = { hasTrack: false }; ${source.slice(start, source.indexOf("function broadcastPlayback(", start))}`, context);
  vm.runInContext("playbackState.hasTrack = true; syncMediaKeys()", context);
  assert.equal(keys.has("MediaPlayPause"), false);
  taken = false; attempts.length = 0;
  vm.runInContext("syncMediaKeys()", context);
  assert.deepEqual([...keys.keys()].sort(), ["MediaNextTrack", "MediaPlayPause", "MediaPreviousTrack"], "Play/Pause comes back once free");
  assert.deepEqual(attempts, ["MediaPlayPause"], "only the missing key is retried");
  attempts.length = 0;
  vm.runInContext("syncMediaKeys()", context);
  assert.deepEqual(attempts, [], "nothing is registered again while all three are ours");
  vm.runInContext("playbackState.hasTrack = false; syncMediaKeys()", context);
  assert.equal(keys.size, 0);
}
{
  // Windows menus treat "&" as an accelerator marker; the tray's now-playing line must keep it.
  let template, tooltip;
  const context = vm.createContext({
    tray: { isDestroyed: () => false, setContextMenu() {}, setToolTip: text => { tooltip = text; } },
    Menu: { buildFromTemplate: items => { template = items; } },
    miniWindow: null, runtimeFeature: () => true, mainWindow: null, PRODUCT_NAME: "HeyKasa",
    updateThumbar() {}, refreshAppearanceAccent() {},
  });
  vm.runInContext(`let playbackState = { hasTrack: true, playing: true, title: "Bridge Over Troubled Water", artist: "Simon & Garfunkel" };
    ${between("updateTrayMenu", "createTray")}\n${between("broadcastPlayback", "positionMiniPlayer")}`, context);
  vm.runInContext("broadcastPlayback()", context);
  assert.equal(template[0].label, "Playing · Bridge Over Troubled Water — Simon && Garfunkel");
  assert.equal(tooltip, "Playing · Bridge Over Troubled Water — Simon & Garfunkel", "tooltips show text as is");
  assert.deepEqual(template.filter(item => item.label?.includes("&")).length, 1, "fixed labels are untouched");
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
}
{
  // The real report handler and broadcastPlayback: a changed song refreshes the title, tray, thumbar,
  // accent and media keys; a tick that only moves the position goes to the mini player alone.
  const reportStart = source.indexOf('secureHandle("heykasa:playback:report"');
  const reportHandler = source.slice(reportStart, source.indexOf("ipcMain.handle", reportStart));
  const handlers = {};
  let calls = [], miniState = null, miniGone = false;
  const spy = name => () => { calls.push(name); };
  const context = vm.createContext({
    secureHandle: (channel, handler) => { handlers[channel] = handler; },
    sanitizePlaybackState, onlyProgressChanged, PRODUCT_NAME: "HeyKasa",
    mainWindow: { isDestroyed: () => false, setTitle: title => calls.push(`title ${title}`) },
    tray: { isDestroyed: () => false, setToolTip: tip => calls.push(`tip ${tip}`) },
    miniWindow: { isDestroyed: () => miniGone, webContents: { send: (channel, state) => { calls.push(`mini ${channel}`); miniState = state; } } },
    miniUserHidden: false, hideMiniPlayer: spy("hide mini"),
    updateTrayMenu: spy("tray menu"), updateThumbar: spy("thumbar"), refreshAppearanceAccent: spy("accent"), syncMediaKeys: spy("media keys"),
  });
  vm.runInContext(`let playbackState = sanitizePlaybackState(null);\n${between("broadcastPlayback", "positionMiniPlayer")}\n${reportHandler}`, context);
  const report = state => { calls = []; return handlers["heykasa:playback:report"](state); };
  const current = () => vm.runInContext("playbackState", context);
  const song = { hasTrack: true, playing: true, canPlay: true, canSkip: true, canPrev: true, title: "A", artist: "Artist", position: 3, duration: 200 };
  const everything = title => [`title ${title} · HeyKasa`, `tip Playing · ${title}`, "tray menu", "thumbar", "mini heykasa:playback:state", "accent", "media keys"];

  assert.equal(report(song), true, "the page gets an acknowledgement, not its state echoed back");
  assert.equal(current().title, "A");
  assert.deepEqual(calls, everything("A — Artist"), "the first song refreshes everything");
  assert.equal(report({ ...song, position: 4 }), true);
  assert.deepEqual(calls, ["mini heykasa:mini:progress"], "a tick reaches only the mini player");
  assert.deepEqual({ ...miniState }, { position: 4, duration: 200 }, "only the new position and duration, never the cover");
  report({ ...song, position: 4, duration: 201 });
  assert.deepEqual(calls, ["mini heykasa:mini:progress"], "a late duration is progress too");
  report({ ...song, title: "B", position: 0 });
  assert.deepEqual(calls, everything("B — Artist"), "a new title refreshes the title, tray and thumbar");
  report({ ...song, title: "B", position: 0, playing: false });
  assert.deepEqual(calls, everything("B — Artist").map(call => call.replace("Playing", "Paused")), "so does a pause");
  report({ ...song, title: "B", position: 0, playing: false, artwork: "data:image/jpeg;base64,/9j/4AAQ" });
  assert.equal(calls.length, 7, "and a new cover");
  miniGone = true;
  report({ ...song, title: "B", position: 9, playing: false, artwork: "data:image/jpeg;base64,/9j/4AAQ" });
  assert.deepEqual(calls, [], "a tick with no mini player open does nothing");
  report({ hasTrack: false });
  assert.deepEqual(calls, ["title HeyKasa", "tip HeyKasa", "tray menu", "thumbar", "accent", "media keys"], "the end of the queue clears the title and tray");

  // The page leaves the cover out unless it changed: an omitted cover keeps the last one,
  // an explicit "" (a new track without a cover) clears it.
  miniGone = false;
  const cover = "https://i.ytimg.com/vi/x/hqdefault.jpg";
  report({ ...song, artwork: cover });
  const { artwork: _omitted, ...withoutCover } = song;
  report({ ...withoutCover, position: 5 });
  assert.equal(current().artwork, cover, "a tick without the cover keeps it");
  assert.deepEqual(calls, ["mini heykasa:mini:progress"], "and is still only progress");
  report({ ...withoutCover, playing: false });
  assert.equal(current().artwork, cover, "a pause without the cover keeps it");
  assert.equal(miniState.artwork, cover, "the mini player's full state still has the cover");
  report({ ...song, title: "C", artwork: "" });
  assert.equal(current().artwork, "", "a new track without a cover clears the old one");
  report({ ...song, title: "D", artwork: "javascript:alert(1)" });
  assert.equal(current().artwork, "", "a bad cover is still rejected");
  for (const bad of [null, "x", 7]) assert.equal(report(bad), true);
  assert.equal(current().hasTrack, false, "a malformed report is an empty state");
}
{
  // The mini player's own script, run against a minimal page built from the file's own ids:
  // what it shows, which keys and buttons send which command, and that text is never markup.
  const html = fs.readFileSync(new URL("../src/miniPlayer.html", import.meta.url), "utf8");
  assert.match(html, /body \{[^}]*-webkit-app-region: drag;/, "the frameless window can be dragged by its body");
  assert.match(html, /\n\s*button \{[^}]*-webkit-app-region: no-drag;/, "buttons stay clickable inside the drag area");
  for (const id of ["title", "artist"]) assert.match(html, new RegExp(`<p [^>]*id="${id}" dir="auto">`), `a long Hebrew or Arabic ${id} is cut at its end, not its beginning`);
  assert(html.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: heykasa-media:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'none'" />`),
    "the page keeps its strict content security policy: no network except cover images, no plugins, no forms");
  const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/, "song text is set as text, never as markup");
  function miniPage(apiOverrides = {}, frames = null) {
    const calls = [], listeners = {};
    const document = { activeElement: null, documentElement: { style: { setProperty() {} }, setAttribute() {}, removeAttribute() {} },
      addEventListener: (type, run) => { listeners[`document:${type}`] = run; } };
    const elements = new Map();
    for (const [tag, id] of html.matchAll(/<[a-z]+\b[^>]*?\bid="([a-z-]+)"[^>]*>/g)) {
      const attrs = new Map();
      elements.set(id, { id, tagName: /^<button/.test(tag) ? "BUTTON" : "DIV", hidden: /\shidden[\s>]/.test(tag), disabled: false,
        textContent: "", title: "", className: "", style: {},
        setAttribute: (name, value) => attrs.set(name, String(value)), getAttribute: name => attrs.get(name) ?? null,
        removeAttribute: name => attrs.delete(name), hasAttribute: name => attrs.has(name),
        addEventListener: (type, run) => { listeners[`${id}:${type}`] = run; },
        dispatch: type => listeners[`${id}:${type}`]?.(),
        focus() { document.activeElement = this; },
        blur() { if (document.activeElement === this) document.activeElement = null; } });
    }
    document.getElementById = id => elements.get(id) || null;
    let onState, onProgress;
    const command = name => () => { calls.push(name); return Promise.resolve(true); };
    const api = { getState: () => new Promise(() => {}), onState: run => { onState = run; }, onProgress: run => { onProgress = run; },
      ready: command("ready"), playPause: command("playPause"), prev: command("prev"), skip: command("skip"),
      openMain: command("openMain"), hide: command("hide"), ...apiOverrides };
    vm.runInNewContext(script, { window: { heykasaMini: api }, document, requestAnimationFrame: run => { if (frames) frames.push(run); else run(); } });
    const get = id => elements.get(id);
    return { calls, get, document, show: state => onState(state), progress: value => onProgress(value),
      click: (id, event) => listeners[`${id}:click`](event),
      key: (key, extra = {}) => { let prevented = false; listeners["document:keydown"]({ key, target: document.activeElement, preventDefault() { prevented = true; }, ...extra }); return prevented; },
      get width() { return get("progress").style.width; }, get time() { return get("time").textContent; } };
  }
  const song = { hasTrack: true, playing: true, canPlay: true, canSkip: true, canPrev: true, title: "A", artist: "Artist", position: 30, duration: 120 };
  for (const id of ["root", "pane", "open", "cover", "glow", "art", "title", "artist", "prev", "play", "play-icon", "skip", "time", "progress", "empty", "hide"]) {
    assert(miniPage().get(id), `the page has #${id}`);
  }
  {
    // Before a song: only the hint and Hide; main is not told the player is drawn.
    const page = miniPage();
    assert.deepEqual([page.get("pane").hidden, page.get("open").hidden, page.get("empty").hidden], [true, true, false]);
    assert.deepEqual(page.calls, [], "an empty page never acknowledges rendering");
    page.show(song);
    assert.deepEqual([page.get("pane").hidden, page.get("open").hidden, page.get("empty").hidden], [false, false, true]);
    assert.deepEqual(page.calls, ["ready"], "the first drawn song acknowledges rendering once");
    page.show({ ...song, title: "B" });
    assert.deepEqual(page.calls, ["ready"]);
    assert.deepEqual([page.get("title").textContent, page.get("artist").textContent], ["B", "Artist"]);
    page.show({ hasTrack: false });
    assert.deepEqual([page.get("pane").hidden, page.get("open").hidden, page.get("empty").hidden], [true, true, false], "an ended queue shows the hint again");
  }
  {
    // A refused acknowledgement is retried with the next state.
    let asked = 0; const retry = miniPage({ ready: () => { asked += 1; return Promise.resolve(asked > 1); } });
    retry.show(song); await tick(); retry.show(song); await tick(); retry.show(song); await tick();
    assert.equal(asked, 2, "asks again after a refusal, and stops once accepted");
    // The queue ended before the song was painted: nothing drawn, so nothing to acknowledge.
    const frames = [], late = miniPage({}, frames);
    late.show(song); late.show({ hasTrack: false });
    while (frames.length) frames.shift()();
    assert.deepEqual(late.calls, []);
    late.show(song); while (frames.length) frames.shift()();
    assert.deepEqual(late.calls, ["ready"], "the next song still acknowledges");
  }
  {
    // Progress line and time: clamped, whole song lengths, hours when needed.
    const page = miniPage();
    page.show(song);
    assert.deepEqual([page.width, page.time], ["25%", "0:30 / 2:00"]);
    page.show({ ...song, position: 60 }); assert.equal(page.width, "50%");
    page.show({ ...song, position: 500 }); assert.deepEqual([page.width, page.time], ["100%", "2:00 / 2:00"], "never past the end");
    page.show({ ...song, position: -5 }); assert.equal(page.width, "0%", "never before the start");
    page.show({ ...song, duration: 0 }); assert.deepEqual([page.width, page.time], ["0%", "0:30"], "no line until the duration is known");
    page.show({ ...song, position: undefined, duration: undefined }); assert.deepEqual([page.width, page.time], ["0%", ""]);
    assert.equal(page.progress({ position: 90, duration: 120 }), undefined);
    assert.deepEqual([page.width, page.time], ["75%", "1:30 / 2:00"], "the small progress message moves the line and the time");
    page.progress({ position: 3725, duration: 7325 }); assert.equal(page.time, "1:02:05 / 2:02:05");
    page.progress({}); assert.deepEqual([page.width, page.time], ["0%", ""]);
    page.show(song);
    page.show({ hasTrack: false }); page.progress({ position: 1, duration: 2 });
    assert.deepEqual([page.width, page.time], ["25%", "0:30 / 2:00"], "progress with no song drawn is ignored");
  }
  {
    // Play/Pause label and icon, disabled buttons, and focus that never sticks on a disabled button.
    const page = miniPage();
    page.show(song);
    assert.deepEqual([page.get("play").getAttribute("aria-label"), page.get("play").title], ["Pause", "Pause (Space)"]);
    const pauseIcon = page.get("play-icon").getAttribute("d");
    page.show({ ...song, playing: false });
    assert.deepEqual([page.get("play").getAttribute("aria-label"), page.get("play").title], ["Play", "Play (Space)"]);
    assert.notEqual(page.get("play-icon").getAttribute("d"), pauseIcon, "the icon changes with the label");
    for (const id of ["open", "prev", "play", "skip", "hide"]) {
      page.get(id).focus(); page.show({ ...song, playing: id !== "play" });
      assert.equal(page.document.activeElement.id, id, `${id} keeps focus across a playback update`);
    }
    page.get("skip").focus(); page.show({ ...song, canSkip: false });
    assert.deepEqual([page.get("skip").disabled, page.document.activeElement.id], [true, "play"], "focus leaves a button that got disabled");
    page.show({ ...song, canSkip: false, canPrev: false, canPlay: false });
    assert.deepEqual([page.get("prev").disabled, page.get("play").disabled, page.get("skip").disabled], [true, true, true]);
    page.show(song);
    assert.deepEqual([page.get("prev").disabled, page.get("play").disabled, page.get("skip").disabled], [false, false, false]);
  }
  {
    // Buttons and keys send exactly the commands the main process accepts.
    const page = miniPage();
    page.show(song); page.calls.length = 0;
    for (const id of ["prev", "play", "skip", "open", "hide"]) page.click(id);
    assert.deepEqual(page.calls, ["prev", "playPause", "skip", "openMain", "hide"]);
    page.calls.length = 0;
    for (const key of [" ", "k", "K", "ArrowLeft", "ArrowRight", "Escape"]) assert.equal(page.key(key), true, `${JSON.stringify(key)} is handled`);
    assert.deepEqual(page.calls, ["playPause", "playPause", "playPause", "prev", "skip", "hide"]);
    page.calls.length = 0;
    // A mouse click (detail 1) hands focus back to the page, so the next Space is play/pause, not Next again.
    page.get("skip").focus(); page.click("skip", { detail: 1 });
    assert.equal(page.document.activeElement, null, "a mouse click does not keep focus on the button");
    assert.equal(page.key(" "), true);
    assert.deepEqual(page.calls, ["skip", "playPause"]);
    // A keyboard press of the button (detail 0) keeps focus where the keyboard user is.
    page.get("skip").focus(); page.click("skip", { detail: 0 });
    assert.equal(page.document.activeElement.id, "skip");
    page.calls.length = 0;
    assert.equal(page.key(" "), false, "Space on a focused button is that button's own click");
    assert.equal(page.key("Enter"), false, "the first Enter is the focused button's own click");
    assert.equal(page.key("Enter", { repeat: true }), true, "a held Enter does not press it again and again");
    assert.equal(page.key("ArrowRight", { repeat: true }), false, "a held key does not skip through the queue");
    for (const modifier of ["ctrlKey", "altKey", "metaKey"]) assert.equal(page.key("ArrowLeft", { [modifier]: true }), false);
    for (const other of ["a", "Enter", "Tab", "ArrowUp"]) assert.equal(page.key(other), false);
    assert.deepEqual(page.calls, []);
    page.show({ ...song, canSkip: false, canPrev: false, canPlay: false });
    page.document.activeElement = null;
    for (const key of [" ", "ArrowLeft", "ArrowRight"]) page.key(key);
    for (const id of ["prev", "play", "skip"]) page.click(id);
    assert.deepEqual(page.calls, [], "a disabled control sends nothing, by key or by click");
    page.show({ hasTrack: false });
    for (const key of [" ", "ArrowLeft", "ArrowRight"]) assert.equal(page.key(key), false);
    assert.equal(page.key("Escape"), true);
    assert.deepEqual(page.calls, ["hide"], "with no song only Esc does anything");
    // Hide and Open make the window go away. Whichever way they were triggered, no button keeps
    // focus, so the next time the mini player shows Space is play/pause and not "hide again".
    page.show(song);
    for (const [id, leave] of [["hide", () => page.click("hide", { detail: 0 })], ["open", () => page.click("open", { detail: 0 })], ["skip", () => page.key("Escape")]]) {
      page.get(id).focus(); leave();
      assert.equal(page.document.activeElement, null, `no focused button is left behind (${id})`);
    }
    page.calls.length = 0;
    assert.equal(page.key(" "), true);
    assert.deepEqual(page.calls, ["playPause"]);
  }
  {
    // Covers: https or a base64 image only; anything else shows the placeholder tile. Text stays text.
    const cover = artwork => { const page = miniPage(); page.show({ ...song, artwork }); return page; };
    for (const ok of ["https://i.ytimg.com/vi/x/hqdefault.jpg", "https://lh3.googleusercontent.com/a", "data:image/jpeg;base64,/9j/4AAQ", "data:image/png;base64,iVBORw0KGgo="]) {
      const page = cover(ok);
      assert.deepEqual([page.get("cover").getAttribute("src"), page.get("cover").hidden, page.get("glow").getAttribute("src"), page.get("glow").hidden, page.get("art").hidden], [ok, false, ok, false, true], ok);
    }
    // Only YouTube's 4:3 frames (bars above and below a 16:9 picture) are zoomed; 16:9 files and other hosts are not.
    for (const [url, zoomed] of [
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", true],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/sddefault.jpg", true],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/default.jpg", true],
      ["https://i.ytimg.com/vi_webp/dQw4w9WgXcQ/hqdefault.webp", true],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", false],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg", false],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg", false],
      ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg?sqp=-oaymwEcCNACELwBSFXyq4qpAw4IARUAAIhCGAFwAcABBg==&rs=AOn4CLA", false],
      ["https://lh3.googleusercontent.com/hqdefault.jpg", false],
      ["https://example.com/vi/x/hqdefault.jpg", false],
      ["data:image/jpeg;base64,/9j/4AAQ", false],
    ]) assert.equal(cover(url).get("cover").className, zoomed ? "letterboxed" : "", url);
    for (const bad of ["data:image/svg+xml;base64,PHN2Zy8+", "data:text/html;base64,PGI+", "data:image/png;base64,AAAA\" onerror=\"x", "javascript:alert(1)", "http://i.ytimg.com/a.jpg", ""]) {
      const page = cover(bad);
      assert.deepEqual([page.get("cover").getAttribute("src"), page.get("cover").hidden, page.get("glow").getAttribute("src"), page.get("glow").hidden, page.get("art").hidden], [null, true, null, true, false], bad);
    }
    const page = cover("https://i.ytimg.com/vi/x/hqdefault.jpg");
    page.show({ ...song, artwork: "" });
    assert.deepEqual([page.get("cover").getAttribute("src"), page.get("cover").hidden, page.get("art").hidden], [null, true, false], "a song without a cover drops the last one");
    // A cover link that fails to load: the placeholder, also after a pause, until another cover comes.
    const broken = cover("https://i.ytimg.com/vi/gone/hqdefault.jpg");
    broken.get("cover").dispatch("error");
    const shown = () => [broken.get("cover").hidden, broken.get("glow").hidden, broken.get("art").hidden];
    assert.deepEqual(shown(), [true, true, false]);
    broken.show({ ...song, playing: false, artwork: "https://i.ytimg.com/vi/gone/hqdefault.jpg" });
    assert.deepEqual(shown(), [true, true, false], "a pause does not bring the torn image back");
    broken.show({ ...song, title: "B", artwork: "https://i.ytimg.com/vi/next/hqdefault.jpg" });
    assert.deepEqual(shown(), [false, false, true], "the next song's cover shows");
    broken.show({ ...song, artwork: "https://i.ytimg.com/vi/gone/hqdefault.jpg" });
    assert.deepEqual([...shown(), broken.get("cover").getAttribute("src")], [false, false, true, "https://i.ytimg.com/vi/gone/hqdefault.jpg"], "a cover that failed once is tried again later");
    const hostile = cover(""); hostile.show({ ...song, title: '<img src=x onerror="1">', artist: "<b>" });
    assert.deepEqual([hostile.get("title").textContent, hostile.get("artist").textContent], ['<img src=x onerror="1">', "<b>"]);
    hostile.show({ ...song, title: "", artist: "" });
    assert.deepEqual([hostile.get("title").textContent, hostile.get("artist").textContent], ["HeyKasa", ""]);
  }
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
console.log("PASS: opt-in startup, rendered controls and first-frame readiness, cancellation, reuse, stale windows, stalled rendering, file failure, renderer crash, catalog song state, report routing, mini player drawing, keys, buttons and local artwork");
