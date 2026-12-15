import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import {
  EQUALIZER_BANDS,
  FLAT_PRESET,
  bandValueText,
  createEqualizerChain,
  filterResponseDb,
  filterSpecs,
  preGain,
  snapGain,
} from "../src/utils/equalizer.mjs";
import { EQ_BAND_FREQS, EQ_PRESET_BANDS, bandsForPreset } from "../src/utils/eqPresets.js";
import { formatBytes, isAudioFile, tagsFromFileName } from "../src/utils/localFiles.mjs";
import { validatedSettings } from "../src/utils/userSettingsValidation.mjs";
import { SUPPORTED_USER_SETTING_KEYS } from "../src/utils/settingsMigration.mjs";
import { desktopEventOwner, localCommand, ownedByLocalFile, playbackOwner, unlessLocalFile } from "../src/utils/playbackOwner.mjs";
import { reportDesktopProgress } from "../src/utils/desktopProgress.mjs";
import { createPlaybackClockStore } from "../src/components/MusicPlayer/playbackClock.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("one equalizer: the Settings bands (eqPreset/eqBands) drive Your files and match the Android processor", () => {
  const java = read("android/app/src/main/java/app/haykasa/android/NativeAudioProcessor.java");
  assert.match(java, new RegExp(`BAND_FREQUENCIES = \\{${EQUALIZER_BANDS.join(", ")}\\}`));
  assert.deepEqual([...EQUALIZER_BANDS], EQ_BAND_FREQS, "same six bands as the Settings equalizer");
  assert.deepEqual(bandsForPreset(FLAT_PRESET), [0, 0, 0, 0, 0, 0], "Flat / Neutral is the off state");
  assert.ok(Object.keys(EQ_PRESET_BANDS).length > 20, "the Settings presets are the only presets");
  for (const [name, bands] of Object.entries(EQ_PRESET_BANDS)) assert.equal(bands.length, 6, name);
  assert.equal(SUPPORTED_USER_SETTING_KEYS.includes("equalizer"), false, "no second equalizer setting");
  assert.ok(SUPPORTED_USER_SETTING_KEYS.includes("eqPreset") && SUPPORTED_USER_SETTING_KEYS.includes("eqBands"));
  const fail = (message) => { throw new Error(message); };
  assert.deepEqual(validatedSettings({ equalizer: { enabled: true, preset: "Rock", bands: [0, 0, 0, 0, 0, 0] } }, fail), {}, "an old equalizer field is ignored, not stored");
  assert.deepEqual(validatedSettings({ eqPreset: "Rock", eqBands: [1, 2, 3, 4, 5, 6] }, fail), { eqPreset: "Rock", eqBands: [1, 2, 3, 4, 5, 6] });
});

test("gains snap to half-dB steps inside ±12", () => {
  assert.equal(snapGain(3.3), 3.5);
  assert.equal(snapGain(-20), -12);
  assert.equal(snapGain(20), 12);
  assert.equal(snapGain("x"), 0);
  assert.equal(Object.is(snapGain(-0.1), -0), false, "no negative zero");
});

test("filter specs are shelves at the ends, peaking in the middle, with Q values", () => {
  const specs = filterSpecs([3, -2, 0, 1, 0, 5.5]);
  assert.deepEqual(specs.map((spec) => spec.type), ["lowshelf", "peaking", "peaking", "peaking", "peaking", "highshelf"]);
  assert.deepEqual(specs.map((spec) => spec.frequency), [...EQUALIZER_BANDS]);
  assert.deepEqual(specs.map((spec) => spec.gain), [3, -2, 0, 1, 0, 5.5]);
  assert.ok(specs.every((spec) => spec.Q > 0 && spec.Q <= 1));
  assert.deepEqual(filterSpecs().map((spec) => spec.gain), [0, 0, 0, 0, 0, 0]);
});

test("filter maths: a boosted band is loudest at its own frequency and flat elsewhere", () => {
  const [low, , mid, , , high] = filterSpecs([6, 0, 4, 0, 0, 6]);
  assert.ok(Math.abs(filterResponseDb(low, 20) - 6) < 0.2, "low shelf lifts the bottom by its gain");
  assert.ok(Math.abs(filterResponseDb(low, 15000)) < 0.1, "low shelf leaves the top alone");
  assert.ok(Math.abs(filterResponseDb(mid, 400) - 4) < 1e-6, "peaking filter peaks at its centre");
  assert.ok(filterResponseDb(mid, 40) < 0.3 && filterResponseDb(mid, 8000) < 0.3);
  assert.ok(Math.abs(filterResponseDb(high, 20000) - 6) < 0.5 && Math.abs(filterResponseDb(high, 60)) < 0.1);
});

test("pre-gain reserves headroom for the combined boost, none for cuts or flat", () => {
  assert.equal(preGain(), 1);
  assert.equal(preGain([-6, -4, 0, 0, 0, 0]), 1);
  const single = preGain([0, 0, 6, 0, 0, 0]);
  assert.ok(Math.abs(single - 10 ** (-6 / 20)) < 1e-3, "one band: minus its gain");
  const neighbours = preGain([0, 6, 6, 0, 0, 0]);
  assert.ok(neighbours < single, "overlapping bands need more headroom than the largest band alone");
  assert.ok(preGain([12, 12, 12, 12, 12, 12]) > 0.1 && preGain([12, 12, 12, 12, 12, 12]) < 10 ** (-12 / 20) + 1e-9);
});

test("the Web Audio chain is source → pre-gain → six biquads → destination, and off means flat", () => {
  const connections = [];
  const node = (name) => ({ name, connect: (to) => { connections.push([name, to.name]); }, gain: { setTargetAtTime: (value) => { node.last = value; } } });
  let created = 0;
  const filters = [];
  const context = {
    currentTime: 1,
    destination: node("destination"),
    createGain: () => node("pre-gain"),
    createBiquadFilter: () => {
      const filter = { ...node(`filter${created += 1}`), frequency: {}, Q: {} };
      filter.gain = { setTargetAtTime: (value) => { filter.last = value; } };
      filters.push(filter);
      return filter;
    },
  };
  const chain = createEqualizerChain(context, node("source"));
  assert.deepEqual(connections, [["source", "pre-gain"], ["pre-gain", "filter1"], ["filter1", "filter2"], ["filter2", "filter3"], ["filter3", "filter4"], ["filter4", "filter5"], ["filter5", "filter6"], ["filter6", "destination"]]);
  assert.deepEqual(filters.map((filter) => filter.type), ["lowshelf", "peaking", "peaking", "peaking", "peaking", "highshelf"]);
  chain.apply(bandsForPreset("Bass Boost"));
  assert.deepEqual(filters.map((filter) => filter.last), bandsForPreset("Bass Boost").map(snapGain));
  chain.apply(bandsForPreset(FLAT_PRESET));
  assert.deepEqual(filters.map((filter) => filter.last), [0, 0, 0, 0, 0, 0], "Flat / Neutral: no colouring");
});

test("slider text reads naturally", () => {
  assert.equal(bandValueText(150, 3), "150 hertz, plus 3 decibels");
  assert.equal(bandValueText(60, -1.5), "60 hertz, minus 1.5 decibels");
  assert.equal(bandValueText(1000, 0), "1000 hertz, 0 decibels");
});

test("local files: audio detection, names and sizes", () => {
  assert.ok(isAudioFile({ type: "audio/mpeg", name: "a.bin" }));
  assert.ok(isAudioFile({ type: "", name: "song.FLAC" }));
  assert.ok(isAudioFile({ type: "application/octet-stream", name: "song.opus" }));
  assert.equal(isAudioFile({ type: "video/mp4", name: "clip.mp4" }), false);
  assert.equal(isAudioFile(null), false);
  assert.deepEqual(tagsFromFileName("Artist Name - Song_Title.mp3"), { title: "Song Title", artist: "Artist Name" });
  assert.deepEqual(tagsFromFileName("03 - Song.flac"), { title: "Song", artist: "" });
  assert.deepEqual(tagsFromFileName("Song.m4a"), { title: "Song", artist: "" });
  assert.deepEqual(tagsFromFileName(""), { title: "Untitled", artist: "" });
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(52_428_800), "50 MB");
});

test("the equalizer never touches YouTube playback and the UI says files stay on the device", () => {
  assert.doesNotMatch(read("src/components/MusicPlayer/YouTubePlayer.jsx"), /utils\/equalizer|createEqualizerChain/);
  assert.match(read("src/components/LocalFiles/LocalFilesView.jsx"), /Your files stay on this device/);
  assert.match(read("src/app/privacy/page.jsx"), /Your files/);
  const settingsPage = read("src/app/settings/page.jsx");
  assert.match(settingsPage, /Applies to Your files and supported HeyKasa native players\. .*Songs from YouTube play as YouTube sends them\./);
  assert.equal(settingsPage.match(/<h2[^>]*>Equalizer/g).length, 1, "one Equalizer section in Settings");
  assert.doesNotMatch(settingsPage, /EqualizerPanel/);
  assert.match(read("src/app/library/files/page.jsx"), /LocalFilesView/);
  assert.match(read("src/components/Library/LibraryView.jsx"), /href: "\/library\/files"/);
  assert.doesNotMatch(read("src/models/UserData.js"), /equalizer:/);
  assert.doesNotMatch(read("src/redux/features/settingsSlice.js"), /equalizer/);
  assert.match(read("src/components/Equalizer/EqualizerPanel.jsx"), /bandsForPreset\(preset,/);
  assert.match(read("android/app/src/main/java/app/haykasa/android/MainActivity.java"), /MODE_OPEN_MULTIPLE\) chooser\.putExtra\(Intent\.EXTRA_ALLOW_MULTIPLE, true\)/);
});

test("the player engine lives app-wide, not in the files page", () => {
  const page = read("src/components/LocalFiles/LocalFilesView.jsx");
  assert.doesNotMatch(page, /<audio|createEqualizerChain|AudioContext|mediaSession/, "the page only lists files and asks the store to play");
  assert.match(page, /localPlayer\.(toggle|setFiles|step)\(/);
  const engine = read("src/components/LocalFiles/localPlayerStore.js");
  assert.match(engine, /new Audio\(\)/);
  assert.match(engine, /createEqualizerChain\(/);
  assert.match(engine, /useSyncExternalStore/);
  const player = read("src/components/LocalFiles/LocalPlayer.jsx");
  assert.match(player, /bandsForPreset\(eqPreset, eqBands\)/, "fed from the Settings equalizer");
  assert.match(player, /if \(youtubePlaying\) release\(\)/, "a YouTube song pauses your files and takes the media keys back");
  assert.match(player, /playPause\(false\)/, "your files pause the YouTube song");
  assert.match(player, /onFilesPage/, "no second now-playing row on the files page");
  assert.match(read("src/components/Layout/AppShell.jsx"), /<LocalPlayer \/>/, "mounted once for every page");
});

test("local player store: play, auto-advance, previous, removed file, equalizer hand-off", async () => {
  // The store imports React and "@/..." modules; map them so it runs here without the app installed.
  const src = new URL("../src/", import.meta.url).href;
  register(`data:text/javascript,${encodeURIComponent(`
    export const resolve = (specifier, context, next) => specifier === "react"
      ? { url: "data:text/javascript,export const useSyncExternalStore = () => {};", shortCircuit: true }
      : next(specifier.startsWith("@/") ? ${JSON.stringify(src)} + specifier.slice(2) : specifier, context);
  `)}`);
  const events = {};
  const played = [];
  class FakeAudio {
    addEventListener(name, fn) { events[name] = fn; }
    removeAttribute() { this.src = ""; }
    load() {}
    play() { played.push(this.src); this.paused = false; events.play(); return Promise.resolve(); }
    pause() { this.paused = true; events.pause?.(); }
  }
  const applied = [];
  globalThis.Audio = FakeAudio;
  globalThis.window = { AudioContext: class { constructor() { this.destination = {}; this.currentTime = 0; } createMediaElementSource() { return { connect() {} }; } createGain() { return { connect() {}, gain: { setTargetAtTime: (v) => applied.push(["pre", v]) } }; } createBiquadFilter() { return { connect() {}, frequency: {}, Q: {}, gain: { setTargetAtTime: () => {} } }; } resume() { return Promise.resolve(); } } };
  globalThis.URL.createObjectURL = (blob) => `blob:${blob.name}`;
  globalThis.URL.revokeObjectURL = () => {};
  const store = await import("../src/components/LocalFiles/localPlayerStore.js");
  const files = [{ id: "a", title: "A", blob: { name: "a" } }, { id: "b", title: "B", blob: { name: "b" } }];
  store.applyEqualizer(bandsForPreset("Bass Boost"));
  store.setFiles(files);
  let paused = 0;
  store.onBeforePlay(() => { paused += 1; });
  store.toggle("a");
  assert.deepEqual(played, ["blob:a"]);
  assert.equal(store.canSkipLocalFile(store.getLocalPlayerState()), true);
  assert.equal(paused, 1, "the YouTube player is asked to pause before a file starts");
  assert.ok(applied.some(([, value]) => value < 1), "the pre-gain was set from the Settings preset when the graph was built");
  events.ended();
  assert.deepEqual(played, ["blob:a", "blob:b"], "auto-advances to the next file");
  assert.equal(store.canSkipLocalFile(store.getLocalPlayerState()), false);
  store.setFiles([...files, { id: "c" }]);
  assert.equal(store.canSkipLocalFile(store.getLocalPlayerState()), true, "appending a track enables Next");
  store.setFiles(files);
  assert.equal(store.canSkipLocalFile(store.getLocalPlayerState()), false, "removing that track disables Next");
  store.step(1);
  assert.equal(played.length, 2, "nothing after the last file");
  store.setFiles([files[0]]);
  store.play();
  assert.deepEqual(played.at(-1), "blob:a", "removing the current file stops it; play() then starts the first remaining file");
  // Ownership of media keys and the desktop app's controls (utils/playbackOwner.mjs).
  assert.equal(store.isLocalActive(), true, "a loaded file owns playback");
  store.release();
  assert.equal(store.isLocalActive(), false, "a YouTube song starting takes it back");
  assert.equal(store.getLocalPlayerState().currentId, "a", "the file stays loaded, only paused");
  store.play();
  assert.equal(store.isLocalActive(), true, "pressing play on the file owns it again");
  store.stop();
  assert.equal(store.isLocalActive(), false);
  store.play();
  events.error();
  assert.equal(store.getLocalPlayerState().failedId, "a");
  assert.equal(store.isLocalActive(), false, "a file that cannot play hands the media keys back");
  // The Windows app's keys, tray, thumbar and mini player reach the store as window events.
  const send = (type, detail) => store.handleDesktopEvent({ type: `heykasa:desktop-${type}`, detail });
  const desktop = (type) => send(type, { source: "desktop" });
  const now = () => [store.getLocalPlayerState().currentId, store.getLocalPlayerState().playing];
  store.setFiles([files[0], files[1], { id: "c", title: "C", blob: { name: "c" } }]);
  store.toggle("b");
  assert.deepEqual(now(), ["b", true]);
  desktop("skip");
  assert.deepEqual(now(), ["c", true], "Next goes one file forward");
  desktop("prev");
  assert.deepEqual(now(), ["b", true], "Previous goes one file back");
  desktop("play-pause");
  assert.deepEqual(now(), ["b", false], "play/pause pauses the file");
  desktop("play-pause");
  assert.deepEqual(now(), ["b", true], "and resumes it");
  // Remote, the Android card and Featured mix send the same event names for the online queue.
  for (const detail of [undefined, null, {}, { playing: false }, { source: "remote" }, { source: "desktop", playing: false }, { source: "desktop", playing: true }]) {
    for (const type of ["skip", "prev", "play-pause"]) send(type, detail);
    assert.deepEqual(now(), ["b", true], `a ${JSON.stringify(detail)} event is not the file's`);
  }
  store.handleDesktopEvent({ type: "heykasa:jam-aux-skip", detail: { source: "desktop" } });
  store.handleDesktopEvent({ type: "heykasa:other", detail: { source: "desktop" } });
  assert.deepEqual(now(), ["b", true]);
  store.release();
  for (const type of ["skip", "prev", "play-pause"]) desktop(type);
  assert.deepEqual(now(), ["b", false], "after a YouTube song takes over, desktop controls leave the file alone");
  assert.doesNotMatch(read("src/components/MusicPlayer/YouTubePlayer.jsx"), /\bsetRepeat\(/, "Clear added tracks calls a setter that exists");
});

test("playback owner: a loaded file answers media keys and desktop controls, YouTube otherwise", () => {
  assert.equal(playbackOwner({ localActive: true, youtubeHasTrack: true }), "local");
  assert.equal(playbackOwner({ localActive: false, youtubeHasTrack: true }), "youtube");
  assert.equal(playbackOwner({ localActive: false, youtubeHasTrack: false }), "none");
  assert.equal(playbackOwner(), "none");
  const local = { localActive: true, youtubeHasTrack: true };
  for (const type of ["heykasa:desktop-play-pause", "heykasa:desktop-skip", "heykasa:desktop-prev"]) {
    const desktop = { type, detail: { source: "desktop" } };
    assert.equal(desktopEventOwner(desktop, local), "local", "desktop controls follow the file");
    assert.equal(desktopEventOwner(desktop, { youtubeHasTrack: true }), "youtube");
    assert.equal(desktopEventOwner({ type }, local), "youtube", "Remote and Android never advance private files");
  }
  assert.equal(desktopEventOwner({ detail: { playing: false } }, local), "youtube");
  assert.equal(desktopEventOwner({ type: "heykasa:desktop-play-pause", detail: { playing: true } }, local), "youtube", "Featured mix, Remote and the phones name the YouTube song");
  assert.equal(desktopEventOwner({ type: "heykasa:desktop-skip" }, { localActive: false, youtubeHasTrack: true }), "youtube");
  // Every event either player can receive: only an unqualified desktop command with a file loaded is the file's.
  const commands = { "heykasa:desktop-play-pause": "toggle", "heykasa:desktop-skip": "next", "heykasa:desktop-prev": "prev" };
  const details = [
    [undefined, false], [null, false], [{}, false], [{ source: "remote" }, false], [{ source: "android" }, false],
    [{ playing: true }, false], [{ playing: false }, false],
    [{ source: "desktop", playing: true }, false], [{ source: "desktop", playing: false }, false],
    [{ source: "desktop" }, true], [{ source: "desktop", playing: "yes" }, true],
  ];
  for (const type of [...Object.keys(commands), "heykasa:jam-aux-skip", "heykasa:other"]) {
    for (const [detail, desktopCommand] of details) {
      for (const localActive of [true, false]) {
        const event = { type, detail };
        const label = `${type} ${JSON.stringify(detail)} localActive=${localActive}`;
        const fileOwns = localActive && desktopCommand && type !== "heykasa:jam-aux-skip";
        assert.equal(ownedByLocalFile(event, { localActive }), fileOwns, label);
        assert.equal(localCommand(event, { localActive }), fileOwns ? commands[type] || null : null, label);
        const heard = [];
        unlessLocalFile(() => localActive, (received) => heard.push(received))(event);
        assert.deepEqual(heard, fileOwns ? [] : [event], `YouTube ${fileOwns ? "ignores" : "handles"} ${label}`);
      }
    }
  }
  assert.equal(localCommand(undefined, local), null);
  assert.equal(ownedByLocalFile(undefined, local), false);
  // Both players route through those functions; YouTubePlayer keeps its listeners and ignores local-owned events.
  const youtube = read("src/components/MusicPlayer/YouTubePlayer.jsx");
  assert.match(youtube, /const youtubeListener = \(handler\) => unlessLocalFile\(isLocalActive, handler\);/);
  assert.match(youtube, /const toggle = youtubeListener\(\(event\) => \{/);
  assert.match(youtube, /const skip = youtubeListener\(\(\) => handleNextRef\.current\(\)\);/);
  assert.match(youtube, /const prev = youtubeListener\(\(\) => handlePrevRef\.current\(\)\);/);
  for (const [event, listener] of [["DESKTOP_PLAY_PAUSE_EVENT", "toggle"], ["DESKTOP_SKIP_EVENT", "skip"], ["JAM_AUX_SKIP_EVENT", "skip"], ["DESKTOP_PREV_EVENT", "prev"]]) {
    assert.match(youtube, new RegExp(`addEventListener\\(${event}, ${listener}\\)`));
  }
  const player = read("src/components/LocalFiles/LocalPlayer.jsx");
  assert.match(player, /const events = \[DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_SKIP_EVENT, DESKTOP_PREV_EVENT\];\n\s+for \(const type of events\) window\.addEventListener\(type, handleDesktopEvent\);/);
  // The desktop bridge reports the owner's title/artist and progress, once a second while playing.
  const bridge = read("src/hooks/useDesktopPlaybackBridge.js");
  assert.match(bridge, /playbackOwner\(\{ localActive, youtubeHasTrack: Boolean\(video\?\.id\) \}\)/);
  assert.match(bridge, /canSkip: localCanSkip, canPrev: true, title: localFile\?\.title/);
  assert.match(bridge, /reportDesktopProgress\(api, base, owner === "local" \? localClock : youtubePlaybackClock, sentArtwork\.current\)/);
  assert.match(bridge, /const sentArtwork = useRef\(\{\}\);/);
  assert.match(bridge, /detail: \{ source: "desktop" \}/);
  assert.match(read("src/components/MusicPlayer/playbackClock.js"), /export const youtubePlaybackClock = createPlaybackClockStore\(\)/);
  assert.match(youtube, /const playbackClock = youtubePlaybackClock;/);
  // OS media controls in the browser follow the file too.
  const engine = read("src/components/LocalFiles/localPlayerStore.js");
  assert.match(engine, /session\.setActionHandler\(action, handlers\[action\]/);
  assert.match(engine, /navigator\.mediaSession\.setPositionState\(\{ duration: state\.duration, playbackRate: 1, position/);
});

test("desktop progress follows paused seeks, deduplicates ticks and stops on source changes", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const clock = createPlaybackClockStore({ position: 1 });
  const reports = [];
  const api = { report: ({ position, duration }) => reports.push([position, duration]) };
  const paused = reportDesktopProgress(api, { hasTrack: true, playing: false }, clock);
  clock.publish({ position: 1, duration: 30 });
  clock.publish({ position: 15, duration: 30 });
  clock.publish({ position: 15.4, duration: 30 });
  assert.deepEqual(reports, [[1, 0], [1, 30], [15, 30]]);
  paused();
  clock.publish({ position: 20, duration: 30 });
  assert.equal(reports.length, 3);

  const playing = reportDesktopProgress(api, { hasTrack: true, playing: true }, clock);
  clock.publish({ position: 21, duration: 30 });
  t.mock.timers.tick(999);
  assert.deepEqual(reports.at(-1), [20, 30]);
  t.mock.timers.tick(1);
  assert.deepEqual(reports.at(-1), [21, 30]);
  playing();
  clock.publish({ position: 22, duration: 30 });
  t.mock.timers.tick(1000);
  assert.equal(reports.length, 5);
  reportDesktopProgress(api, { hasTrack: false }, clock);
  assert.deepEqual(reports.at(-1), [0, 0]);
});

test("desktop progress sends the cover once per track or cover change, and \"\" for a new track without one", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const clock = createPlaybackClockStore({ position: 1, duration: 30 });
  const reports = [];
  const api = { report: (value) => reports.push(value) };
  const memory = {};
  const cover = "data:image/jpeg;base64,/9j/4AAQ";
  const song = { hasTrack: true, playing: true, title: "A", artist: "X", artwork: cover };
  const stopA = reportDesktopProgress(api, song, clock, memory);
  clock.publish({ position: 2, duration: 30 });
  t.mock.timers.tick(1000);
  assert.equal(reports[0].artwork, cover, "the first report carries the cover");
  assert.equal(reports.length, 2);
  assert.equal("artwork" in reports[1], false, "progress ticks leave the cover out");
  stopA();
  // Pausing starts a new report run for the same track: no cover again.
  reportDesktopProgress(api, { ...song, playing: false }, clock, memory)();
  assert.equal(reports.at(-1).playing, false);
  assert.equal("artwork" in reports.at(-1), false, "a pause does not resend the cover");
  // The cover changed (e.g. the file's tags were read): send it.
  reportDesktopProgress(api, { ...song, artwork: "https://i.ytimg.com/vi/b/hqdefault.jpg" }, clock, memory)();
  assert.equal(reports.at(-1).artwork, "https://i.ytimg.com/vi/b/hqdefault.jpg");
  // A new track without a cover sends "" so the desktop clears the old one.
  reportDesktopProgress(api, { ...song, title: "B", artwork: "" }, clock, memory)();
  assert.equal(reports.at(-1).artwork, "");
  // Same cover on a new track (one album): still sent, since the track changed.
  reportDesktopProgress(api, { ...song, title: "C", artwork: "" }, clock, memory)();
  assert.equal(reports.at(-1).artwork, "");
  reportDesktopProgress(api, { hasTrack: false }, clock, memory);
  assert.equal(reports.at(-1).artwork, "", "the end of the queue clears the cover too");
  // Without shared memory every run sends the cover (old behaviour, safe default).
  reportDesktopProgress(api, song, clock)();
  assert.equal(reports.at(-1).artwork, cover);
});
