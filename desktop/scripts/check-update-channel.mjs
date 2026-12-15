import assert from "node:assert/strict";
import fs from "node:fs";
import { effectiveUpdateChannel } from "../src/updateChannel.mjs";

const internal = { isPackaged: true, buildChannel: "internal" };
const stable = { isPackaged: true, buildChannel: "stable" };
// Unsigned internal builds follow the internal feed, including upgrades from 1.0.0.
assert.equal(effectiveUpdateChannel("stable", internal), "internal");
assert.equal(effectiveUpdateChannel(undefined, internal), "internal");
assert.equal(effectiveUpdateChannel("internal", internal), "internal");
// A stored "beta" on an unsigned internal build would never get an update it can install.
assert.equal(effectiveUpdateChannel("beta", internal), "internal");
assert.equal(effectiveUpdateChannel("BETA", internal), "internal");
// Signed builds never move to the unsigned feed.
assert.equal(effectiveUpdateChannel("stable", stable), "stable");
assert.equal(effectiveUpdateChannel("internal", stable), "stable");
assert.equal(effectiveUpdateChannel("beta", stable), "beta");
// Development builds keep the stored choice.
assert.equal(effectiveUpdateChannel("stable", { isPackaged: false, buildChannel: "internal" }), "stable");
assert.equal(effectiveUpdateChannel("beta", { isPackaged: false, buildChannel: "internal" }), "beta");
// The website hides the Beta choice on internal builds (DesktopAppCard.jsx).
const card = fs.readFileSync(new URL("../../src/components/DesktopAppCard.jsx", import.meta.url), "utf8");
assert.match(card, /\{desktopInfo\?\.buildChannel !== "internal" \? <option value="beta">Beta<\/option> : null\}/);
console.log("PASS: unsigned internal builds follow the internal update feed; signed builds never do; internal builds never wait on beta");
