import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { effectiveUpdateChannel, preferredUpdateChannel, storedUpdateChannelOnStart } from "../src/updateChannel.mjs";
import { compareReleaseVersions, versionOlderThan } from "../src/version.mjs";

const internal = { isPackaged: true, buildChannel: "internal" };
const stable = { isPackaged: true, buildChannel: "stable" };
// Unsigned internal builds follow the internal feed while no signed stable release exists.
assert.equal(effectiveUpdateChannel("stable", internal), "internal");
assert.equal(effectiveUpdateChannel(undefined, internal), "internal");
assert.equal(effectiveUpdateChannel("internal", internal), "internal");
// Once one is published, a Stable choice moves to it; an explicit Internal choice stays.
assert.equal(effectiveUpdateChannel("stable", { ...internal, stableSignedPublished: true }), "stable");
assert.equal(effectiveUpdateChannel(undefined, { ...internal, stableSignedPublished: true }), "stable");
assert.equal(effectiveUpdateChannel("internal", { ...internal, stableSignedPublished: true }), "internal");
// A stored "beta" on an unsigned internal build would never get an update it can install.
assert.equal(effectiveUpdateChannel("beta", internal), "internal");
assert.equal(effectiveUpdateChannel("BETA", { ...internal, stableSignedPublished: true }), "internal");
// Signed builds never move to the unsigned feed.
assert.equal(effectiveUpdateChannel("stable", stable), "stable");
assert.equal(effectiveUpdateChannel("internal", stable), "stable");
assert.equal(effectiveUpdateChannel("beta", stable), "beta");
// Development builds keep the stored choice.
assert.equal(effectiveUpdateChannel("stable", { isPackaged: false, buildChannel: "internal" }), "stable");
assert.equal(effectiveUpdateChannel("beta", { isPackaged: false, buildChannel: "internal" }), "beta");
// Settings shows the choice, not the feed in use.
assert.equal(preferredUpdateChannel("stable", internal), "stable");
assert.equal(preferredUpdateChannel("beta", internal), "internal");
// Earlier internal builds stored "internal" for everyone; only a choice made in Settings keeps it.
assert.equal(storedUpdateChannelOnStart("internal", internal), "stable");
assert.equal(storedUpdateChannelOnStart("internal", { ...internal, chosen: true }), "internal");
assert.equal(storedUpdateChannelOnStart("beta", internal), "stable", "beta → internal (never chosen as such) → stable");
assert.equal(storedUpdateChannelOnStart("beta", { ...internal, chosen: true }), "internal");
assert.equal(storedUpdateChannelOnStart("internal", stable), "stable");
assert.equal(storedUpdateChannelOnStart("internal", { isPackaged: false, buildChannel: "internal" }), "internal");
const main = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
assert.match(main, /store\.set\(key, channel\);\n\s+store\.set\("updateChannelChosen", true\);/, "picking a channel in Settings records the choice");
assert.match(main, /chosen: store\.get\("updateChannelChosen"\) === true/);

// The actual updater on an unsigned internal build: which feed it follows for each stable manifest.
const signedStable = { channel: "stable", latest: "1.2.0", minimum: "1.0.0", published: true, signed: true,
  downloadUrl: "https://example.invalid/HeyKasa.exe", sha512: "a".repeat(86) + "==", sizeBytes: 100 };
const internalBuild = { channel: "internal", latest: "1.1.0-internal.10010", minimum: "1.0.0", published: true, signed: false,
  downloadUrl: "https://example.invalid/HeyKasa-internal.exe", sha512: "b".repeat(86) + "==", sizeBytes: 100 };
let feed, stableManifest;
const engine = { on() {}, setFeedURL: value => { feed = value.url; }, checkForUpdates: async () => ({ isUpdateAvailable: true }) };
const code = fs.readFileSync(new URL("../src/updater.mjs", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?from ["'][^"']+["'];\r?\n/gm, "")
  .replace("export class DesktopUpdater", "globalThis.DesktopUpdater = class DesktopUpdater");
const sandbox = {
  updaterPackage: { autoUpdater: engine }, DESKTOP_API_VERSION: 1, DESKTOP_BUILD_CHANNEL: "internal",
  UPDATE_FEED_BASE_URL: "https://heykasa.vercel.app/api/desktop/update",
  UPDATE_MANIFEST_URL: "https://heykasa.vercel.app/api/desktop/manifest", UPDATE_PREFLIGHT_TIMEOUT_MS: 1000,
  UPDATE_CHECK_INTERVAL_MS: 1000, UPDATE_INITIAL_DELAY_JITTER_MS: 0, UPDATE_INITIAL_DELAY_MIN_MS: 0,
  effectiveUpdateChannel, installationEligibleForRollout: () => true,
  compareReleaseVersions, versionOlderThan, URL, AbortSignal, process: { env: {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
};
vm.runInNewContext(code, sandbox);
const feedFor = async (stored, manifest, installed = "1.1.0-internal.10005") => {
  stableManifest = manifest;
  const requested = [];
  const updater = new sandbox.DesktopUpdater({
    app: { isPackaged: true, getVersion: () => installed },
    store: { get: key => (key === "updateChannel" ? stored : undefined) }, rolloutPercent: () => 100,
    fetchImpl: async url => {
      const channel = new URL(url).searchParams.get("channel");
      requested.push(channel);
      if (channel === "stable" && stableManifest instanceof Error) throw stableManifest;
      return { ok: true, json: async () => (channel === "stable" ? stableManifest : internalBuild) };
    },
  });
  feed = "";
  await updater.checkNow({ manual: true });
  updater.dispose();
  return { feed: feed.split("/").at(-1), requested };
};
const unpublished = { ...signedStable, published: false, downloadUrl: "", signed: false };
assert.deepEqual(await feedFor("stable", unpublished), { feed: "internal", requested: ["stable", "internal"] }, "no stable release yet: internal");
assert.equal((await feedFor("stable", { ...signedStable, signed: false })).feed, "internal", "an unsigned stable claim is not enough");
assert.equal((await feedFor("stable", new Error("offline"))).feed, "internal", "stable manifest unreachable: internal for now");
assert.equal((await feedFor("stable", { ...signedStable, latest: "1.0.9" })).feed, "internal", "an older stable release would strand the install");
assert.deepEqual(await feedFor("stable", signedStable), { feed: "stable", requested: ["stable", "stable"] }, "signed stable published: moves to stable");
assert.deepEqual(await feedFor("internal", signedStable), { feed: "internal", requested: ["internal"] }, "an explicit Internal choice stays");
// The website hides the Beta choice on internal builds and explains the Stable choice there (DesktopAppCard.jsx).
const card = fs.readFileSync(new URL("../../src/components/DesktopAppCard.jsx", import.meta.url), "utf8");
assert.match(card, /\{desktopInfo\?\.buildChannel !== "internal" \? <option value="beta">Beta<\/option> : null\}/);
assert.match(card, /desktopInfo\?\.buildChannel === "internal" && updateChannel === "stable"/);
console.log("PASS: unsigned internal builds follow internal until a signed stable release newer than them is published, then Stable; signed builds never follow internal; internal builds never wait on beta");
