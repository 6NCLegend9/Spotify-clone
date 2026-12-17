// "Your files": the real LocalFilesView, LocalPlayer, EqualizerPanel, player store, IndexedDB storage and
// Web Audio equalizer in Chromium, with generated WAV files. Redux is a small store holding the real
// settings slice; the YouTube player is one `isPlaying` flag. Tag reading (taglib-wasm) is stubbed to fail,
// so titles come from the file name. No network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const harness = require("../component-harness.cjs");
const output = path.join(harness.root, "artifacts/local-files");
fs.mkdirSync(output, { recursive: true });
const url = "http://127.0.0.1:3000/__local-files-qa";

// 16-bit mono PCM WAV: `seconds` of a sine tone.
function wav(seconds, frequency, sampleRate = 8000) {
  const samples = Math.round(seconds * sampleRate), data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 12000), index * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
{ // Self-check of the generator: a valid RIFF/WAVE whose sizes add up.
  const file = wav(1, 440);
  assert.equal(file.toString("ascii", 0, 4), "RIFF"); assert.equal(file.readUInt32LE(4), file.length - 8);
  assert.equal(file.readUInt32LE(40), 16000); assert.equal(file.length, 44 + 16000);
}
const files = [
  { name: "QA Artist - Generated tone.wav", mimeType: "audio/wav", buffer: wav(3, 440) },
  { name: "02 - Second tone.wav", mimeType: "audio/wav", buffer: wav(3, 660) },
];

const stubs = {
  "react-redux": harness.stubs.reactRedux,
  "lucide-react": harness.stubs.lucide,
  "next/link": harness.stubs.nextLink,
  "next/navigation": "exports.usePathname = () => window.qaPath;",
  "taglib-wasm/simple": "exports.readTags = async () => { await window.qaTagGate; throw new Error('tags not read in this test'); }; exports.readProperties = async () => null; exports.readPictures = async () => [];",
  "@/hooks/useAccountScope": "exports.__esModule = true; exports.default = () => ({ status: 'authenticated', key: 'account:qa', owner: 'account:qa' });",
  "@/services/http": "exports.requestJson = async (url, options) => { window.qaSaves.push({ url, method: options?.method, body: options?.body }); return { success: true }; };",
  "@/redux/features/playerSlice": "exports.playPause = (payload) => ({ type: 'qa/playPause', payload });",
  ...(harness.toolkitInstalled ? {} : { "@reduxjs/toolkit": harness.stubs.toolkitLite }),
  "@/qa/store": harness.stubs.store,
  "@/qa/app": `
const React = require("react");
const { flushSync } = require("react-dom");
const { createRoot } = require("react-dom/client");
const { default: settings, setSettingsOwner } = require("@/redux/features/settingsSlice");
const { createStore, combine } = require("@/qa/store");
const { default: LocalFilesView } = require("@/components/LocalFiles/LocalFilesView");
const { default: LocalPlayer } = require("@/components/LocalFiles/LocalPlayer");
const player = (state = { isPlaying: false, fullScreen: false }, action) => action.type === "qa/playPause" || action.type === "qa/youtube" ? { ...state, isPlaying: action.payload } : state;
window.qaStore = createStore(combine({ settings, player }));
window.qaStore.dispatch(setSettingsOwner("account:qa")); // EqualizerPanel saves only for the settings' own account
// AccountPrivacyBoundary sets this in the app; Your files opens one database per account and waits for it.
const { setActiveAccountOwner } = require("@/utils/accountStorage.mjs");
window.qaSetOwner = (owner) => flushSync(() => setActiveAccountOwner(owner));
setActiveAccountOwner("account:qa");
const root = createRoot(document.getElementById("root"));
window.qaRender = () => flushSync(() => root.render(React.createElement(React.Fragment, null, React.createElement(LocalPlayer), window.qaPath === "/library/files" ? React.createElement(LocalFilesView) : null)));
window.qaRender();`,
};

(async () => {
  const code = harness.bundle(["@/qa/app"], stubs);
  const browser = await chromium.launch({ ...harness.browserOptions(), args: ["--autoplay-policy=no-user-gesture-required"] });
  const errors = [], results = [];
  let page;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => {
      window.qaPath = "/library/files"; window.qaSaves = [];
      // Records the equalizer's filter targets and the media element it is wired to.
      window.qaFilters = []; window.qaSources = 0;
      const createBiquadFilter = BaseAudioContext.prototype.createBiquadFilter;
      BaseAudioContext.prototype.createBiquadFilter = function () { const node = createBiquadFilter.call(this); window.qaFilters.push(node); return node; };
      const createSource = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function (element) { window.qaSources += 1; window.qaAudio = element; return createSource.call(this, element); };
      const setTarget = AudioParam.prototype.setTargetAtTime;
      window.qaTargets = new Map();
      AudioParam.prototype.setTargetAtTime = function (value, ...rest) { window.qaTargets.set(this, value); return setTarget.call(this, value, ...rest); };
    });
    await harness.open(context, url);
    page = await context.newPage();
    harness.watchErrors(page, errors);
    const mount = async () => { await harness.load(page, code); await page.evaluate((entry) => window.qaRequire(entry), code.entries[0]); };
    await page.goto(url); await mount();
    await page.getByRole("heading", { name: "Add music from this device", exact: true }).waitFor();

    // Add: two generated WAVs through the real file input; titles come from the file names.
    await page.locator("input[type=file]").setInputFiles(files);
    await page.getByText("Added 2 files", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).waitFor();
    await page.getByRole("button", { name: "Play Second tone", exact: true }).waitFor();
    await page.getByText("QA Artist", { exact: true }).waitFor();
    assert.deepEqual(await page.locator("li span.tabular-nums").allTextContents(), ["0:03", "0:03"], "Durations come from the audio itself");
    await page.locator("input[type=file]").setInputFiles(files.slice(0, 1));
    await page.getByText("Nothing new to add", { exact: true }).waitFor();
    results.push("add WAVs, file-name titles, durations, duplicate skipped");

    // Switching account on this page shows that account's (empty) list, and switching back shows these files again.
    await page.evaluate(() => window.qaSetOwner("account:other"));
    await page.getByRole("heading", { name: "Add music from this device", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Play Generated tone", exact: true }).count(), 0, "Another account doesn't see these files");
    await page.evaluate(() => window.qaSetOwner("account:qa"));
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).waitFor();
    results.push("the list reloads on an account switch without leaving the page");

    // Switching account while a file is being added: it lands in neither account, and the rest stop.
    await page.evaluate(() => { window.qaTagGate = new Promise((resolve) => { window.qaOpenTagGate = resolve; }); });
    await page.locator("input[type=file]").setInputFiles([{ ...files[0], name: "Third tone.wav" }, { ...files[1], name: "Fourth tone.wav" }]);
    await page.getByText("Adding file 1 of 2…", { exact: true }).waitFor();
    await page.evaluate(() => window.qaSetOwner("account:other"));
    await page.getByRole("heading", { name: "Add music from this device", exact: true }).waitFor();
    await page.evaluate(() => { window.qaOpenTagGate(); window.qaTagGate = null; });
    await page.getByText("Stopped adding files", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Play Third tone", exact: true }).count(), 0, "Not shown in the account it was switched to");
    await page.evaluate(() => window.qaSetOwner("account:qa"));
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Play (Third|Fourth) tone$/ }).count(), 0, "Nothing saved after the switch");
    await page.evaluate(() => window.qaSetOwner("account:other"));
    await page.getByRole("heading", { name: "Add music from this device", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Play (Third|Fourth) tone$/ }).count(), 0, "Nor in the other account's database");
    await page.evaluate(() => window.qaSetOwner("account:qa"));
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).waitFor();
    results.push("switching account mid-add stops adding; nothing lands in the other account");

    // Play: YouTube was playing and is paused first; the file plays through one <audio> wired into the equalizer.
    await page.evaluate(() => window.qaStore.dispatch({ type: "qa/youtube", payload: true }));
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).click();
    await page.getByRole("button", { name: "Pause Generated tone", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.qaStore.getState().player.isPlaying), false, "Starting a file pauses YouTube");
    await page.waitForFunction(() => window.qaAudio && !window.qaAudio.paused && window.qaAudio.currentTime > 0.3);
    assert.equal(await page.evaluate(() => window.qaSources), 1, "The file's <audio> goes through the Web Audio graph");
    assert.equal(await page.evaluate(() => window.qaFilters.length), 6, "Six equalizer bands");
    assert.deepEqual(await page.evaluate(() => ({ title: navigator.mediaSession.metadata?.title, artist: navigator.mediaSession.metadata?.artist, state: navigator.mediaSession.playbackState })),
      { title: "Generated tone", artist: "QA Artist", state: "playing" }, "Media Session shows the file");
    const nowPlaying = page.getByRole("region", { name: "Now playing", exact: true });
    await nowPlaying.getByText("Generated tone", { exact: true }).waitFor();
    results.push("play pauses YouTube, audio advances through the EQ graph, media session metadata");

    // Equalizer: a preset and a slider change the filter gains the graph is gliding to.
    const gains = () => page.evaluate(() => window.qaFilters.map((filter) => window.qaTargets.get(filter.gain) ?? 0));
    assert.deepEqual(await gains(), [0, 0, 0, 0, 0, 0], "Flat by default");
    await page.getByLabel("Preset").selectOption("Bass Boost");
    const bass = await gains();
    assert(bass[0] > 0 && bass[0] === Math.max(...bass), `Bass Boost lifts the lowest band most: ${bass}`);
    const band = page.getByRole("slider", { name: "15 kHz band", exact: true });
    const before = (await gains())[5];
    await band.focus(); await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp");
    await page.waitForFunction((value) => window.qaTargets.get(window.qaFilters[5].gain) === value, before + 2);
    assert.equal(await page.evaluate(() => window.qaStore.getState().settings.eqPreset), "Custom", "Moving a band switches to Custom");
    await page.waitForFunction(() => window.qaSaves.length > 0, null, { timeout: 5000 });
    const saved = await page.evaluate(() => window.qaSaves.at(-1));
    assert.equal(saved.url, "/api/settings"); assert.equal(saved.body.settings.eqPreset, "Custom");
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await page.waitForFunction(() => window.qaFilters.every((filter) => window.qaTargets.get(filter.gain) === 0));
    results.push("preset, slider and Reset change the filter gains; the change saves to settings");

    // Next, then a YouTube song starting pauses the file.
    await nowPlaying.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Pause Second tone", exact: true }).waitFor();
    await page.evaluate(() => window.qaStore.dispatch({ type: "qa/youtube", payload: true }));
    await page.getByRole("button", { name: "Play Second tone", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.qaAudio.paused), true, "YouTube starting pauses the file");
    results.push("Next moves to the second file; YouTube starting pauses it");

    // Away from the files page the dock band keeps the file in reach.
    await page.evaluate(() => { window.qaPath = "/"; window.qaRender(); });
    const bandRegion = page.getByRole("region", { name: "Playing from your files", exact: true });
    await bandRegion.getByText("Second tone", { exact: true }).waitFor();
    await bandRegion.getByRole("button", { name: "Play", exact: true }).click();
    await page.waitForFunction(() => !window.qaAudio.paused);
    await bandRegion.getByRole("button", { name: "Pause", exact: true }).click();
    await page.evaluate(() => { window.qaPath = "/library/files"; window.qaRender(); });
    results.push("the dock band plays and pauses the file on other pages");

    // Remove one, reload: the other survives in IndexedDB; Remove all empties it.
    await page.getByRole("button", { name: "Remove Generated tone", exact: true }).click();
    await page.getByRole("button", { name: "Play Generated tone", exact: true }).waitFor({ state: "detached" });
    await page.reload(); await mount();
    await page.getByRole("button", { name: "Play Second tone", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Play Generated tone", exact: true }).count(), 0, "The removed file stays removed after reload");
    await page.getByRole("button", { name: "Remove all", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Remove all files?", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Remove all", exact: true }).click();
    await page.getByText("Removed all files from HeyKasa", { exact: true }).waitFor();
    await page.reload(); await mount();
    await page.getByRole("heading", { name: "Add music from this device", exact: true }).waitFor();
    results.push("remove one, survive reload, Remove all");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "No horizontal overflow at 390px (unstyled)");
    assert.deepEqual(errors, [], "No uncaught errors or console errors");
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: true, scope: "Real Your files components, IndexedDB and Web Audio graph in Chromium; tag reading stubbed; no app CSS", results }, null, 2));
    console.log(results.map((line) => `PASS ${line}`).join("\n"));
  } catch (error) {
    await page?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: false, error: String(error.stack || error), errors, results }, null, 2));
    console.error(error, errors);
    process.exitCode = 1;
  } finally { await browser.close(); }
})();
