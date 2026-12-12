import assert from "node:assert/strict";
import { effectiveUpdateChannel } from "../src/updateChannel.mjs";

const internal = { isPackaged: true, buildChannel: "internal" };
const stable = { isPackaged: true, buildChannel: "stable" };
// Unsigned internal builds follow the internal feed, including upgrades from 1.0.0.
assert.equal(effectiveUpdateChannel("stable", internal), "internal");
assert.equal(effectiveUpdateChannel(undefined, internal), "internal");
assert.equal(effectiveUpdateChannel("internal", internal), "internal");
assert.equal(effectiveUpdateChannel("beta", internal), "beta");
// Signed builds never move to the unsigned feed.
assert.equal(effectiveUpdateChannel("stable", stable), "stable");
assert.equal(effectiveUpdateChannel("internal", stable), "stable");
assert.equal(effectiveUpdateChannel("beta", stable), "beta");
// Development builds keep the stored choice.
assert.equal(effectiveUpdateChannel("stable", { isPackaged: false, buildChannel: "internal" }), "stable");
console.log("PASS: unsigned internal builds follow the internal update feed; signed builds never do");
