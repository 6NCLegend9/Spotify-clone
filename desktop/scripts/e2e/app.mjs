// Windows end-to-end check: the real desktop main process (../../src/main.mjs, unpackaged) loading
// the real website built from this commit on loopback. Run by e2e-windows.mjs, which starts the
// site and Electron and kills both. Electron runs this file as its main script, like check-thumbar.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probe, role } from "./hooks.mjs";
import "../../src/main.mjs";
import { app, BrowserWindow } from "electron";
import { localPageUrl } from "../../src/localPages.mjs";
import { sineWav, sleep, waitFor } from "./helpers.mjs";

const ORIGIN = new URL(process.env.HEYKASA_DESKTOP_URL || "http://localhost:3003").origin;
const OUTPUT = path.resolve(process.env.HEYKASA_E2E_ARTIFACTS || "artifacts/desktop-e2e");
const MINI_URL = localPageUrl("miniPlayer.html");
const FILE_NAME = "HeyKasa E2E - Lagoon Tone.wav";
// tagsFromFileName (src/utils/localFiles.mjs): "Artist - Title.ext"; the WAV has no tags.
const TITLE = "Lagoon Tone";
const ARTIST = "HeyKasa E2E";
const SELF_TIMEOUT_MS = 7 * 60_000; // under the launcher's 8 minutes, so the evidence gets written

const log = [];
const pageErrors = [];
const consoleErrors = [];
const networkErrors = [];
const note = (event, data = {}) => {
  const entry = { at: new Date().toISOString(), event, ...data };
  log.push(entry);
  console.log(`[e2e] ${event} ${JSON.stringify(data).slice(0, 3000)}`);
};

// Page errors and console output from the first moment of every window, via the DevTools protocol.
function watch(window) {
  const contents = window.webContents;
  const name = () => (contents.getURL().startsWith(MINI_URL) ? "mini" : "main");
  try {
    contents.debugger.attach("1.3");
  } catch (error) {
    probe.mainErrors.push(`debugger attach failed: ${error.message}`);
    return;
  }
  contents.debugger.on("message", (_event, method, params) => {
    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails || {};
      pageErrors.push({ window: name(), url: contents.getURL(), text: details.exception?.description || details.text || "unknown" });
    } else if (method === "Runtime.consoleAPICalled") {
      const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? arg.type).join(" ");
      log.push({ at: new Date().toISOString(), event: "console", window: name(), type: params.type, text: text.slice(0, 2000) });
      if (params.type === "error" || params.type === "assert") consoleErrors.push({ window: name(), text });
    } else if (method === "Log.entryAdded" && params.entry?.level === "error") {
      const { source, text, url } = params.entry;
      // The test site has no database or accounts, so failed API requests are expected; they are kept as evidence.
      (source === "network" ? networkErrors : consoleErrors).push({ window: name(), source, text, url });
    }
  });
  void contents.debugger.sendCommand("Runtime.enable").catch(() => {});
  void contents.debugger.sendCommand("Log.enable").catch(() => {});
}

const cdp = (window, method, params = {}) => window.webContents.debugger.sendCommand(method, params);
const js = (window, source) => window.webContents.executeJavaScript(source, true);
const lastReport = () => probe.reports.at(-1)?.state || null;
const trayItem = (label) => {
  const item = probe.trayMenu?.items.find((entry) => entry.label === label);
  assert(item, `tray menu has "${label}" (has: ${probe.trayMenu?.items.map((entry) => entry.label).join(", ")})`);
  return item;
};

// The "Your files" engine plays a detached new Audio() (localPlayerStore.js), so find it on the heap.
async function audioElements(window) {
  const group = "heykasa-e2e";
  try {
    const { result: prototype } = await cdp(window, "Runtime.evaluate", { expression: "HTMLAudioElement.prototype", objectGroup: group });
    const { objects } = await cdp(window, "Runtime.queryObjects", { prototypeObjectId: prototype.objectId, objectGroup: group });
    const { result } = await cdp(window, "Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration: "function () { return this.filter((audio) => String(audio.src).startsWith('blob:')).map((audio) => ({ paused: audio.paused, currentTime: audio.currentTime, duration: audio.duration })); }",
      returnByValue: true,
      objectGroup: group,
    });
    return result.value;
  } finally {
    await cdp(window, "Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => {});
  }
}

async function onlyAudio(window) {
  const list = await audioElements(window);
  assert.equal(list.length, 1, `exactly one blob <audio> plays the file (found ${JSON.stringify(list)})`);
  return list[0];
}

const miniView = (mini) => js(mini, `(() => ({
  title: document.getElementById("title")?.textContent.trim() || "",
  artist: document.getElementById("artist")?.textContent.trim() || "",
  width: parseFloat(document.getElementById("progress")?.style.width || "NaN"),
  time: document.getElementById("time")?.textContent || "",
  images: [...document.querySelectorAll("#root img")].filter((image) => image.getBoundingClientRect().width > 0).length,
  placeholder: document.getElementById("art")?.getBoundingClientRect().width > 0,
  play: document.getElementById("play")?.getAttribute("aria-label") || "",
  skipDisabled: document.getElementById("skip")?.disabled === true,
}))()`);

// One play-pause through a given path; checks the page's <audio>, the main-process report, tray and mini player.
async function expectPlaying(main, mini, playing, via) {
  await waitFor(`${via}: report playing=${playing}`, () => lastReport()?.playing === playing && lastReport());
  await waitFor(`${via}: <audio> paused=${!playing}`, async () => (await onlyAudio(main)).paused === !playing);
  await waitFor(`${via}: tray tooltip`, () => probe.tooltip === `${playing ? "Playing" : "Paused"} · ${TITLE} — ${ARTIST}`);
  assert.equal(trayItem(playing ? "Pause" : "Play").enabled, true, `${via}: tray play-pause item`);
  if (process.platform === "win32") assert.equal(probe.thumbar?.[1]?.tooltip, playing ? "Pause" : "Play", `${via}: thumbar play-pause tooltip`);
  if (mini) await waitFor(`${via}: mini play icon`, async () => (await miniView(mini)).play === (playing ? "Pause" : "Play"));
  note("play-pause", { via, playing });
}

async function run() {
  // 1. Start: the main window loads the loopback site with the preload bridge.
  const main = await waitFor("main window", () => probe.windows[0]);
  await waitFor("main window on the loopback site", () => main.webContents.getURL().startsWith(`${ORIGIN}/`) && !main.webContents.isLoading(), { timeout: 90_000 });
  await waitFor("main window visible", () => main.isVisible());
  const bridge = await waitFor("preload bridge", () => js(main, `(() => {
    const api = window.heykasaDesktop;
    return api && typeof api.playback?.report === "function" && typeof api.playback?.onCommand === "function"
      && typeof api.updates?.getStatus === "function" ? Object.keys(api).sort() : null;
  })()`));
  note("bridge", { keys: bridge });
  const info = await js(main, "window.heykasaDesktop.getInfo()");
  note("info", info);
  assert.equal(info.packaged, false);
  assert.equal(info.productName, "HeyKasa");

  // Untrusted navigation and pop-ups stay out of the app window (security.mjs, installNavigationGuards).
  const windowCount = BrowserWindow.getAllWindows().length;
  await js(main, `window.open("https://example.com/heykasa-e2e-popup", "_blank"); undefined`);
  await js(main, `location.href = "https://example.com/heykasa-e2e-navigate"; undefined`);
  await sleep(1500);
  await waitFor("main window back to idle", () => !main.webContents.isLoading());
  assert.equal(new URL(main.webContents.getURL()).origin, ORIGIN, "main window stays on the app origin");
  assert.equal(BrowserWindow.getAllWindows().length, windowCount, "no pop-up window opened");
  assert.deepEqual([...probe.external].sort(), ["https://example.com/heykasa-e2e-navigate", "https://example.com/heykasa-e2e-popup"], "untrusted URLs go to the system browser (stubbed) instead");

  // 7. Updater: an unpackaged build reports "disabled" without touching any feed, and the app stays usable.
  const updates = await js(main, "window.heykasaDesktop.updates.getStatus()");
  assert.equal(updates.state, "disabled", JSON.stringify(updates));
  assert.equal(updates.detail, "Updates are disabled in development builds.");
  const checked = await js(main, "window.heykasaDesktop.updates.check()");
  assert.equal(checked.state, "disabled", JSON.stringify(checked));
  note("updater", { updates, checked });

  // 2. Your files: guests reach /library/files directly (the Library tile is for signed-in accounts).
  await js(main, `location.assign("/library/files"); undefined`);
  // Wait for the empty list from IndexedDB, so the stored list cannot replace the file being added.
  try {
    await waitFor("Your files page, loaded and empty", () => js(main, `(() => {
      const page = document.querySelector("main.page-library");
      return Boolean(page?.querySelector('input[type="file"]')) && page.querySelector("h1")?.textContent === "Your files"
        && page.textContent.includes("Add music from this device");
    })()`), { timeout: 60_000 });
  } catch (error) {
    // Say what was on screen instead, so a CI failure names its cause.
    const seen = await js(main, `(async () => {
      const text = (document.querySelector("main")?.innerText || document.body.innerText || "").replace(/\\s+/g, " ");
      const at = text.indexOf("On this device");
      const probeDb = await new Promise((resolve) => {
        const request = indexedDB.open("heykasa-your-files", 1);
        const timer = setTimeout(() => resolve("open still pending after 3 s"), 3000);
        request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "id" });
        request.onsuccess = () => { clearTimeout(timer); request.result.close(); resolve("opened"); };
        request.onerror = () => { clearTimeout(timer); resolve("error: " + request.error?.name); };
        request.onblocked = () => resolve("blocked");
      });
      return {
        url: location.href,
        shimmer: Boolean(document.querySelector("main .animate-shimmer")),
        list: at >= 0 ? text.slice(at, at + 400) : "(no 'On this device' heading)",
        databases: indexedDB.databases ? (await indexedDB.databases()).map((db) => db.name) : "n/a",
        probeDb,
      };
    })()`).catch((reason) => ({ unavailable: String(reason) }));
    const session = await js(main, `fetch("/api/auth/session", { cache: "no-store" }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 200) }))`).catch((reason) => ({ failed: String(reason) }));
    note("your-files-timeout", { seen, session, pageErrors: pageErrors.slice(-5), consoleErrors: consoleErrors.slice(-5), networkErrors: networkErrors.slice(-5) });
    throw error;
  }
  const wavPath = path.join(probe.userData, FILE_NAME);
  fs.writeFileSync(wavPath, sineWav({ seconds: 120 }));
  const { root } = await cdp(main, "DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp(main, "DOM.querySelector", { nodeId: root.nodeId, selector: 'main.page-library input[type="file"]' });
  assert(nodeId, "file input found");
  await cdp(main, "DOM.setFileInputFiles", { nodeId, files: [wavPath] });
  await waitFor("file listed", () => js(main, `Boolean(document.querySelector('button[aria-label="Play ${TITLE}"]'))`), { timeout: 60_000 });
  note("file added", { wavPath });
  await js(main, `document.querySelector('button[aria-label="Play ${TITLE}"]').click(); undefined`);

  // 3. The main process gets the track through heykasa:playback:report, and its clock moves.
  const first = await waitFor("report: the file is playing", () => {
    const state = lastReport();
    return state?.hasTrack && state.playing && state.title === TITLE && state.duration > 0 && state;
  });
  assert.equal(first.artist, ARTIST);
  assert.equal(first.canPlay, true);
  assert.equal(first.canSkip, false, "one file: nothing to skip to");
  assert.equal(first.artwork, "", "no cover in a plain WAV");
  assert.equal(probe.reports.at(-1).result, true, "the report handler acknowledges instead of echoing the state");
  const start = first.position ?? 0;
  await waitFor("report: position advances", () => (lastReport()?.position ?? 0) >= start + 2, { timeout: 15_000 });
  await waitFor("window title", () => main.getTitle() === `${TITLE} — ${ARTIST} · HeyKasa`);
  await waitFor("tray tooltip", () => probe.tooltip === `Playing · ${TITLE} — ${ARTIST}`);
  assert.equal((await onlyAudio(main)).paused, false);
  assert(probe.shortcuts.has("MediaPlayPause"), "media keys registered while a track is loaded");
  for (const key of ["MediaPlayPause", "MediaNextTrack", "MediaPreviousTrack"]) {
    assert.equal(probe.registered.get(key), true, `${key}: Windows accepted the registration`);
  }
  note("playing", { report: lastReport(), title: main.getTitle(), tooltip: probe.tooltip, registered: Object.fromEntries(probe.registered) });

  // 4. Mini player, opened by the tray menu's own item.
  trayItem("Show mini player").click();
  const mini = await waitFor("mini player shown", () => BrowserWindow.getAllWindows().find((window) => window !== main && window.webContents.getURL() === MINI_URL && window.isVisible()));
  const view = await waitFor("mini player rendered the track", async () => {
    const value = await miniView(mini);
    return value.title === TITLE && value;
  });
  assert.equal(view.artist, ARTIST);
  assert.equal(view.images, 0, "no cover: no <img>");
  assert.equal(view.placeholder, true, "no cover: the placeholder tile");
  assert.equal(view.play, "Pause");
  assert.equal(view.skipDisabled, true);
  // Everything sits inside the 380x104 window and the title stops before the Hide "x".
  const layout = await js(mini, `(() => {
    const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    return { hide: box("hide"), skip: box("skip"), title: box("title"), cover: box("open"), width: innerWidth, height: innerHeight };
  })()`);
  // 380x104 is the size miniPlayer.html is drawn for (main.mjs createMiniPlayer); 2px of slack for the platform.
  const [miniWidth, miniHeight] = mini.getContentSize();
  assert(Math.abs(miniWidth - 380) <= 2 && Math.abs(miniHeight - 104) <= 2, `the mini window is about 380x104 (${miniWidth}x${miniHeight})`);
  assert(layout.title.right <= layout.hide.left, `the title stops before Hide (${JSON.stringify(layout)})`);
  assert(layout.cover.right <= layout.title.left && layout.skip.bottom <= layout.height && layout.hide.right <= layout.width, `cover, controls and Hide fit the window (${JSON.stringify(layout)})`);
  await sleep(3500);
  const later = await miniView(mini);
  assert(later.width > view.width, `progress line grows (${view.width}% -> ${later.width}%)`);
  assert.match(later.time, /^\d+:\d\d \/ \d+:\d\d$/, `shows position / length (${later.time})`);
  note("mini", { view, later, layout });

  // 5. Routing: every native control reaches the page through sendPlaybackCommand.
  probe.shortcuts.get("MediaPlayPause")();
  await expectPlaying(main, mini, false, "media key callback");
  trayItem("Play").click();
  await expectPlaying(main, mini, true, "tray menu");
  if (process.platform === "win32") {
    probe.thumbar[1].click();
    await expectPlaying(main, mini, false, "thumbar button");
  } else {
    probe.shortcuts.get("MediaPlayPause")();
    await expectPlaying(main, mini, false, "media key callback");
  }
  await js(mini, `document.getElementById("play").click(); undefined`);
  await expectPlaying(main, mini, true, "mini player button");
  // The mini player's own keys travel the same way: page -> preload -> main -> website.
  const press = (key) => js(mini, `document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); undefined`);
  await press(" ");
  await expectPlaying(main, mini, false, "mini player Space key");
  await press("k");
  await expectPlaying(main, mini, true, "mini player K key");

  assert.equal(trayItem("Skip").enabled, false, "tray Skip disabled on the last file");
  const before = await onlyAudio(main);
  probe.shortcuts.get("MediaNextTrack")();
  await sleep(1500);
  const after = await onlyAudio(main);
  assert.equal(after.paused, false, "skip on the last file keeps playing");
  assert(after.currentTime >= before.currentTime, "skip on the last file does not restart or switch");
  assert.equal(lastReport().title, TITLE);
  assert.equal(lastReport().canSkip, false);
  note("skip on last file", { before, after });

  // 6. Close goes to the tray; the music keeps playing; a second launch brings the window back.
  main.close();
  await waitFor("main window hidden", () => !main.isVisible());
  assert.equal(main.isDestroyed(), false, "close hides instead of quitting");
  await sleep(1500);
  assert.equal((await onlyAudio(main)).paused, false, "music keeps playing in the tray");
  const env = { ...process.env, HEYKASA_E2E_ROLE: "second", HEYKASA_E2E_USER_DATA: probe.userData };
  delete env.ELECTRON_RUN_AS_NODE;
  const second = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  const secondExit = await Promise.race([
    new Promise((resolve) => second.once("exit", (code) => resolve(code))),
    sleep(30_000).then(() => { second.kill(); return "timeout"; }),
  ]);
  note("second instance", { exit: secondExit });
  assert.equal(secondExit, 0, "second instance hands over and exits");
  await waitFor("second launch shows the main window", () => main.isVisible());
  await waitFor("second launch hides the mini player", () => mini.isDestroyed() || !mini.isVisible());

  // Quit from the tray; will-quit (below) confirms every window closed.
  const quit = new Promise((resolve) => app.once("will-quit", (event) => {
    event.preventDefault();
    resolve(BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).length);
  }));
  trayItem("Quit HeyKasa").click();
  const openWindows = await Promise.race([quit, sleep(30_000).then(() => "timeout")]);
  assert.equal(openWindows, 0, "quit closes every window");
  note("quit");
}

let finished = false;
async function finish(error) {
  if (finished) return;
  finished = true;
  fs.mkdirSync(OUTPUT, { recursive: true });
  const failures = [
    ...(error ? [`test: ${error.stack || error.message || error}`] : []),
    ...probe.mainErrors.map((text) => `main: ${text}`),
    ...probe.errorBoxes.map((text) => `error dialog: ${text}`),
    ...pageErrors.map((entry) => `renderer pageerror (${entry.window} ${entry.url}): ${entry.text}`),
    ...consoleErrors.map((entry) => `renderer console error (${entry.window}): ${entry.text}${entry.url ? ` ${entry.url}` : ""}`),
  ];
  if (failures.length) {
    for (const window of BrowserWindow.getAllWindows()) {
      const name = window.webContents.getURL().startsWith(MINI_URL) ? "mini" : "main";
      try {
        fs.writeFileSync(path.join(OUTPUT, `${name}-${window.id}.png`), (await window.webContents.capturePage()).toPNG());
      } catch { /* a hidden or closing window may not paint */ }
    }
  }
  try {
    fs.cpSync(path.join(probe.userData, "logs"), path.join(OUTPUT, "app-logs"), { recursive: true });
  } catch { /* the app may not have written logs */ }
  fs.writeFileSync(path.join(OUTPUT, "results.json"), JSON.stringify({
    passed: failures.length === 0,
    failures,
    reports: probe.reports.slice(-40),
    networkErrors,
    external: probe.external,
    log,
  }, null, 2));
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  if (!failures.length) console.log("PASS: desktop app + loopback site: bridge, navigation guard, Your files playback, report, title, tray, mini player, media key / tray / thumbar / mini routing, skip on last file, close to tray, second instance, quit, updater");
  app.exit(failures.length ? 1 : 0);
}

if (role === "first") {
  app.on("browser-window-created", (_event, window) => watch(window));
  const timer = setTimeout(() => void finish(new Error(`Timed out after ${SELF_TIMEOUT_MS} ms`)), SELF_TIMEOUT_MS);
  app.whenReady()
    .then(run)
    .then(() => finish(null), (error) => finish(error))
    .finally(() => clearTimeout(timer));
}
