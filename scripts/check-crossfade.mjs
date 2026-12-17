import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_CROSSFADE_SECONDS,
  canOverlapPlayback,
  crossfadeGains,
  effectiveCrossfadeSeconds,
  normalizeCrossfadeSeconds,
} from "../src/utils/crossfade.mjs";
import { migrateLegacySettings } from "../src/utils/settingsMigration.mjs";

test("crossfade length is off by default, rounded to half seconds and capped", () => {
  assert.equal(normalizeCrossfadeSeconds(undefined), 0);
  assert.equal(normalizeCrossfadeSeconds(-3), 0);
  assert.equal(normalizeCrossfadeSeconds("x"), 0);
  assert.equal(normalizeCrossfadeSeconds(3.3), 3.5);
  assert.equal(normalizeCrossfadeSeconds(30), MAX_CROSSFADE_SECONDS);
});

test("equal-power curves keep loudness steady and end on the next song", () => {
  for (let step = 0; step <= 20; step += 1) {
    const { outgoing, incoming } = crossfadeGains(step / 20);
    assert.ok(Math.abs(outgoing ** 2 + incoming ** 2 - 1) < 1e-9);
  }
  assert.deepEqual(crossfadeGains(0), { outgoing: 1, incoming: 0 });
  const end = crossfadeGains(1);
  assert.ok(end.outgoing < 1e-9 && end.incoming === 1);
  assert.deepEqual(crossfadeGains(-1), crossfadeGains(0));
});

test("only desktop-class browsers overlap two songs", () => {
  assert.equal(canOverlapPlayback({ coarsePointer: false, finePointer: true }), true);
  assert.equal(canOverlapPlayback({ coarsePointer: true, finePointer: true }), true, "touch laptop with a mouse");
  assert.equal(canOverlapPlayback({ coarsePointer: true, finePointer: false }), false, "phone browser");
  assert.equal(canOverlapPlayback({ dataSaver: true }), false);
  assert.equal(canOverlapPlayback({ nativeProvider: true }), false);
  assert.equal(effectiveCrossfadeSeconds(4, { coarsePointer: true, finePointer: false }), 0);
  assert.equal(effectiveCrossfadeSeconds(4, {}), 4);
});

test("the crossfade setting survives settings migration", () => {
  assert.equal(migrateLegacySettings({ crossfadeSeconds: 4 }).crossfadeSeconds, 4);
});
