import assert from "node:assert/strict";
import test from "node:test";
import { sineWav, waitFor } from "./helpers.mjs";

test("sineWav writes a valid mono 16-bit PCM WAV of the asked length", () => {
  const wav = sineWav({ seconds: 2, sampleRate: 8000 });
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 8000);
  assert.equal(wav.readUInt32LE(28), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 2 * 8000 * 2);
  const peak = Math.max(...Array.from({ length: 200 }, (_, index) => Math.abs(wav.readInt16LE(44 + index * 2))));
  assert(peak > 1000 && peak <= 3000, "audible but quiet tone");
});

test("waitFor returns the first truthy value", async () => {
  let calls = 0;
  assert.equal(await waitFor("third call", () => (++calls >= 3 ? "done" : null), { interval: 1 }), "done");
  assert.equal(calls, 3);
});

test("waitFor keeps polling through thrown errors", async () => {
  let calls = 0;
  const value = await waitFor("recover", () => { if (++calls < 2) throw new Error("not yet"); return 7; }, { interval: 1 });
  assert.equal(value, 7);
});

test("waitFor times out naming the label and last value", async () => {
  await assert.rejects(
    waitFor("never", () => 0, { timeout: 30, interval: 5 }),
    /waiting for never\. Last value: 0/,
  );
});

test("waitFor stops at once when abortIf reports a failure", async () => {
  let calls = 0;
  const started = Date.now();
  await assert.rejects(
    waitFor("server", () => { calls++; return false; }, { timeout: 10_000, interval: 1, abortIf: () => (calls >= 2 ? "exited with 1" : "") }),
    /Stopped waiting for server: exited with 1/,
  );
  assert.equal(calls, 2);
  assert(Date.now() - started < 5_000);
});
