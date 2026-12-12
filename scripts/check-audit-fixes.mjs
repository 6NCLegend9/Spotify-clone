import assert from "node:assert/strict";
import test from "node:test";
import { nowPlayingUpdate } from "../src/utils/androidNowPlaying.mjs";

const playing = { positionMs: 0, playing: true, buffering: false, at: 0 };

test("normal playback with 5-second position saves sends nothing", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, positionMs: 5000, moved: true, sinceMoveMs: 0, now: 5000 }), null);
  assert.equal(nowPlayingUpdate({ sent: playing, moved: false, sinceMoveMs: 5500, now: 10500 }), null);
});

test("a seek is reported once", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, positionMs: 60000, moved: true, sinceMoveMs: 0, now: 5000 }), "ready");
  const paused = { ...playing, playing: false, positionMs: 30000 };
  assert.equal(nowPlayingUpdate({ sent: paused, positionMs: 90000, moved: true, sinceMoveMs: 0, now: 40000 }), "ready");
});

test("a stall shows buffering, and the next movement shows ready", () => {
  assert.equal(nowPlayingUpdate({ sent: playing, moved: false, sinceMoveMs: 9000, now: 9000 }), "buffering");
  const buffering = { ...playing, buffering: true };
  assert.equal(nowPlayingUpdate({ sent: buffering, moved: false, sinceMoveMs: 20000, now: 20000 }), null);
  assert.equal(nowPlayingUpdate({ sent: buffering, positionMs: 5000, moved: true, sinceMoveMs: 0, now: 21000 }), "ready");
});

test("a paused track never shows buffering", () => {
  assert.equal(nowPlayingUpdate({ sent: { ...playing, playing: false }, moved: false, sinceMoveMs: 60000, now: 60000 }), null);
});

test("the Arcade allow-list never reaches browser code", async () => {
  const { readFile } = await import("node:fs/promises");
  const { execSync } = await import("node:child_process");
  const importers = execSync("grep -rl 'arcadeAccess' src", { encoding: "utf8" }).trim().split("\n").sort();
  assert.deepEqual(importers, ["src/app/arcade/layout.js", "src/utils/authOptions.js"],
    "Only server files may import the list; client code reads session.user.arcade");
  for (const file of importers) {
    assert.doesNotMatch(await readFile(file, "utf8"), /^["']use client["']/m, `${file} must stay server-only`);
  }
});
