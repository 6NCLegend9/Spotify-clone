import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_CROSSFADE_SECONDS, MAX_CROSSFADE_SECONDS, crossfadeGains } from "../src/utils/crossfade.mjs";
import {
  BAR_CHOICES,
  TRANSITION_STYLES,
  barsToSeconds,
  keysCompatible,
  resolveTransition,
  tempoClose,
  transitionGains,
  transitionKey,
} from "../src/utils/transitions.mjs";
import { migrateLegacySettings } from "../src/utils/settingsMigration.mjs";
import { validatedSettings } from "../src/utils/userSettingsValidation.mjs";

const STEPS = 1000;
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`);

test("the styles and bar choices other screens import", () => {
  assert.deepEqual(TRANSITION_STYLES, ["auto", "fade", "rise", "blend"]);
  assert.deepEqual(BAR_CHOICES, [1, 2, 4]);
  assert.equal(transitionKey("abc", "xyz"), "abc>xyz");
});

test("Camelot keys match when equal, one step round the wheel, or relative major/minor", () => {
  assert.equal(keysCompatible("8A", "8A"), true);
  assert.equal(keysCompatible("8A", "9A"), true);
  assert.equal(keysCompatible("8A", "7A"), true);
  assert.equal(keysCompatible("8A", "8B"), true, "relative major");
  assert.equal(keysCompatible("12A", "1A"), true, "12 wraps to 1");
  assert.equal(keysCompatible("1B", "12B"), true, "1 wraps to 12");
  assert.equal(keysCompatible(" 8a ", "9A"), true, "case and spaces are forgiven");
  assert.equal(keysCompatible("8A", "10A"), false);
  assert.equal(keysCompatible("8A", "9B"), false, "diagonal moves clash");
  assert.equal(keysCompatible("12A", "2A"), false);
  assert.equal(keysCompatible("1A", "11A"), false);
  for (const bad of [undefined, null, "", "0A", "13A", "8C", "C major", "A8", 8, {}]) {
    assert.equal(keysCompatible(bad, "8A"), false, `invalid key ${String(bad)}`);
    assert.equal(keysCompatible("8A", bad), false, `invalid key ${String(bad)}`);
  }
  for (const a of ["1A", "6B", "12A"]) {
    for (const b of ["1A", "2A", "12A", "12B", "6A", "7B"]) {
      assert.equal(keysCompatible(a, b), keysCompatible(b, a), `${a} vs ${b} is symmetric`);
    }
  }
});

test("tempos match within 6%, also at half or double time", () => {
  assert.equal(tempoClose(120, 120), true);
  assert.equal(tempoClose(120, 127), true);
  assert.equal(tempoClose(120, 128), false);
  assert.equal(tempoClose(100, 106), true, "exactly 6% counts");
  assert.equal(tempoClose(106, 100), true, "in either order");
  assert.equal(tempoClose(100, 107), false);
  assert.equal(tempoClose(107, 100), false);
  assert.equal(tempoClose(70, 140), true, "half time");
  assert.equal(tempoClose(140, 70), true, "double time");
  assert.equal(tempoClose(87, 170), true, "half time within tolerance");
  assert.equal(tempoClose(90, 140), false);
  assert.equal(tempoClose(120, 125, 0.03), false, "custom tolerance");
  for (const bad of [undefined, null, 0, -120, Number.NaN, "fast"]) {
    assert.equal(tempoClose(bad, 120), false, `missing tempo ${String(bad)}`);
    assert.equal(tempoClose(120, bad), false, `missing tempo ${String(bad)}`);
  }
  assert.equal(tempoClose("120", "121"), true, "numeric strings are read as numbers");
});

test("bars convert to seconds at four beats a bar", () => {
  assert.equal(barsToSeconds(2, 120), 4);
  assert.equal(barsToSeconds(1, 60), 4);
  assert.equal(barsToSeconds(4, 128), 7.5);
  assert.equal(barsToSeconds(2, undefined), 0);
  assert.equal(barsToSeconds(2, 0), 0);
  assert.equal(barsToSeconds(2, -90), 0);
});

const match = { bpm: 120, key: "8A" };
const sameTempoNearKey = { bpm: 124, key: "9A" };
const sameTempoClash = { bpm: 121, key: "3B" };
const otherTempo = { bpm: 90, key: "8A" };

test("auto picks blend, rise or fade from tempo and key", () => {
  const auto = (from, to) => resolveTransition({ style: "auto", from, to, fallbackSeconds: 4 }).style;
  assert.equal(auto(match, sameTempoNearKey), "blend");
  assert.equal(auto(match, { bpm: 60, key: "8B" }), "blend", "half time and relative key");
  assert.equal(auto(match, sameTempoClash), "rise", "tempo matches, key clashes");
  assert.equal(auto(match, { bpm: 120 }), "rise", "tempo matches, key unknown");
  assert.equal(auto(match, otherTempo), "fade", "key matches, tempo does not");
  assert.equal(auto({}, {}), "fade", "nothing known");
  assert.equal(auto(undefined, undefined), "fade");
  assert.equal(resolveTransition({ style: "disco", from: match, to: sameTempoNearKey, fallbackSeconds: 4 }).style, "blend", "unknown style counts as auto");
  assert.equal(resolveTransition({ from: match, to: sameTempoNearKey, fallbackSeconds: 4 }).style, "blend", "missing style counts as auto");
});

test("a chosen style is kept whatever the songs are", () => {
  for (const style of ["fade", "rise", "blend"]) {
    for (const to of [sameTempoNearKey, otherTempo, {}]) {
      assert.equal(resolveTransition({ style, from: match, to, fallbackSeconds: 4 }).style, style);
    }
  }
});

test("length follows the outgoing song's tempo, else the Settings slider", () => {
  const seconds = (options) => resolveTransition({ style: "fade", fallbackSeconds: 3.5, maxSeconds: 6, ...options }).seconds;
  assert.equal(seconds({ from: { bpm: 120 } }), 4, "2 bars by default");
  assert.equal(seconds({ bars: 1, from: { bpm: 120 } }), 2);
  assert.equal(seconds({ from: {} }), 3.5, "tempo unknown uses the slider");
  assert.equal(seconds({ from: {}, to: { bpm: 120 } }), 3.5, "only the outgoing tempo sets the length");
  assert.equal(seconds({ bars: 4, from: { bpm: 120 } }), 6, "clamped to maxSeconds");
  assert.equal(seconds({ bars: 1, from: { bpm: 300 } }), 1, "never shorter than 1 s");
  assert.equal(seconds({ from: {}, fallbackSeconds: 0.5 }), 1, "slider value below 1 s is raised to 1 s");
  assert.equal(seconds({ bars: "x", from: { bpm: 120 } }), 4, "bad bar count falls back to 2 bars");
  assert.equal(resolveTransition({ bars: 4, from: { bpm: 60 }, fallbackSeconds: 4 }).seconds, MAX_CROSSFADE_SECONDS, "default cap");
  assert.equal(resolveTransition({ from: { bpm: 60 }, fallbackSeconds: 4, maxSeconds: 3 }).seconds, 3);
});

test("crossfade off means no transition, unless the song pair has its own override", () => {
  assert.deepEqual(resolveTransition({ style: "blend", from: match, to: sameTempoNearKey, fallbackSeconds: 0 }), { style: "blend", seconds: 0 });
  assert.equal(resolveTransition({ from: match, to: sameTempoNearKey, fallbackSeconds: undefined }).seconds, 0);
  assert.deepEqual(resolveTransition(), { style: "fade", seconds: 0 });
  // A bar count only comes from a per-pair override, so it counts as one.
  assert.deepEqual(resolveTransition({ style: "rise", bars: 1, from: match, to: sameTempoNearKey, fallbackSeconds: 0 }), { style: "rise", seconds: 2 });
  assert.equal(resolveTransition({ style: "fade", override: true, from: {}, to: {}, fallbackSeconds: 0 }).seconds, DEFAULT_CROSSFADE_SECONDS, "tempo unknown uses the default length");
  assert.equal(resolveTransition({ style: "fade", override: true, from: {}, to: {}, fallbackSeconds: 0, maxSeconds: 3 }).seconds, 3);
  assert.equal(resolveTransition({ style: "fade", bars: 2, override: false, from: match, fallbackSeconds: 0 }).seconds, 0, "explicit override: false wins");
});

const curve = (style) => Array.from({ length: STEPS + 1 }, (_, step) => transitionGains(style, step / STEPS));

for (const style of ["fade", "rise", "blend"]) {
  test(`${style}: starts on the current song, ends on the next, smoothly and one way`, () => {
    const points = curve(style);
    near(points[0].outgoing, 1, "outgoing starts full");
    near(points[0].incoming, 0, "incoming starts silent");
    near(points[STEPS].outgoing, 0, "outgoing ends silent");
    near(points[STEPS].incoming, 1, "incoming ends full");
    for (let step = 1; step <= STEPS; step += 1) {
      const before = points[step - 1];
      const now = points[step];
      assert.ok(now.incoming >= before.incoming - 1e-12, `incoming never dips (step ${step})`);
      assert.ok(now.outgoing <= before.outgoing + 1e-12, `outgoing never comes back (step ${step})`);
      assert.ok(Math.abs(now.incoming - before.incoming) < 0.01, `incoming has no jump (step ${step})`);
      assert.ok(Math.abs(now.outgoing - before.outgoing) < 0.01, `outgoing has no jump (step ${step})`);
      for (const gain of [now.incoming, now.outgoing]) assert.ok(gain >= 0 && gain <= 1, `gain in range (step ${step})`);
      assert.ok(now.incoming ** 2 + now.outgoing ** 2 <= 1.5 + 1e-9, `never much louder than one song (step ${step})`);
    }
    assert.deepEqual(transitionGains(style, -1), transitionGains(style, 0));
    assert.deepEqual(transitionGains(style, 2), transitionGains(style, 1));
    assert.deepEqual(transitionGains(style, Number.NaN), transitionGains(style, 0));
  });
}

test("fade is the existing equal-power crossfade", () => {
  for (let step = 0; step <= 20; step += 1) assert.deepEqual(transitionGains("fade", step / 20), crossfadeGains(step / 20));
  assert.deepEqual(transitionGains("auto", 0.3), crossfadeGains(0.3), "an unresolved style plays as fade");
  assert.deepEqual(transitionGains(undefined, 0.3), crossfadeGains(0.3));
});

test("rise brings the next song in early while the current one holds", () => {
  assert.ok(transitionGains("rise", 0.25).incoming >= 0.45);
  assert.ok(transitionGains("rise", 0.5).incoming >= 0.99, "next song full by halfway");
  assert.ok(transitionGains("rise", 0.3).outgoing >= 0.99, "current song still full at 30%");
  assert.ok(transitionGains("rise", 0.5).outgoing >= 0.7, "current song still near full at halfway");
  assert.ok(transitionGains("rise", 0.95).outgoing <= 0.05, "current song gone near the end");
  assert.ok(transitionGains("rise", 0.25).incoming > transitionGains("fade", 0.25).incoming, "earlier than a fade");
});

test("blend keeps both songs up through the middle", () => {
  for (const p of [0, 0.1, 0.2, 0.3]) assert.equal(transitionGains("blend", p).outgoing, 1, `current song untouched at ${p}`);
  for (const p of [0.7, 0.8, 1]) assert.equal(transitionGains("blend", p).incoming, 1, `next song full at ${p}`);
  const middle = transitionGains("blend", 0.5);
  assert.ok(middle.incoming >= 0.75 && middle.outgoing >= 0.75, "both near full at halfway");
  assert.ok(middle.incoming > crossfadeGains(0.5).incoming, "fuller than a fade");
});

test("transition style is a saved, validated setting", () => {
  const fail = (message) => { throw new Error(message); };
  assert.equal(migrateLegacySettings({ transitionStyle: "blend" }).transitionStyle, "blend");
  for (const style of TRANSITION_STYLES) assert.deepEqual(validatedSettings({ transitionStyle: style }, fail), { transitionStyle: style });
  for (const bad of ["Blend", "echo", "", 3, null]) assert.throws(() => validatedSettings({ transitionStyle: bad }, fail), /transitionStyle/);
  const schema = readFileSync(new URL("../src/models/UserData.js", import.meta.url), "utf8");
  assert.match(schema, /transitionStyle: \{ type: String, enum: \["auto", "fade", "rise", "blend"\], default: "auto" \}/);
  const slice = readFileSync(new URL("../src/redux/features/settingsSlice.js", import.meta.url), "utf8");
  assert.match(slice, /transitionStyle: "auto"/);
});

test("the player uses the per-pair override, the style curves and the YouTube safety cap", () => {
  const player = readFileSync(new URL("../src/components/MusicPlayer/YouTubePlayer.jsx", import.meta.url), "utf8");
  assert.match(player, /state\.transitions\?\.byPair\?\.\[transitionKey\(current\.id, next\.id\)\]/);
  assert.match(player, /maxSeconds: MAX_SAFE_YOUTUBE_CROSSFADE_SECONDS/);
  assert.match(player, /if \(!canOverlap \|\|/, "phones and data saver never overlap two songs");
  const deck = readFileSync(new URL("../src/components/MusicPlayer/deckCrossfade.js", import.meta.url), "utf8");
  assert.match(deck, /transitionGains\(style, progress\)/);
  assert.doesNotMatch(deck, /Math\.cos|Math\.sin/, "no fixed equal-power curve left in the ramp");
});

test("radio order prefers songs that mix well, without moving any song far or repeating an artist", async () => {
  const { mixFriendlyOrder, mixScore } = await import("../src/utils/transitions.mjs");
  const ids = (list) => list.map((track) => track.id);
  const seed = { id: "seed", channel: "A", bpm: 120, key: "8A" };
  const tracks = [
    { id: "far", channel: "B", bpm: 90, key: "3B" },
    { id: "own", channel: "A", bpm: 120, key: "8A" },
    { id: "match", channel: "C", bpm: 121, key: "9A" },
    { id: "late", channel: "D", bpm: 120, key: "8A" },
    { id: "last", channel: "E" },
  ];
  assert.equal(mixScore(seed, tracks[2]), 2);
  const order = ids(mixFriendlyOrder(tracks, seed));
  assert.equal(order[0], "match", "the best match among the next four plays first");
  assert.notEqual(order[0], "own", "the seed artist is never moved up next to the seed");
  assert.deepEqual([...order].sort(), ids(tracks).sort(), "every song stays, none added");
  tracks.forEach((track, index) => assert.ok(order.indexOf(track.id) >= index - 3, `${track.id} moves at most three places earlier`));
  // Without tempo or key nothing moves.
  const plain = tracks.map(({ id, channel }) => ({ id, channel }));
  assert.deepEqual(ids(mixFriendlyOrder(plain, { id: "seed", channel: "A" })), ids(plain));
  // Moving "x2" up would leave B next to B, so the order stays.
  const spaced = [{ id: "b1", channel: "B" }, { id: "x2", channel: "X", bpm: 120, key: "8A" }, { id: "b2", channel: "B" }];
  assert.deepEqual(ids(mixFriendlyOrder(spaced, seed)), ["b1", "x2", "b2"]);
  assert.deepEqual(mixFriendlyOrder([], seed), []);
});

test("a reload keeps each queued song's tempo and key, so Auto transitions survive it", async () => {
  const { normalizePlaybackSnapshot } = await import("../src/utils/playbackSnapshot.mjs");
  const track = (id, extra) => ({ id, title: "t", channel: "c", ...extra });
  const snapshot = normalizePlaybackSnapshot({
    youtubeVideo: track("dQw4w9WgXcQ", { bpm: 128.5, key: "8A" }),
    youtubeQueue: [track("dQw4w9WgXcQ", { bpm: 128.5, key: "8A" }), track("hTWKbfoikeg", { bpm: 999, key: "13A" }), track("Kx1BOUufNo0", { bpm: "90", key: "12B" })],
  });
  assert.deepEqual(snapshot.youtubeQueue.map(({ bpm, key }) => ({ bpm, key })), [{ bpm: 128.5, key: "8A" }, { bpm: undefined, key: undefined }, { bpm: 90, key: "12B" }]);
  assert.equal(snapshot.youtubeVideo.bpm, 128.5);
});
