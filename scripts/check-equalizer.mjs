import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EQUALIZER_BANDS,
  EQUALIZER_PRESETS,
  EQUALIZER_PRESET_NAMES,
  bandValueText,
  createEqualizerChain,
  equalizerWithBand,
  equalizerWithPreset,
  filterResponseDb,
  filterSpecs,
  isEqualizerSetting,
  normalizeEqualizer,
  preGain,
  snapGain,
} from "../src/utils/equalizer.mjs";
import { formatBytes, isAudioFile, tagsFromFileName } from "../src/utils/localFiles.mjs";
import { validatedSettings } from "../src/utils/userSettingsValidation.mjs";
import { migrateLegacySettings } from "../src/utils/settingsMigration.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const flat = { enabled: false, preset: "Flat", bands: [0, 0, 0, 0, 0, 0] };

test("bands match the Android processor and every preset stays in range", () => {
  const java = read("android/app/src/main/java/app/haykasa/android/NativeAudioProcessor.java");
  assert.match(java, new RegExp(`BAND_FREQUENCIES = \\{${EQUALIZER_BANDS.join(", ")}\\}`));
  for (const name of ["Flat", "Bass boost", "Bass reducer", "Treble boost", "Vocal", "Rock", "Pop", "Electronic", "Hip hop", "Acoustic", "Late night"]) {
    assert.ok(EQUALIZER_PRESET_NAMES.includes(name), name);
  }
  for (const [name, bands] of Object.entries(EQUALIZER_PRESETS)) {
    assert.equal(bands.length, 6, name);
    for (const gain of bands) assert.equal(snapGain(gain), gain, `${name} uses half-dB steps within ±12`);
  }
  assert.deepEqual(EQUALIZER_PRESETS.Flat, [0, 0, 0, 0, 0, 0]);
  assert.ok(EQUALIZER_PRESETS["Late night"].at(-1) < 0 && Math.max(...EQUALIZER_PRESETS["Late night"]) <= 2, "Late night is gentle with quieter highs");
});

test("gains snap to half-dB steps inside ±12", () => {
  assert.equal(snapGain(3.3), 3.5);
  assert.equal(snapGain(-20), -12);
  assert.equal(snapGain(20), 12);
  assert.equal(snapGain("x"), 0);
  assert.equal(Object.is(snapGain(-0.1), -0), false, "no negative zero");
});

test("normalizeEqualizer returns defaults for junk and keeps good values", () => {
  for (const junk of [undefined, null, 4, "Rock", [], { preset: "Loud" }, { bands: [1, 2] }, { bands: ["a", 0, 0, 0, 0, 0] }]) {
    assert.deepEqual(normalizeEqualizer(junk), flat, JSON.stringify(junk));
  }
  assert.deepEqual(normalizeEqualizer({ enabled: true, preset: "Rock" }), { enabled: true, preset: "Rock", bands: [...EQUALIZER_PRESETS.Rock] });
  assert.deepEqual(normalizeEqualizer({ enabled: "yes", preset: "Custom", bands: [1.2, 0, 0, 0, 0, 30] }), { enabled: false, preset: "Custom", bands: [1, 0, 0, 0, 0, 12] });
  assert.deepEqual(normalizeEqualizer({ enabled: true, preset: "Rock", bands: [9, 9, 9, 9, 9, 9] }).bands, [...EQUALIZER_PRESETS.Rock], "a named preset wins over stray bands");
  assert.notEqual(normalizeEqualizer({ preset: "Rock" }).bands, EQUALIZER_PRESETS.Rock, "callers get a copy");
});

test("picking a preset or moving a band turns the equalizer on", () => {
  const rock = equalizerWithPreset(flat, "Rock");
  assert.equal(rock.enabled, true);
  const custom = equalizerWithBand(rock, 2, 1.26);
  assert.deepEqual(custom, { enabled: true, preset: "Custom", bands: [4, 2, 1.5, 1, 3, 4] });
  assert.deepEqual(equalizerWithPreset(custom, "Flat", false), flat, "Reset keeps the switch as it was");
});

test("settings validation accepts only a well-formed equalizer", () => {
  const fail = (message) => { throw new Error(message); };
  assert.ok(migrateLegacySettings({ equalizer: flat }).equalizer, "equalizer is a supported setting key");
  assert.deepEqual(validatedSettings({ equalizer: { enabled: true, preset: "Custom", bands: [1.2, 0, 0, 0, 0, -3] } }, fail).equalizer,
    { enabled: true, preset: "Custom", bands: [1, 0, 0, 0, 0, -3] });
  assert.deepEqual(validatedSettings({ equalizer: { enabled: false, preset: "Pop", bands: [0, 0, 0, 0, 0, 0] } }, fail).equalizer,
    { enabled: false, preset: "Pop", bands: [...EQUALIZER_PRESETS.Pop] });
  for (const bad of [null, "Rock", { enabled: 1, preset: "Flat", bands: [0, 0, 0, 0, 0, 0] }, { enabled: true, preset: "Loud", bands: [0, 0, 0, 0, 0, 0] },
    { enabled: true, preset: "Flat", bands: [0, 0, 0, 0, 0] }, { enabled: true, preset: "Flat", bands: [0, 0, 0, 0, 0, 13] }, { enabled: true, preset: "Custom", bands: [0, 0, 0, 0, 0, "1"] }]) {
    assert.equal(isEqualizerSetting(bad), false, JSON.stringify(bad));
    assert.throws(() => validatedSettings({ equalizer: bad }, fail), Error, JSON.stringify(bad));
  }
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
  chain.apply({ enabled: true, preset: "Bass boost" });
  assert.deepEqual(filters.map((filter) => filter.last), [...EQUALIZER_PRESETS["Bass boost"]]);
  chain.apply({ enabled: false, preset: "Bass boost" });
  assert.deepEqual(filters.map((filter) => filter.last), [0, 0, 0, 0, 0, 0], "switched off: no colouring");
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
  assert.doesNotMatch(read("src/components/MusicPlayer/Player.jsx"), /utils\/equalizer|createEqualizerChain/);
  assert.match(read("src/components/LocalFiles/LocalFilesView.jsx"), /Your files stay on this device/);
  assert.match(read("src/app/privacy/page.jsx"), /Your files/);
  assert.match(read("src/app/settings/page.jsx"), /Applies to your own files\. Songs from YouTube play as YouTube sends them\./);
  assert.match(read("src/app/library/files/page.jsx"), /LocalFilesView/);
  assert.match(read("src/components/Library/LibraryView.jsx"), /href: "\/library\/files"/);
  assert.match(read("src/models/UserData.js"), /equalizer: \{\s*enabled:/);
  assert.match(read("src/redux/features/settingsSlice.js"), /equalizer: normalizeEqualizer\(\)/);
  assert.match(read("android/app/src/main/java/app/haykasa/android/MainActivity.java"), /MODE_OPEN_MULTIPLE\) chooser\.putExtra\(Intent\.EXTRA_ALLOW_MULTIPLE, true\)/);
});
