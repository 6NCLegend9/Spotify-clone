import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createAndroidAudioElement, hasAndroidAudioBridge } from "../../../src/components/MusicPlayer/media/androidAudioElement.mjs";
const sent = [];
const bridge = { postMessage: value => sent.push(JSON.parse(value)) };
globalThis.window = { HayKasaAndroidMedia: bridge };
globalThis.location = { origin: "https://untrusted.example" };
assert.equal(hasAndroidAudioBridge(), false);
assert.equal(createAndroidAudioElement(), null);
globalThis.location.origin = "https://heykasa.vercel.app";
globalThis.document = { createElement: () => Object.assign(new EventTarget(), { style: {}, setAttribute() {}, remove() {}, removeAttribute() {} }) };
const media = createAndroidAudioElement("Test song");
assert(media.isAndroidNativeMedia);
const events = [];
for (const name of ["loadedmetadata", "playing", "pause", "timeupdate", "ended", "error"]) media.addEventListener(name, () => events.push(name));
media.src = "https://heykasa.vercel.app/v1/assets/0123456789abcdef0123456789abcdef?signature=synthetic";
media.load();
// A silent old APK is negotiated once per attachment; legacy remains unqualified.
await new Promise(resolve => setTimeout(resolve, 1010));
const load = sent.at(-1);
assert.equal(load.action, "load"); assert.equal(load.title, "Test song");
assert.equal(media.currentSrc, media.src);
bridge.onmessage({ data: JSON.stringify({ id: "wrong", event: "ready", duration: 200 }) });
assert.deepEqual(events, []);
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "ready", duration: 200, position: 0 }) });
assert.equal(media.duration, 200); assert.deepEqual(events, ["loadedmetadata"]);
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "ready", duration: 200, position: 0 }) });
assert.equal(events.length, 1, "A seek becoming ready must not reset the deck");
media.currentTime = 42; assert.equal(sent.at(-1).action, "seek");
assert.equal(media.currentTime, 0, "Posting a seek must not manufacture native position");
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "seeked", duration: 200, position: 42 }) });
assert.equal(media.currentTime, 42);
media.currentTime = 17;
assert.equal(media.currentTime, 42);
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "progress", duration: 200, position: 17 }) });
assert.equal(media.currentTime, 17, "Older APK progress events still confirm a seek without a new event type");
media.volume = .4; media.muted = false;
assert.equal(sent.at(-1).value, .4);
const play = media.play(); assert.equal(sent.at(-1).action, "play");
assert.equal(media.play(), play, "Duplicate Play shares the in-flight native request");
let playResolved = false;
void play.then(() => { playResolved = true; });
await Promise.resolve();
assert.equal(playResolved, false, "Posting Play is not evidence that native playback started");
assert.equal(media.paused, true);
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "waiting", position: 42 }) });
await Promise.resolve(); assert.equal(playResolved, false, "Buffering must not resolve Play");
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "playing", duration: 200, position: 43 }) });
await play;
assert.equal(media.paused, false); assert.equal(media.currentTime, 43);
media.pause(); assert.equal(sent.at(-1).action, "pause");
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "pause", duration: 200, position: 43 }) });
assert.equal(media.paused, true);
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "ended", duration: 200, position: 200 }) });
assert.equal(media.ended, true);
media.removeAttribute("src"); assert.equal(sent.at(-1).action, "release", "Removing src releases the native MediaItem before the next source resolves");
assert.equal(media.currentTime, 0); assert.equal(media.duration, 0); assert.equal(media.paused, true); assert.equal(media.ended, false);
const before = sent.length; media.load(); await media.play(); assert.equal(sent.length, before, "An empty reusable adapter cannot restart released native media");
const beforeStale = events.length;
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "playing", duration: 200, position: 2 }) });
assert.equal(events.length, beforeStale); assert.equal(media.paused, true); assert.equal(media.currentTime, 0);
media.remove(); assert.equal(sent.at(-1).action, "release");
bridge.onmessage({ data: JSON.stringify({ id: load.id, event: "playing", position: 2 }) });
assert.equal(media.currentTime, 0, "Disposed bridge listeners cannot change reset state");

for (const action of ["pause", "error", "clear", "dispose", "timeout"]) {
  const candidate = createAndroidAudioElement("Pending native playback");
  candidate.src = "https://heykasa.vercel.app/v1/assets/0123456789abcdef0123456789abcdef";
  candidate.load();
  const ownLoad = sent.at(-1);
  let timeout;
  const originalTimer = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  if (action === "timeout") {
    globalThis.setTimeout = (callback, ms) => { assert.equal(ms, 30_000); timeout = callback; return 1; };
    globalThis.clearTimeout = () => {};
  }
  try {
    const pending = candidate.play();
    const rejected = assert.rejects(pending, error => {
      if (["pause", "clear", "dispose"].includes(action)) return error.name === "AbortError";
      return error.message === (action === "timeout" ? "native_playback_timeout" : "native_media_failed");
    });
    if (action === "pause") candidate.pause();
    if (action === "error") bridge.onmessage({ data: JSON.stringify({ id: ownLoad.id, event: "error" }) });
    if (action === "clear") candidate.removeAttribute("src");
    if (action === "dispose") candidate.remove();
    if (action === "timeout") timeout();
    await rejected;
  } finally {
    candidate.remove();
    globalThis.setTimeout = originalTimer;
    globalThis.clearTimeout = originalClear;
  }
}

console.log("Android audio bridge checks passed: origin, observed Play/seek, pending Play cancellation/error/deadline, duplicate requests, legacy native events, metadata, output volume, stale events and cleanup.");

// Exercise the production deck lifecycle with an isolated resolver. No provider calls.
let source = await readFile(new URL("../../../src/components/MusicPlayer/media/nativeMediaDeck.mjs", import.meta.url), "utf8");
source = source.replace('"./mediaPlayerStates.mjs"', JSON.stringify(new URL("../../../src/components/MusicPlayer/media/mediaPlayerStates.mjs", import.meta.url).href));
source = source.replace('"./androidAudioElement.mjs"', JSON.stringify(new URL("../../../src/components/MusicPlayer/media/androidAudioElement.mjs", import.meta.url).href));
const mockResolver = `export const cancelMediaReceipt=()=>{}; export const resolveMediaAsset=async({videoId})=>{if(videoId==="synthetic04")await new Promise(resolve=>{globalThis.finishAndroidQaResolution=resolve});return {receipt:"synthetic",asset:{url:"https://heykasa.vercel.app/v1/assets/0123456789abcdef0123456789abcdef?signature=synthetic",expiresAt:Date.now()+3600000,duration:200}}};`;
source = source.replace('"./resolveMediaAsset.mjs"', JSON.stringify("data:text/javascript;base64," + Buffer.from(mockResolver).toString("base64")));
source = source.replace('"./nativeAudioGraph.mjs"', JSON.stringify("data:text/javascript,export const createNativeAudioGraph=()=>null"));
source = source.replace('"../../../utils/nativePlaybackAuthorization.mjs"', JSON.stringify(new URL("../../../src/utils/nativePlaybackAuthorization.mjs", import.meta.url).href));
const { createNativeMediaDeck } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const states = [];
const deck = createNativeMediaDeck({ host: { replaceChildren() {} }, videoId: "synthetic01", title: "First song", mode: "audio", autoplay: false, events: { onStateChange: e => states.push(e.data) } });
await new Promise(resolve => setImmediate(resolve));
const deckLoad = sent.findLast(message => message.action === "load");
assert.equal(deckLoad.title, "First song");
bridge.onmessage({ data: JSON.stringify({ id: deckLoad.id, event: "ready", duration: 200, position: 0 }) });
assert.equal(deck.androidNative, true);
assert.equal(deck.getPlayerState(), 5);
bridge.onmessage({ data: JSON.stringify({ id: deckLoad.id, event: "playing", duration: 200, position: 1 }) });
assert.equal(deck.getPlayerState(), 1, "Native lock-screen Play overrides a paused web intent");
bridge.onmessage({ data: JSON.stringify({ id: deckLoad.id, event: "pause", duration: 200, position: 2 }) });
assert.equal(deck.getPlayerState(), 2);
assert.equal(deck.getCurrentTime(), 2);
deck.loadVideoById({ videoId: "synthetic02", title: "Next song", startSeconds: 3 });
await new Promise(resolve => setImmediate(resolve));
const nextLoad = sent.findLast(message => message.action === "load");
assert.equal(nextLoad.title, "Next song", "Reused native players must update the notification title");
assert.equal(deck.getVideoData().title, "Next song");
assert.equal(deck.getVideoData().video_id, "synthetic02");
deck.loadVideoById("synthetic02");
await new Promise(resolve => setImmediate(resolve));
assert.equal(sent.findLast(message => message.action === "load").title, "Next song", "Same-track retries retain their title");
deck.cueVideoById({ videoId: "synthetic03", title: "Cued song" });
deck.playVideo();
await new Promise(resolve => setImmediate(resolve));
assert.equal(sent.findLast(message => message.action === "load").title, "Cued song");
const cuedLoad = sent.findLast(message => message.action === "load");
bridge.onmessage({ data: JSON.stringify({ id: cuedLoad.id, event: "ready", duration: 200, position: 0 }) });
bridge.onmessage({ data: JSON.stringify({ id: cuedLoad.id, event: "playing", duration: 200, position: 20 }) });
const reusableAdapter = deck.getIframe();
const beforeHandoff = sent.length;
deck.loadVideoById({ videoId: "synthetic04", title: "Pending song", startSeconds: 30 });
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(sent.slice(beforeHandoff).map(message => message.action), ["pause", "release"], "Pending replacement must release the previous native track");
assert.equal(deck.isResolving, true); assert.equal(deck.getPlayerState(), 3);
assert.equal(reusableAdapter.src, ""); assert.equal(reusableAdapter.duration, 0); assert.equal(reusableAdapter.currentTime, 0); assert.equal(reusableAdapter.paused, true);
const beforeOldEvents = states.length;
for (const event of ["ready", "playing", "progress", "pause", "ended", "error", "waiting"]) {
  bridge.onmessage({ data: JSON.stringify({ id: cuedLoad.id, event, duration: 200, position: 21 }) });
}
assert.equal(states.length, beforeOldEvents, "Old native/OS Play events cannot mark the pending song playing or ready");
assert.equal(deck.isResolving, true); assert.equal(deck.getPlayerState(), 3); assert.equal(deck.getCurrentTime(), 30);
assert.equal(reusableAdapter.duration, 0); assert.equal(reusableAdapter.paused, true);
globalThis.finishAndroidQaResolution(); delete globalThis.finishAndroidQaResolution;
await new Promise(resolve => setImmediate(resolve));
assert.equal(deck.getIframe(), reusableAdapter, "Source release keeps the adapter reusable");
const pendingLoad = sent.findLast(message => message.action === "load");
assert.equal(pendingLoad.title, "Pending song");
assert.notEqual(pendingLoad.id, cuedLoad.id, "New native source retires the prior bridge ID");
bridge.onmessage({ data: JSON.stringify({ id: cuedLoad.id, event: "playing", duration: 200, position: 99 }) });
assert.equal(deck.getPlayerState(), 3, "Delayed replies remain isolated after the replacement loads");
bridge.onmessage({ data: JSON.stringify({ id: pendingLoad.id, event: "ready", duration: 180, position: 0 }) });
bridge.onmessage({ data: JSON.stringify({ id: pendingLoad.id, event: "playing", duration: 180, position: 1 }) });
assert.equal(deck.getPlayerState(), 1); assert.equal(deck.getCurrentTime(), 1); assert.equal(deck.getDuration(), 180);
assert.equal(deck.getVideoData().video_id, "synthetic04");
bridge.onmessage({ data: JSON.stringify({ id: pendingLoad.id, event: "error", duration: 180, position: 0 }) });
assert.equal(deck.getCurrentTime(), 0, "Recovery at the track start must not reuse the earlier start offset");
globalThis.finishAndroidQaResolution(); delete globalThis.finishAndroidQaResolution;
await new Promise(resolve => setImmediate(resolve));
deck.destroy();
assert.equal(sent.at(-1).action, "release");
const abandoned = createNativeMediaDeck({ host: { replaceChildren() {} }, videoId: "synthetic04", mode: "audio" });
abandoned.loadVideoById("invalid");
const loadsBeforeLateResolution = sent.filter(message => message.action === "load").length;
globalThis.finishAndroidQaResolution(); delete globalThis.finishAndroidQaResolution;
await new Promise(resolve => setImmediate(resolve));
assert.equal(sent.filter(message => message.action === "load").length, loadsBeforeLateResolution,
  "A source result arriving after fallback must never load the native decoder");
abandoned.destroy();
console.log("Production native deck checks passed: source handoff, pending-source release, stale native event isolation, adapter reuse, readiness, native play/pause intent, per-track notification titles and cleanup.");

// Run the actual queue handoff closure with a delayed grant. A playlist edit
// while that request is pending must hand off the latest list without waiting
// for another player event.
const queueStart = source.indexOf("  let nativeOccurrenceId, queueConfiguration");
const queueEnd = source.indexOf("  const configureAndroidAudio", queueStart);
assert(queueStart >= 0 && queueEnd > queueStart);
const pendingGrants = [], acceptedQueues = [], revokedGrants = [];
const queueContext = {
  AbortController, Set, JSON,
  media: { nativeQueueCapability: "source-queue-v1", nativeQueueRevision: 0, nativeTransportVersion: 2,
    nativeQueueSnapshot: null, configureNativeQueue: value => { acceptedQueues.push(value); return true; } },
  ready: true, asset: { expiresAt: Date.now() + 600_000 }, destroyed: false,
  generation: 0, profile: "mp4-aac", receipt: "initial-receipt", emit() {},
  requestNativePlaybackGrant: () => new Promise(resolve => pendingGrants.push(resolve)),
  revokeNativePlaybackGrant: token => { revokedGrants.push(token); },
};
runInNewContext(source.slice(queueStart, queueEnd)
  + "\nglobalThis.offerQueue = value => { queueConfiguration = value; void handoffQueue(); };", queueContext);
const initialQueue = { entries: [{ occurrenceId: "first", videoId: "synthetic01", title: "First" }], currentOccurrenceId: "first", repeatAll: false };
queueContext.offerQueue(initialQueue);
queueContext.offerQueue({ ...initialQueue, repeatAll: true });
assert.equal(pendingGrants.length, 1);
pendingGrants.shift()({ nativeGrant: "first-grant", expiresAt: Date.now() + 600_000 });
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(revokedGrants, ["first-grant"]);
assert.equal(pendingGrants.length, 1, "The newest queue must request its own grant after a stale handoff");
pendingGrants.shift()({ nativeGrant: "latest-grant", expiresAt: Date.now() + 600_000 });
await new Promise(resolve => setImmediate(resolve));
assert.equal(acceptedQueues.length, 1);
assert.equal(acceptedQueues[0].repeatAll, true);
assert.equal(acceptedQueues[0].nativeGrant, "latest-grant");
console.log("Native queue handoff checks passed: a playlist edit supersedes an in-flight grant and installs the latest queue.");

// Check the actual instrumentation observer without running an emulator. Its
// diagnostics must never modify replies, swallow consumer errors or retain URLs.
const fixtureSource = await readFile(new URL("./create-fixture.cjs", import.meta.url), "utf8");
const diagnosticSource = fixtureSource.match(/const nativeDiagnostics = `([\s\S]*?)`;/)?.[1];
assert(diagnosticSource, "Native fixture must expose bounded, selected-field diagnostics");
const receivedFrames = [];
const diagnosticContext = { performance: { now: () => 42 }, HayKasaAndroidMedia: { onmessage(message) {
  receivedFrames.push(message);
  if (message.throwConsumer) throw new Error("Actual consumer failure");
} } };
diagnosticContext.window = diagnosticContext;
runInNewContext(diagnosticSource, diagnosticContext);
const secretMarker = "NEVER_CAPTURE_SYNTHETIC_CREDENTIAL";
for (let sequence = 0; sequence < 70; sequence++) {
  const message = { data: JSON.stringify({ id: "synthetic-adapter", event: "transportState", position: .362,
    url: secretMarker, receipt: secretMarker,
    transport: { bindingId: "synthetic-binding", eventSeq: sequence,
      snapshot: { processedWebRevision: 1, appliedWebRevision: 1,
        intent: { revision: 2, playWhenReady: false, origin: "system", webRevision: null, secret: secretMarker },
        observed: { state: "idle", isPlaying: false, playWhenReady: false, suppressionReason: 0, policyReason: "none", secret: secretMarker } },
      result: { action: "play", phase: "completed", webRevision: 1, decisionIntentRevision: 1, reason: null, secret: secretMarker } } }) };
  diagnosticContext.HayKasaAndroidMedia.onmessage(message);
  assert.equal(receivedFrames.at(-1), message, "Diagnostics forward the original reply exactly once, in order");
}
assert.equal(receivedFrames.length, 70);
assert.equal(diagnosticContext.qaNativeFrames.length, 64);
assert.equal(diagnosticContext.qaNativeFrames[0].eventSeq, 6);
assert.equal(diagnosticContext.qaNativeFrames.at(-1).intent.origin, "system");
assert.equal(diagnosticContext.qaNativeFrames.at(-1).observed.state, "idle");
assert.equal(JSON.stringify(diagnosticContext.qaNativeFrames).includes(secretMarker), false);
const malformedFrame = { data: "{" };
diagnosticContext.HayKasaAndroidMedia.onmessage(malformedFrame);
assert.equal(receivedFrames.at(-1), malformedFrame);
assert.equal(diagnosticContext.qaNativeFrames.length, 64);
assert.throws(() => diagnosticContext.HayKasaAndroidMedia.onmessage({ data: "{}", throwConsumer: true }), /Actual consumer failure/);
console.log("Native fixture diagnostic checks passed: original delivery/errors, bounded frames, selected intent/state and no credential capture; no device or source claim.");

// YouTube's player may only play while shown (Developer Policies III.I.9): the media card and lifecycle must not start it off screen.
const read = (path) => readFile(new URL(`../../../${path}`, import.meta.url), "utf8");
const activity = await read("android/app/src/main/java/app/haykasa/android/MainActivity.java");
assert.match(activity, /if \(web == null \|\| \(!"pause"\.equals\(name\) && !webOnScreen\(\)\)\) return;/, "Only Pause may run while the site is off screen");
assert.match(activity, /protected void onStop\(\) \{\s*visible = false;\s*syncWebVisibility\(\);/, "Leaving the screen must tell the page it is hidden");
assert.match(activity, /webShown = view == web;\s*syncWebVisibility\(\);/, "Error screens hide the player too");
assert.match(activity, /now\.put\("playing", false\)/, "Off screen the card shows paused");
const mirror = await read("android/app/src/main/java/app/haykasa/android/WebMirrorPlayer.java");
assert.match(mirror, /command\.accept\(playWhenReady \? "play" : "pause"\)/, "The card sends explicit play/pause, never a toggle");
const ytPlayer = await read("src/components/MusicPlayer/YouTubePlayer.jsx");
assert.match(ytPlayer, /if \(playbackHeld\(\)\) return;\s*const hidden = isPageHidden\(\);/, "Recovery and Jam sync can't resume a hidden or held player");
assert.match(ytPlayer, /const playbackHeld = \(\) => androidHiddenRef\.current \|\| store\.getState\(\)\.player\.localHold === true;/, "Hidden and a guest's own pause both hold the player");
assert.match(ytPlayer, /if \(wanted === false && isJamGuestRef\.current\) \{\s*\/\/[^\n]*\n\s*dispatch\(setLocalHold\(true\)\);/, "Unplug and calls pause a Jam guest's speaker");
assert.match(ytPlayer, /playbackHeld\(\) && event\.data === MEDIA_PLAYER_STATES\.PLAYING/, "Any deck that starts while hidden or held is paused");
assert.match(ytPlayer, /applyAndroidVisibility\(window\.__heykasaAndroidHidden === true\)/, "A late listener reads the stored visibility");
assert.match(activity, /ACTION_AUDIO_BECOMING_NOISY[\s\S]*webCommand\("pause"\)|webCommand\("pause"\); \} \/\/ headphones unplugged/, "Unplugging headphones pauses");
assert.match(activity, /MODE_IN_CALL[^\n]*webCommand\("pause"\)/, "A call pauses");
assert.match(activity, /CALL_STATE_IDLE\) webCommand\("pause"\)/, "A call pauses before Android 12 too");
assert.match(activity, /if \(!WebViewFeature\.isFeatureSupported\(WebViewFeature\.DOCUMENT_START_SCRIPT\)\) \{\s*showError\(R\.string\.error_webview_update/, "WebViews that cannot start hidden get an update screen, not the player");
assert.doesNotMatch(activity, /requestAudioFocus/, "The app must not take audio focus from its own WebView player");
console.log("Android media card checks passed: off-screen play blocked, explicit play/pause, card shows paused when hidden, unplug and calls pause.");
