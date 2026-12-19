// Play on any device: the real RemoteButton, RemoteWatcher, remoteClient and signed-envelope check in two
// browser contexts (a desktop and a phone). The Supabase channel is a relay between the two pages, /api/remote
// is answered here with the real remote.mjs validation and a real P-256 signature, and the player is a small
// store that obeys the same window events the real player does. No external requests are sent.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const harness = require("../component-harness.cjs");
const output = path.join(harness.root, "artifacts/remote");
fs.mkdirSync(output, { recursive: true });
const url = "http://127.0.0.1:3000/__remote-qa";
const channel = "remote-qa0000000000000000000000000000";
const catalog = Object.fromEntries(["qaRemote001", "qaRemote002", "qaRemote003"].map((id, index) => [id, { id, title: `Remote song ${index + 1}`, channel: "Remote Artist", duration: 200, thumbnail: "" }]));
const queue = Object.values(catalog).map((track, index) => ({ ...track, queueEntryId: `entry-${index}` }));

const stubs = {
  "react-redux": harness.stubs.reactRedux,
  "lucide-react": harness.stubs.lucide,
  "next/navigation": "exports.usePathname = () => '/';",
  "react-hot-toast": "const toast = (message) => { window.qaToasts.push(String(message)); }; toast.error = (message) => window.qaToasts.push('error: ' + message); exports.__esModule = true; exports.default = toast;",
  "@/components/Jam/JamProvider": "exports.useJam = () => null;",
  "@/hooks/useAccountScope": "exports.__esModule = true; exports.default = () => ({ status: 'authenticated', key: 'account:qa', owner: 'account:qa' });",
  "@/hooks/usePlaybackRequest": "exports.__esModule = true; exports.default = () => ({ begin: () => () => true });",
  "@/redux/features/playerSlice": "exports.startYoutubePlayback = (payload) => ({ type: 'qa/start', payload }); exports.appendToQueue = (payload) => ({ type: 'qa/append', payload }); exports.playNextToQueue = (payload) => ({ type: 'qa/next', payload });",
  "@/redux/features/settingsSlice": "exports.updateSetting = (payload) => ({ type: 'qa/setting', payload });",
  "@/services/libraryApi": "exports.hydrateYouTubeTracks = async (ids) => ids.map((id) => window.qaCatalog[id]).filter(Boolean);",
  // The realtime channel: whatever one page broadcasts, Node hands to the other page.
  "@/utils/supabaseClient": `
exports.isSupabaseConfigured = () => true;
exports.getSupabase = async () => ({
  channel(name) {
    const handlers = {};
    const raw = {
      on(type, filter, handler) { (handlers[filter.event] ||= []).push(handler); return raw; },
      subscribe(callback) { window.qaDeliver = (event, payload) => (handlers[event] || []).forEach((handler) => handler({ payload })); setTimeout(() => callback("SUBSCRIBED"), 50); return raw; },
      send: async ({ event, payload }) => (await window.qaRelay({ channel: name, event, payload })) ? "ok" : "error",
    };
    return raw;
  },
  removeChannel: async () => {},
});`,
  "@/qa/app": `
const React = require("react");
const { createRoot } = require("react-dom/client");
const { default: RemoteButton, RemoteWatcher, RemoteClock } = require("@/components/MusicPlayer/RemoteButton");
const { createStore } = require("@/qa/store");
const { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_SKIP_EVENT } = require("@/utils/jam.mjs");
const player = (state = window.qaInitialPlayer, action) => {
  if (action.type === "qa/start") {
    const { queue, index, startAt, playing } = action.payload;
    return { ...state, youtubeQueue: queue, youtubeVideo: queue[index], position: startAt, isPlaying: playing };
  }
  if (action.type === "qa/playing") return { ...state, isPlaying: action.payload };
  if (action.type === "qa/tick") return { ...state, position: state.position + action.payload };
  return state;
};
const settings = (state = { masterVolume: 1 }, action) => (action.type === "qa/setting" ? { ...state, [action.payload.key]: action.payload.value } : state);
window.qaStore = createStore((state = {}, action) => ({ player: player(state.player, action), settings: settings(state.settings, action) }));
window.addEventListener("heykasa:jam-seek", (event) => window.qaControls.push("seek:" + Math.round(event.detail.currentTime)));
// The real player answers these events (media keys, Remote); this one only records them.
window.addEventListener(DESKTOP_PLAY_PAUSE_EVENT, (event) => { window.qaControls.push(event.detail.playing ? "play" : "pause"); window.qaStore.dispatch({ type: "qa/playing", payload: event.detail.playing }); });
window.addEventListener(DESKTOP_SKIP_EVENT, () => window.qaControls.push("next"));
setInterval(() => { if (window.qaStore.getState().player.isPlaying) window.qaStore.dispatch({ type: "qa/tick", payload: 0.25 }); }, 250);
const { useSelector } = require("react-redux");
function Clock() {
  const video = useSelector((state) => state.player.youtubeVideo);
  const position = useSelector((state) => state.player.position);
  return video ? React.createElement(RemoteClock, { id: video.id, position, duration: 200 }) : null;
}
createRoot(document.getElementById("root")).render(React.createElement("div", { style: { padding: 16 } },
  React.createElement(RemoteButton), React.createElement(RemoteWatcher), React.createElement(Clock)));`,
  "@/qa/store": harness.stubs.store,
};

(async () => {
  const { remoteCommand, remotePresence } = await import(pathToFileURL(path.join(harness.root, "src/utils/remote.mjs")).href);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const sign = (event, payload) => {
    const message = JSON.stringify({ roomId: channel, event, senderId: `qa:${payload.deviceId}`, role: "owner", payload, at: Date.now(), id: crypto.randomUUID() });
    return { message, signature: crypto.sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url") };
  };
  const code = harness.bundle(["@/qa/app"], stubs);
  const browser = await chromium.launch(harness.browserOptions());
  const pages = [], errors = [], refused = [], commands = [];
  const results = [];
  try {
    const openDevice = async (name, options, initialPlayer) => {
      const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
      await harness.open(context, url, async (route) => {
        const request = route.request(), target = new URL(request.url());
        if (target.pathname !== "/api/remote") return false;
        if (request.method() === "GET") await route.fulfill({ json: { success: true, channel, publicKey: jwk } });
        else {
          const body = request.postDataJSON();
          const payload = body.event === "presence" ? remotePresence(body.payload) : body.event === "command" ? remoteCommand(body.payload) : null;
          if (!payload) { refused.push(body); await route.fulfill({ status: 400, json: { success: false } }); return true; }
          if (body.event === "command") commands.push({ from: name, action: payload.action, state: payload.state, position: payload.position, volume: payload.volume });
          await route.fulfill({ json: { success: true, data: sign(body.event, payload) } });
        }
        return true;
      });
      const page = await context.newPage();
      harness.watchErrors(page, errors);
      await page.exposeFunction("qaRelay", async (message) => {
        for (const other of pages) if (other !== page) await other.evaluate(({ event, payload }) => window.qaDeliver?.(event, payload), message).catch(() => {});
        return message.channel === channel;
      });
      await page.goto(url);
      await page.evaluate(({ initialPlayer, catalog }) => { window.qaInitialPlayer = initialPlayer; window.qaCatalog = catalog; window.qaToasts = []; window.qaControls = []; }, { initialPlayer, catalog });
      pages.push(page);
      await harness.load(page, code);
      await page.evaluate((entry) => window.qaRequire(entry), code.entries[0]);
      return page;
    };
    const idle = { youtubeQueue: [], youtubeVideo: null, isPlaying: false, localHold: false, position: 0, fullScreen: false };
    const desktop = await openDevice("desktop", { viewport: { width: 1440, height: 900 } },
      { ...idle, youtubeQueue: queue, youtubeVideo: queue[1], isPlaying: true, position: 42 });
    const phone = await openDevice("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }, idle);
    const desktopName = "Browser on Linux", phoneName = "Browser on iPhone or iPad";
    // The phone announced itself when it connected; the desktop announces again when it becomes visible.
    await desktop.getByRole("button", { name: "Your devices: 1 other device", exact: true }).waitFor();
    await desktop.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const phoneRemote = phone.getByRole("button", { name: "Your devices: 1 other device", exact: true });
    await phoneRemote.waitFor();
    results.push("both devices list each other");
    // App CSS is not loaded here, so this proves the button renders and is reachable, not its size or dock placement.
    for (const [page, viewport] of [[desktop, 1440], [phone, 390]]) {
      const box = await page.getByRole("button", { name: /^Your devices/ }).boundingBox();
      assert(box && box.width > 0 && box.x >= 0 && box.x + box.width <= viewport, `Remote button is visible inside ${viewport}px`);
    }
    const band = phone.getByRole("region", { name: "Playing on another device", exact: true });
    await band.getByText(`Playing on ${desktopName} · Remote song 2`, { exact: true }).waitFor();
    results.push("phone shows the Playing on band");

    // Move: desktop hands its queue to the phone; the desktop pauses once the phone really plays.
    await desktop.getByRole("button", { name: "Your devices: 1 other device", exact: true }).click();
    const desktopDialog = desktop.getByRole("dialog");
    await desktopDialog.getByRole("heading", { name: "Your devices", exact: true }).waitFor();
    await desktopDialog.getByText(phoneName, { exact: true }).waitFor();
    await desktopDialog.getByText("Nothing playing", { exact: true }).waitFor();
    await desktopDialog.getByRole("button", { name: `Move to ${phoneName}`, exact: true }).click();
    await desktopDialog.waitFor({ state: "detached" });
    const transfer = commands.find((command) => command.action === "transfer" && command.from === "desktop");
    assert.deepEqual(transfer.state.queue, Object.keys(catalog), "The transfer carries the queue's video IDs");
    assert.equal(transfer.state.index, 1);
    assert(transfer.state.position >= 42 && transfer.state.playing === true, "The transfer starts where the desktop is, playing");
    await phone.waitForFunction(() => window.qaStore.getState().player.youtubeVideo?.id === "qaRemote002" && window.qaStore.getState().player.isPlaying);
    const phoneState = await phone.evaluate(() => window.qaStore.getState().player);
    assert.deepEqual(phoneState.youtubeQueue.map((track) => track.id), Object.keys(catalog), "The phone loads the whole queue");
    assert(phoneState.position >= 42, "The phone starts at the handed-over position");
    await desktop.waitForFunction(() => window.qaControls.includes("pause") && !window.qaStore.getState().player.isPlaying, null, { timeout: 15000 });
    await desktop.waitForFunction((name) => window.qaToasts.includes(`Playing on ${name}`), phoneName);
    results.push("Move to phone: queue, position and play state arrive; desktop pauses after the phone starts");

    // Control: after Move to, the desktop steers the phone like Spotify Connect; the sound stays on the phone.
    const dock = desktop.getByTestId("remote-controller");
    await dock.waitFor();
    await desktop.getByRole("region", { name: `Controlling ${phoneName}`, exact: true }).getByText(`Playing on ${phoneName}`, { exact: true }).waitFor();
    await dock.getByText("Remote song 2", { exact: true }).waitFor();
    await dock.getByRole("button", { name: `Pause on ${phoneName}`, exact: true }).click();
    await phone.waitForFunction(() => window.qaControls.at(-1) === "pause" && !window.qaStore.getState().player.isPlaying);
    await dock.getByRole("button", { name: `Play on ${phoneName}`, exact: true }).waitFor({ timeout: 15000 });
    const setRange = (label, value) => dock.getByRole("slider", { name: label, exact: true }).evaluate((input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(value));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    }, value);
    await setRange(`Seek on ${phoneName}`, 120);
    await phone.waitForFunction(() => window.qaControls.includes("seek:120"));
    await setRange(`Volume on ${phoneName}`, 35);
    await phone.waitForFunction(() => window.qaStore.getState().settings.masterVolume === 0.35);
    assert(!(await desktop.evaluate(() => window.qaStore.getState().player.isPlaying)), "The desktop stays silent while it steers the phone");
    results.push("desktop steers the phone: pause, seek and volume reach it, sound stays on the phone");

    // Play here from the controller pulls the music back; the phone pauses and the desktop stops steering.
    await desktop.getByRole("region", { name: `Controlling ${phoneName}`, exact: true }).getByRole("button", { name: "Play here", exact: true }).click();
    await desktop.waitForFunction(() => window.qaStore.getState().player.youtubeVideo?.id === "qaRemote002" && !document.querySelector("[data-testid=remote-controller]"), null, { timeout: 15000 });
    await phone.waitForFunction(() => !window.qaStore.getState().player.isPlaying, null, { timeout: 15000 });
    assert(commands.some((command) => command.action === "pull" && command.from === "desktop"), "Play here sends a pull");
    for (let waited = 0; !commands.some((command) => command.action === "transfer" && command.from === "phone") && waited < 15000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    assert(commands.some((command) => command.action === "transfer" && command.from === "phone"), "The phone answers a pull with a transfer");
    await desktop.evaluate(() => window.dispatchEvent(new CustomEvent("heykasa:desktop-play-pause", { detail: { playing: true } })));
    await desktop.waitForFunction(() => window.qaStore.getState().player.isPlaying);
    results.push("Play here pulls the music back; the phone pauses and the controller closes");

    // Control: the phone pauses and skips the desktop from its device list.
    await phoneRemote.click();
    const phoneDialog = phone.getByRole("dialog");
    await phoneDialog.getByText(desktopName, { exact: true }).waitFor();
    await phoneDialog.getByRole("button", { name: `Pause on ${desktopName}`, exact: true }).click();
    await desktop.waitForFunction(() => window.qaControls.at(-1) === "pause" && !window.qaStore.getState().player.isPlaying);
    await phoneDialog.getByRole("button", { name: `Next song on ${desktopName}`, exact: true }).click();
    await desktop.waitForFunction(() => window.qaControls.at(-1) === "next");
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "The device list fits a 390px phone");
    await phone.screenshot({ path: path.join(output, "phone-devices.png") });
    results.push("phone pauses and skips the desktop");
    assert.deepEqual(refused, [], "Every message the UI sends passes the server's remote.mjs validation");
    assert.deepEqual(errors, [], "No uncaught errors or console errors");
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: true, scope: "Real Remote UI and client in two Chromium contexts; relayed channel, signed by this script", results, commands: commands.map(({ from, action }) => `${from}:${action}`) }, null, 2));
    console.log(results.map((line) => `PASS ${line}`).join("\n"));
  } catch (error) {
    for (const [index, page] of pages.entries()) await page.screenshot({ path: path.join(output, `failure-${index}.png`) }).catch(() => {});
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: false, error: String(error.stack || error), errors, refused, results }, null, 2));
    console.error(error, errors);
    process.exitCode = 1;
  } finally { await browser.close(); }
})();
