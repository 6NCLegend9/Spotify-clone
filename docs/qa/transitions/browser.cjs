// Transition editor and playlist Mix: the real TransitionButton/TransitionEditor, PlaylistMix, transitionsApi,
// playlistApi, transitions and settings slices in Chromium. The HTTP layer is answered here (and can be made
// to fail); the player is a small reducer that applies setPlaybackContextMix like the real one. No network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const harness = require("../component-harness.cjs");
const output = path.join(harness.root, "artifacts/transitions");
fs.mkdirSync(output, { recursive: true });
const url = "http://127.0.0.1:3000/__transitions-qa";
const playlistId = "507f1f77bcf86cd799439012";

const stubs = {
  "react-redux": harness.stubs.reactRedux,
  "lucide-react": harness.stubs.lucide,
  "react-hot-toast": "const toast = (message) => window.qaToasts.push(String(message)); toast.error = (message) => window.qaToasts.push('error: ' + message); exports.__esModule = true; exports.default = toast; exports.toast = toast;",
  "@/services/http": `exports.requestJson = async (url, options = {}) => {
  window.qaRequests.push({ url, method: options.method || "GET", body: options.body });
  if (window.qaHold) await window.qaHold;
  if (window.qaFail) throw Object.assign(new Error("QA refusal"), { status: 503, code: "SERVICE_UNAVAILABLE" });
  return url === "/api/userPlaylists" ? { success: true, data: { playlist: { _id: options.body?.playlistId, mix: options.body?.value } } } : { success: true, data: [] };
};`,
  // Same rule as playerSlice.setPlaybackContextMix: only the playing playlist's context takes the mix.
  "@/redux/features/playerSlice": `
const { parsePlaylistMix } = require("@/utils/transitions.mjs");
exports.setPlaybackContextMix = (payload) => ({ type: "player/setPlaybackContextMix", payload });
exports.default = (state = { playbackContext: { type: "playlist", id: "${playlistId}", name: "Evening mix" } }, action) => {
  if (action.type !== "player/setPlaybackContextMix") return state;
  const mix = parsePlaylistMix(action.payload?.mix);
  if (!mix || state.playbackContext?.id !== action.payload?.id) return state;
  return { ...state, playbackContext: { ...state.playbackContext, mix } };
};`,
  ...(harness.toolkitInstalled ? {} : { "@reduxjs/toolkit": harness.stubs.toolkitLite }),
  "@/qa/store": harness.stubs.store,
  "@/qa/app": `
const React = require("react");
const { createRoot } = require("react-dom/client");
const { createStore, combine } = require("@/qa/store");
const { default: settings, updateSetting } = require("@/redux/features/settingsSlice");
const { default: transitions, loadTransitions } = require("@/redux/features/transitionsSlice");
const { default: player } = require("@/redux/features/playerSlice");
const { TransitionButton } = require("@/components/MusicPlayer/TransitionEditor");
const { default: PlaylistMix } = require("@/components/Library/PlaylistMix");
window.qaStore = createStore(combine({ settings, transitions, player }));
window.qaStore.dispatch(loadTransitions([]));
window.qaSetting = (key, value) => window.qaStore.dispatch(updateSetting({ key, value }));
// Like PlaylistDetail: the saved playlist (onSaved) is where the chip reads its mix from.
function SavedMix() {
  const [mix, setMix] = React.useState(undefined);
  return React.createElement(PlaylistMix, { playlistId: "${playlistId}", mix, onSaved: (playlist) => setMix(playlist?.mix) });
}
const track = (id, title, bpm, key) => ({ id, title, channel: "QA Artist", duration: 200, thumbnail: "/icon-192x192.png", ...(bpm ? { bpm, key } : {}) });
const pairs = [[track("qaTrans0001", "Song A", 120, "8A"), track("qaTrans0002", "Song B", 121, "8A")], [track("qaTrans0003", "Song C"), track("qaTrans0004", "Song D")]];
createRoot(document.getElementById("root")).render(React.createElement("div", { style: { padding: 16 } },
  React.createElement(SavedMix),
  ...pairs.map(([from, to]) => React.createElement(TransitionButton, { key: from.id, from, to }))));`,
};

(async () => {
  const code = harness.bundle(["@/qa/app"], stubs);
  const browser = await chromium.launch(harness.browserOptions());
  const errors = [], results = [];
  let page;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    await harness.open(context, url);
    page = await context.newPage();
    harness.watchErrors(page, errors);
    await page.goto(url);
    await page.evaluate(() => { window.qaRequests = []; window.qaToasts = []; window.qaFail = false; });
    await harness.load(page, code);
    await page.evaluate((entry) => window.qaRequire(entry), code.entries[0]);
    // The radios are visually hidden inside their labels, so click the label as a person does.
    const pick = (scope, name) => scope.locator("label").filter({ has: page.getByRole("radio", { name }) }).click();
    const requests = (method) => page.evaluate((method) => window.qaRequests.filter((request) => request.method === method), method);

    // Transition editor: open, pick a style and length, save, reopen, failure rollback, reset.
    const pair = page.getByRole("button", { name: /edit the transition from Song A to Song B$/ });
    await pair.click();
    let dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Edit transition", exact: true }).waitFor();
    await dialog.getByText("Keys match", { exact: true }).waitFor();
    await dialog.getByText("Tempos match", { exact: true }).waitFor();
    await dialog.getByText(/^At 120 BPM\./).waitFor();
    await pick(dialog, /^Blend/);
    await pick(dialog, /^4 bars/);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await pair.filter({ hasText: "Blend, 4 bars" }).waitFor();
    assert.deepEqual((await requests("PUT")).map((request) => request.body), [{ from: "qaTrans0001", to: "qaTrans0002", style: "blend", bars: 4 }], "Save sends one PUT");
    await pair.click();
    dialog = page.getByRole("dialog");
    assert.equal(await dialog.getByRole("radio", { name: /^Blend/ }).isChecked(), true, "Reopening shows the saved style");
    assert.equal(await dialog.getByRole("radio", { name: /^4 bars/ }).isChecked(), true, "Reopening shows the saved length");
    assert.equal(await dialog.getByRole("button", { name: "Save", exact: true }).isDisabled(), true, "Nothing to save when unchanged");
    await page.evaluate(() => { window.qaFail = true; });
    await pick(dialog, /^Fade/);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(() => window.qaToasts.some((toast) => toast.startsWith("error: ")));
    await pair.filter({ hasText: "Blend, 4 bars" }).waitFor();
    await page.evaluate(() => { window.qaFail = false; });
    await pair.click();
    await page.getByRole("dialog").getByRole("button", { name: "Reset to default", exact: true }).click();
    await pair.filter({ hasText: /^Transition/ }).waitFor();
    assert.deepEqual((await requests("DELETE")).map((request) => request.body), [{ from: "qaTrans0001", to: "qaTrans0002" }], "Reset sends one DELETE");
    results.push("transition editor: open, style and bars, save, persisted on reopen, refused save rolls back, reset");

    // Without a tempo the overlap length is the crossfade setting.
    await page.evaluate(() => window.qaSetting("crossfadeSeconds", 6));
    const unknown = page.getByRole("button", { name: /edit the transition from Song C to Song D$/ });
    await unknown.click();
    const unknownDialog = page.getByRole("dialog").filter({ hasText: "Song C" });
    await unknownDialog.getByText("Tempo unknown, so this lasts 6.0s.", { exact: true }).waitFor();
    await unknownDialog.getByRole("button", { name: "Close", exact: true }).click();
    results.push("crossfade setting sets the length when the tempo is unknown");

    // Playlist Mix chip: set, PATCH, mirrored into the playing context, refused change rolls back.
    const chip = page.getByRole("button", { name: /^Mix: / });
    assert.equal(await chip.innerText(), "Mix: Default");
    await chip.click();
    // Closed sheets can stay mounted while they animate out, so pick the Mix sheet by its text.
    dialog = page.getByRole("dialog").filter({ hasText: "How songs in this playlist change over" });
    await dialog.getByText("Uses your Settings transition", { exact: true }).waitFor();
    // Radios stay enabled while a save runs and changes are ignored, so wait for the save before the next pick.
    const saved = () => page.waitForFunction(() => !document.querySelector('[role="dialog"] fieldset[aria-busy="true"]'));
    await pick(dialog, /^Fade/);
    await chip.filter({ hasText: /^Mix: Fade · \d bars?$/ }).waitFor();
    await saved();
    await pick(dialog, /^1 bar/);
    await chip.filter({ hasText: "Mix: Fade · 1 bar" }).waitFor();
    await saved();
    await page.waitForFunction(() => window.qaRequests.filter((request) => request.method === "PATCH").length === 2);
    const patches = await requests("PATCH");
    assert.deepEqual(patches.at(-1), { url: "/api/userPlaylists", method: "PATCH", body: { playlistId, action: "mix", value: { style: "fade", bars: 1 } } }, "The mix saves with one PATCH per change");
    assert.deepEqual(await page.evaluate(() => window.qaStore.getState().player.playbackContext.mix), { style: "fade", bars: 1 }, "The playing playlist's context carries the mix");
    await page.evaluate(() => { window.qaFail = true; });
    await pick(dialog, /^Rise/);
    await page.waitForFunction(() => window.qaToasts.filter((toast) => toast.startsWith("error: ")).length >= 2);
    await chip.filter({ hasText: "Mix: Fade · 1 bar" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qaStore.getState().player.playbackContext.mix), { style: "fade", bars: 1 }, "A refused change puts the playing context back");
    results.push("playlist Mix chip: set, PATCH, playbackContext.mix, refused change rolls back");

    // A change made while a save runs is kept and saved next: the checked radio follows the keyboard.
    await page.evaluate(() => { window.qaFail = false; window.qaHold = new Promise((resolve) => { window.qaRelease = resolve; }); });
    const patchCount = (await requests("PATCH")).length;
    await pick(dialog, /^Rise/);
    await page.waitForFunction(() => document.querySelector('[role="dialog"] fieldset[aria-busy="true"]'));
    await dialog.getByRole("radio", { name: /^Rise/ }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await dialog.getByRole("radio", { name: /^Blend/ }).evaluate((node) => node.checked && node === document.activeElement), true, "The focused radio is the checked one while saving");
    await page.evaluate(() => { window.qaHold = null; window.qaRelease(); });
    await saved();
    await chip.filter({ hasText: "Mix: Blend · 1 bar" }).waitFor();
    assert.deepEqual((await requests("PATCH")).slice(patchCount).map((request) => request.body.value), [{ style: "rise", bars: 1 }, { style: "blend", bars: 1 }], "The queued change saves after the running one");
    assert.deepEqual(await page.evaluate(() => window.qaStore.getState().player.playbackContext.mix), { style: "blend", bars: 1 });
    results.push("playlist Mix: a change made while saving is queued and saved next");
    assert.deepEqual(errors, [], "No uncaught errors or console errors");
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: true, scope: "Real transition editor, playlist Mix, their services and slices; HTTP answered by this script; no app CSS", results }, null, 2));
    console.log(results.map((line) => `PASS ${line}`).join("\n"));
  } catch (error) {
    await page?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ passed: false, error: String(error.stack || error), errors, results }, null, 2));
    console.error(error, errors);
    process.exitCode = 1;
  } finally { await browser.close(); }
})();
