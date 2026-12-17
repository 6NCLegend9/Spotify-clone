import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveReleaseMetadata } from "./resolve-release-metadata.mjs";
import { newestInternalTagVersion, validateReleaseVersion } from "./validate-release-version.mjs";
import { nextInternalVersion, staleSourceReason } from "./next-internal-version.mjs";
import { DesktopPolicy, installationEligibleForRollout } from "../src/policy.mjs";
import { compareReleaseVersions, versionOlderThan } from "../src/version.mjs";

// Exercise the actual CLI: every blocked signed release must fail CI rather
// than report success without publishing. Fixtures never build or publish an app.
const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "haykasa-release-config-"));
const fixtureSecrets = {
  CSC_LINK: "fixture-certificate-do-not-log", CSC_KEY_PASSWORD: "fixture-password-do-not-log",
  HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: "fixture-manifest-key-do-not-log-123456789",
};
try {
  const cases = [
    { name: "strict missing stable", status: 1, ready: false },
    { name: "strict missing beta", channel: "beta", status: 1, ready: false },
    { name: "automatic missing", automatic: true, event: "push", status: 1, ready: false },
    { name: "automatic missing beta", channel: "beta", automatic: true, event: "push", status: 1, ready: false },
    { name: "automatic partial", automatic: true, event: "push", values: { CSC_LINK: fixtureSecrets.CSC_LINK }, status: 1, ready: false },
    { name: "manual cannot opt out", automatic: true, event: "workflow_dispatch", status: 1, ready: false },
    { name: "strict ready", values: fixtureSecrets, status: 0, ready: true },
    { name: "automatic ready", automatic: true, event: "push", values: fixtureSecrets, status: 0, ready: true },
    { name: "padded key", automatic: true, event: "push", values: { ...fixtureSecrets, HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: ` ${fixtureSecrets.HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET}` }, status: 1, ready: false },
    { name: "automatic invalid beta", channel: "beta", automatic: true, event: "push", values: { ...fixtureSecrets, HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: "short" }, status: 1, ready: false },
    { name: "short key", values: { ...fixtureSecrets, HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: "short" }, status: 1, ready: false },
    { name: "internal without credentials", channel: "internal", status: 0, ready: true },
  ];
  for (const [index, test] of cases.entries()) {
    const output = path.join(fixtureDirectory, `output-${index}`), summary = path.join(fixtureDirectory, `summary-${index}`);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./check-release-config.mjs", import.meta.url)), ...(test.automatic ? ["--automatic"] : [])], {
      encoding: "utf8", env: { ...process.env,
        CSC_LINK: "", CSC_KEY_PASSWORD: "", HEYKASA_WINDOWS_CSC_LINK: "", HEYKASA_WINDOWS_CSC_PASSWORD: "", HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: "",
        ...test.values, GITHUB_EVENT_NAME: test.event || "workflow_dispatch", HEYKASA_DESKTOP_RELEASE_CHANNEL: test.channel || "stable", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
      },
    });
    assert.equal(result.status, test.status, test.name);
    assert.equal(fs.readFileSync(output, "utf8"), `ready=${test.ready}\n`, test.name);
    const diagnostic = result.stdout + result.stderr + fs.readFileSync(summary, "utf8");
    for (const secret of Object.values(fixtureSecrets)) assert(!diagnostic.includes(secret), `${test.name}: do not log secrets`);
    if (!test.ready) {
      assert.match(diagnostic, /Publication blocked/, test.name);
      if (test.automatic && test.event === "push") assert.match(diagnostic, /::error::/, `${test.name}: annotate the blocked release as a CI error`);
    }
  }
} finally { fs.rmSync(fixtureDirectory, { recursive: true, force: true }); }

const base = {
  eventName: "push", ref: "refs/heads/main", repository: "6NCLegend9/Spotify-clone", sha: "a".repeat(40),
  packageVersion: "1.1.0", currentManifest: { channel: "stable", latest: "1.2.8", minimum: "1.0.1" },
  tags: ["desktop-v1.2.9", "desktop-v1.2.10", "desktop-beta-v99.0.0", "desktop-internal-v100.0.0"],
};
const resolve = changes => resolveReleaseMetadata({ ...base, ...changes });
const automatic = resolve({});
assert.equal(automatic.channel, "stable");
assert.equal(automatic.version, "1.2.11", "Advance beyond both published and reserved versions using numeric ordering");
assert.equal(automatic.minimum_version, "1.0.1", "Preserve the supported minimum");
assert.equal(automatic.release_notes_url, "https://github.com/6NCLegend9/Spotify-clone/releases/tag/desktop-v1.2.11");
assert.equal(resolve({ tags: [], currentManifest: { ...base.currentManifest, latest: "1.0.0", minimum: "1.0.0" } }).version, "1.1.1", "First release advances the package baseline");
assert.equal(resolve({ tags: [], currentManifest: { ...base.currentManifest, latest: "2.0.8" } }).version, "2.0.9", "Production can be ahead of tags");
assert.equal(resolve({ tags: ["desktop-v1.2.65535"] }).version, "1.3.0", "Windows patch overflow advances the minor version");
assert.equal(resolve({ tags: ["desktop-v1.65535.65535"] }).version, "2.0.0");
assert.throws(() => resolve({ tags: ["desktop-v65535.65535.65535"] }));
for (const changes of [
  { eventName: "pull_request" }, { ref: "refs/heads/feature" }, { sha: "not-a-commit" },
  { currentManifest: null }, { currentManifest: { ...base.currentManifest, channel: "beta" } },
  { currentManifest: { ...base.currentManifest, latest: "corrupted" } },
  { currentManifest: { ...base.currentManifest, minimum: "3.0.0" } },
  { packageVersion: "1.1.0-internal" }, { tags: ["desktop-v1.2.99999999999999999999"] },
]) assert.throws(() => resolve(changes), JSON.stringify(changes));
for (const channel of ["internal", "beta", "stable"]) {
  const version = channel === "internal" ? "3.0.0-internal.1" : "3.0.0";
  const manual = resolve({ eventName: "workflow_dispatch", inputs: { channel, version, minimum_version: "1.0.0", release_notes_url: "https://example.invalid/notes" } });
  assert.equal(manual.channel, channel); assert.equal(manual.version, version);
  // Every channel auto-installs on someone's machine, so no channel may publish from a branch.
  assert.throws(() => resolve({ eventName: "workflow_dispatch", ref: "refs/heads/feature", inputs: { channel, version, release_notes_url: "https://example.invalid/notes" } }), /main/, `${channel} from a branch`);
}
for (const version of ["1.1.0", "3.0.0-beta.1", "3.0.0-internal"]) {
  assert.throws(() => resolve({ eventName: "workflow_dispatch", inputs: { channel: "internal", version } }), /-internal\./, `internal ${version}`);
}
assert.equal(newestInternalTagVersion(["desktop-internal-v1.1.0-internal.9003", "desktop-internal-v1.1.0-internal.10012", "desktop-internal-v1.1.0-internal.10002", "desktop-v9.9.9", "junk"]), "1.1.0-internal.10012", "numeric prerelease ordering");
assert.equal(newestInternalTagVersion([]), "");
const internalRun = changes => validateReleaseVersion({ channel: "internal", requested: "1.1.0-internal.10013", minimum: "1.0.0", current: "1.1.0-internal.10012", ...changes });
assert.equal(internalRun({}).requested, "1.1.0-internal.10013");
assert.equal(internalRun({ current: "" }).current, null, "first internal build has nothing to compare with");
assert.equal(internalRun({ requested: "1.2.0-internal.10", current: "1.1.0-internal.10012" }).requested, "1.2.0-internal.10", "a newer base version wins");
for (const changes of [
  { requested: "1.1.0" }, { requested: "1.1.0-internal.10012" }, { requested: "1.1.0-internal.9999" },
  { requested: "1.1.0-beta.99999" }, { minimum: "2.0.0" }, { channel: "nightly" },
]) assert.throws(() => internalRun(changes), JSON.stringify(changes));
assert.throws(() => validateReleaseVersion({ channel: "stable", requested: "2.0.0-beta.1", minimum: "1.0.0" }));
assert.equal(validateReleaseVersion({ channel: "beta", requested: "2.0.0-beta.2", minimum: "1.0.0", current: "2.0.0-beta.1" }).channel, "beta");
// The automatic internal build (desktop-internal-auto.yml) uses run+10000, raised above the newest
// existing internal tag (a hand-published build may be higher), so it always passes validation.
const nextInternal = tags => nextInternalVersion({ packageVersion: "1.1.0", runNumber: "5", tags });
assert.equal(nextInternal([]), "1.1.0-internal.10005");
assert.equal(nextInternal(["desktop-internal-v1.1.0-internal.9003", "desktop-v9.9.9", "junk"]), "1.1.0-internal.10005");
assert.equal(nextInternal(["desktop-internal-v1.1.0-internal.20000", "desktop-internal-v1.1.0-internal.10004"]), "1.1.0-internal.20001");
assert.equal(nextInternal(["desktop-internal-v1.0.0-internal.99999"]), "1.1.0-internal.10005", "an older base never raises the number");
// A higher-base internal tag would make every new build look older: stop with the fix instead.
assert.throws(() => nextInternal(["desktop-internal-v1.2.0-internal.1"]), /Bump desktop\/package\.json to at least 1\.2\.0/);
assert.throws(() => nextInternalVersion({ packageVersion: "one", runNumber: "5", tags: [] }), /not semantic/);
assert.throws(() => nextInternalVersion({ packageVersion: "1.1.0", runNumber: "", tags: [] }), /GITHUB_RUN_NUMBER/);
assert.equal(validateReleaseVersion({ channel: "internal", requested: nextInternal(["desktop-internal-v1.1.0-internal.20000"]), minimum: "1.0.0", current: "1.1.0-internal.20000" }).channel, "internal");
// Re-running Desktop CI on an older main commit must not publish it as the newest internal build.
const history = { c1: [], c2: ["c1"], c3: ["c1", "c2"] }; // commit -> its ancestors
const stale = (sourceSha, newestTagSha) => staleSourceReason({ sourceSha, newestTag: "desktop-internal-v1.1.0-internal.10002", newestTagSha,
  isAncestor: (a, b) => history[b].includes(a) });
assert.equal(stale("c3", "c2"), "", "a newer commit dispatches");
assert.match(stale("c2", "c2"), /c2 is already included in desktop-internal-v1\.1\.0-internal\.10002/, "the same commit skips");
assert.match(stale("c1", "c2"), /already included/, "an older commit skips");
assert.equal(stale("c3", ""), "", "no internal tag yet dispatches");
// The CLI against a real repository: empty stdout (skip) for an old commit, a version for a new one.
{
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "heykasa-internal-tags-"));
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  const commit = message => { git("commit", "-q", "--allow-empty", "-m", message); return git("rev-parse", "HEAD"); };
  const [oldSha, taggedSha, newSha] = [commit("a"), commit("b"), commit("c")];
  git("tag", "desktop-internal-v1.1.0-internal.10002", taggedSha);
  const cli = sourceSha => spawnSync(process.execPath, [fileURLToPath(new URL("./next-internal-version.mjs", import.meta.url))],
    { cwd: repo, encoding: "utf8", env: { ...process.env, SOURCE_SHA: sourceSha, GITHUB_RUN_NUMBER: "5" } });
  for (const sha of [oldSha, taggedSha]) {
    const run = cli(sha);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "", "an old or already-built commit prints no version");
    assert.match(run.stderr, /already included/);
  }
  assert.match(cli(newSha).stdout, /^\d+\.\d+\.\d+-internal\.10005\n$/);
  fs.rmSync(repo, { recursive: true, force: true });
}
const autoWorkflow = fs.readFileSync(new URL("../../.github/workflows/desktop-internal-auto.yml", import.meta.url), "utf8");
assert.match(autoWorkflow, /version="\$\(node desktop\/scripts\/next-internal-version\.mjs\)"/);
assert.match(autoWorkflow, /git fetch --quiet --tags origin/);
assert.match(autoWorkflow, /fetch-depth: 0/, "merge-base needs the history behind the newest internal tag");
assert.match(autoWorkflow, /if \[ -z "\$version" \]; then\n.*skipped.*\n\s+exit 0/, "an empty version skips without dispatching");
assert.match(autoWorkflow, /--ref main/);
// Only a successful Desktop CI run (unit checks and the Windows end-to-end job) of a push to main
// publishes, and the build is of exactly the commit CI tested.
assert.match(autoWorkflow, /workflow_run:\n\s+workflows:\n\s+- Desktop CI\n\s+types:\n\s+- completed\n\s+branches:\n\s+- main/);
assert.match(autoWorkflow, /github\.event\.workflow_run\.conclusion == 'success'/);
assert.match(autoWorkflow, /github\.event\.workflow_run\.event == 'push'/);
assert.match(autoWorkflow, /github\.event\.workflow_run\.head_branch == 'main'/);
assert.match(autoWorkflow, /SOURCE_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/);
assert.match(autoWorkflow, /-f source_sha="\$SOURCE_SHA"/);
assert.match(autoWorkflow, /\n  workflow_dispatch:\n/);
assert.doesNotMatch(autoWorkflow, /\n  push:/, "a push alone never publishes; Desktop CI must pass first");
const releaseWorkflow = fs.readFileSync(new URL("../../.github/workflows/desktop-release.yml", import.meta.url), "utf8");
assert.match(releaseWorkflow, /source_sha:\n\s+description:/);
assert.match(releaseWorkflow, /git merge-base --is-ancestor "\$SOURCE_SHA" origin\/main/);
assert.equal(releaseWorkflow.match(/ref: \$\{\{ needs\.prepare\.outputs\.source_sha \}\}/g)?.length, 4, "web gate, internal build, signed build and publish check out the source commit");
assert.equal(releaseWorkflow.match(/target_commitish: \$\{\{ needs\.prepare\.outputs\.source_sha \}\}/g)?.length, 2);
assert.doesNotMatch(releaseWorkflow, /target_commitish: \$\{\{ github\.sha \}\}/);
// Releases appear only once every asset is uploaded: created as drafts, published afterwards.
for (const job of ["publish-internal:", "publish-signed:"]) {
  const body = releaseWorkflow.slice(releaseWorkflow.indexOf(`  ${job}`)).split(/\n  [a-z-]+:\n/)[0];
  const draft = body.indexOf("draft: true"), publish = body.indexOf('--draft=false'), verify = body.indexOf("- name: Verify public");
  assert(draft > 0 && publish > draft && verify > publish, `${job} drafts, publishes, then verifies`);
}
// Every path that feeds a release also runs Desktop CI on push (and so gates the release).
const ciWorkflow = fs.readFileSync(new URL("../../.github/workflows/desktop-ci.yml", import.meta.url), "utf8");
const ciPush = ciWorkflow.slice(ciWorkflow.indexOf("\n  push:"), ciWorkflow.indexOf("\n  pull_request:"));
for (const releasePath of ["desktop/**", "src/generated/desktopContract.mjs", "src/app/api/desktop/**", "public/icon-256x256.png", "LICENSE",
  ".github/workflows/desktop-internal-auto.yml", ".github/workflows/desktop-release.yml"]) {
  assert(ciPush.includes(`- "${releasePath}"`), `Desktop CI push paths include ${releasePath}`);
}
assert.equal(resolve({ eventName: "workflow_dispatch", inputs: { channel: "internal", version: "1.1.0-internal.10001", minimum_version: "1.0.0" } }).tag, "desktop-internal-v1.1.0-internal.10001");
for (const inputs of [
  { channel: "unknown", version: "3.0.0" }, { channel: "stable", version: "3.0.0-beta" },
  { channel: "stable", version: "3.0.0" },
  { channel: "internal", version: "3.0.0", minimum_version: "4.0.0" },
  { channel: "beta", version: "3.0.0", release_notes_url: "https://user:password@example.invalid/notes" },
  { channel: "beta", version: "3.0.0", release_notes_url: "https://example.invalid\nversion=bad" },
]) assert.throws(() => resolve({ eventName: "workflow_dispatch", inputs }));

// Exercise the actual updater against a newly published automatic release.
// Imports are substituted so this test never downloads or installs anything.
let checkCount = 0, installs = 0, feed;
const publishedManifest = {
  channel: "stable", latest: automatic.version, minimum: automatic.minimum_version,
  published: true, signed: true, downloadUrl: "https://example.invalid/HeyKasa.exe",
  sha512: "a".repeat(86) + "==", sizeBytes: 100,
};
let manifest = publishedManifest;
const listeners = new Map(), statuses = [];
const engine = {
  on: (name, callback) => listeners.set(name, callback),
  setFeedURL: value => { feed = value; },
  checkForUpdates: async () => {
    checkCount++;
    listeners.get("update-available")({ version: manifest.latest });
    listeners.get("download-progress")({ percent: 50 });
    listeners.get("update-downloaded")({ version: manifest.latest });
  },
  quitAndInstall: () => { installs++; },
};
let updaterCode = fs.readFileSync(new URL("../src/updater.mjs", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?from ["'][^"']+["'];\r?\n/gm, "")
  .replace("export class DesktopUpdater", "globalThis.DesktopUpdater = class DesktopUpdater");
const sandbox = {
  updaterPackage: { autoUpdater: engine }, DESKTOP_API_VERSION: 1, DESKTOP_BUILD_CHANNEL: "stable",
  UPDATE_FEED_BASE_URL: "https://heykasa.vercel.app/api/desktop/update",
  UPDATE_MANIFEST_URL: "https://heykasa.vercel.app/api/desktop/manifest", UPDATE_PREFLIGHT_TIMEOUT_MS: 1000,
  UPDATE_CHECK_INTERVAL_MS: 1000, UPDATE_INITIAL_DELAY_JITTER_MS: 0, UPDATE_INITIAL_DELAY_MIN_MS: 0,
  effectiveUpdateChannel: () => "stable", installationEligibleForRollout,
  compareReleaseVersions, versionOlderThan, URL, AbortSignal, process: { env: {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
  fetch: async () => ({ ok: true, json: async () => manifest }),
};
vm.runInNewContext(updaterCode, sandbox);
const notices = [], notifications = [], rendererMessages = [];
class Notification {
  static isSupported() { return true; }
  constructor(options) { this.options = options; this.handlers = new Map(); }
  on(name, callback) { this.handlers.set(name, callback); }
  show() { notices.push(this.options); notifications.push(this); }
}
const mainSource = fs.readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");
const notificationStart = mainSource.includes("function currentUpdateStatus(")
  ? "function currentUpdateStatus(" : "function showNativeUpdateNotification(";
const notificationCode = mainSource.slice(mainSource.indexOf(notificationStart), mainSource.indexOf("function secureHandle("));
assert(notificationCode.includes("function sendUpdateStatus("));
let nativePolicyValue = { formatVersion: 1, features: {} };
const nativePolicy = new DesktopPolicy({ url: "https://example.invalid/policy", fetchImpl: async () => ({
  ok: true, json: async () => nativePolicyValue,
}) });
await nativePolicy.refresh();
let mainWindowShows = 0;
const updateHandlers = new Map();
const native = vm.createContext({
  DESKTOP_BUILD_CHANNEL: "stable",
  Notification, process: { platform: "win32" }, logger: null, policy: nativePolicy, safeMode: false, quitting: false,
  authStatus: { state: "idle" }, authAttempt: null, setAuthStatus() {}, updateTrayMenu() {},
  discord: { clearActivity: async () => {}, disconnect() {} },
  secureHandle: (channel, handler) => updateHandlers.set(channel, handler),
  resourceIconPath: () => "/isolated/icon.png", showMainWindow: () => { mainWindowShows++; }, canMessageRenderer: () => true,
  mainWindow: { webContents: { send: (...message) => rendererMessages.push(message) } },
});
const runtimePolicyCode = mainSource.slice(mainSource.indexOf("function policyFeature("), mainSource.indexOf("function effectiveCapabilities("))
  + mainSource.slice(mainSource.indexOf("function featureDisabledMessage("), mainSource.indexOf("function hideMiniPlayer("));
vm.runInContext(`let lastNativeUpdateNotificationVersion = ""; ${runtimePolicyCode}\n${notificationCode}`, native);
vm.runInContext(mainSource.slice(mainSource.indexOf('  secureHandle("heykasa:updates:status"'),
  mainSource.indexOf('  secureHandle("heykasa:startup:get"')), native);
const updater = new sandbox.DesktopUpdater({
  app: { isPackaged: true, getVersion: () => "1.2.8" },
  store: { get: () => undefined }, onStatus: state => { statuses.push(state.state); native.sendUpdateStatus(state); }, rolloutPercent: () => 100,
});
native.updater = updater;
await updater.checkNow();
assert.equal(checkCount, 1);
assert.equal(feed.url, "https://heykasa.vercel.app/api/desktop/update/stable");
assert.deepEqual(statuses, ["checking", "available", "downloading", "ready"]);
assert.equal(engine.autoDownload, true); assert.equal(engine.autoInstallOnAppQuit, true);
assert.equal(updater.getStatus().version, automatic.version);
assert.match(updater.getStatus().detail, /Restart HeyKasa/);
assert.equal(installs, 0, "Downloading never forces an immediate restart");
assert.equal(notices.length, 1, "Downloaded update triggers the Windows notification");
assert(notices[0].title.includes(automatic.version));
assert.match(notices[0].body, /restart/i);
assert.equal(rendererMessages.at(-1)[1].state, "ready", "The app receives restart-button state");
native.sendUpdateStatus(updater.getStatus());
assert.equal(notices.length, 1, "Repeated state messages do not duplicate Windows notifications");
await updateHandlers.get("heykasa:updates:install")(); assert.equal(installs, 1);

// Exercise the native producer, not just a renderer receiving an invented event.
// Keep Discord pending to prove update policy publication does not wait for it.
const oldNotice = notifications[0];
nativePolicyValue = { formatVersion: 1, features: { updater: false, discord: false } };
await nativePolicy.refresh();
let releaseDiscord;
native.discord.clearActivity = () => new Promise(resolve => { releaseDiscord = resolve; });
const applyingDisabledPolicy = native.applyPolicy(nativePolicy.snapshot());
try {
  assert.equal(rendererMessages.at(-1)[1].state, "disabled", "Policy revocation immediately retires mounted Restart actions");
} finally {
  releaseDiscord();
  await applyingDisabledPolicy;
  native.discord.clearActivity = async () => {};
}
assert.equal(updateHandlers.get("heykasa:updates:status")().state, "disabled");
await assert.rejects(updateHandlers.get("heykasa:updates:install")(), /disabled/);
assert.equal(installs, 1, "Policy revocation never reaches the installation command");
const noticeCountWhileDisabled = notices.length;
native.sendUpdateStatus({ state: "ready", version: automatic.version });
assert.equal(rendererMessages.at(-1)[1].state, "disabled", "Late status delivery must respect current runtime policy");
oldNotice.handlers.get("click")();
assert.equal(mainWindowShows, 1, "A notification click still opens the app");
assert.equal(rendererMessages.at(-1)[1].state, "disabled", "An old OS notification cannot restore disabled Restart actions");
assert.equal(notices.length, noticeCountWhileDisabled, "Disabled updates never create a new OS notification");

nativePolicyValue = { formatVersion: 1, features: {} };
await nativePolicy.refresh();
await native.applyPolicy(nativePolicy.snapshot());
assert.equal(rendererMessages.at(-1)[1].state, "ready", "Re-enabling updates republishes the actual downloaded state");
const immediateEngineCheck = engine.checkForUpdates;
let finishCheck;
engine.checkForUpdates = () => new Promise(resolve => {
  finishCheck = () => { listeners.get("update-downloaded")({ version: automatic.version }); resolve(); };
});
updater.emit({ state: "idle" });
const pendingNativeCheck = updateHandlers.get("heykasa:updates:check")();
await new Promise(setImmediate);
assert.equal(typeof finishCheck, "function", "The real updater reaches the pending download boundary");
nativePolicyValue = { formatVersion: 1, features: { updater: false } };
await nativePolicy.refresh();
await native.applyPolicy(nativePolicy.snapshot());
finishCheck();
assert.equal((await pendingNativeCheck).state, "disabled", "A delayed check reply respects current policy for older renderers too");
assert.equal(rendererMessages.at(-1)[1].state, "disabled", "The delayed download event cannot publish ready while disabled");
engine.checkForUpdates = immediateEngineCheck;
nativePolicyValue = { formatVersion: 1, features: {} };
await nativePolicy.refresh();
await native.applyPolicy(nativePolicy.snapshot());
updater.emit({ state: "ready", version: "9.0.0" });
const currentNoticeCount = notices.length;
oldNotice.handlers.get("click")();
assert.equal(rendererMessages.at(-1)[1].version, "9.0.0", "Old notification clicks read the current version, not captured data");
assert.equal(notices.length, currentNoticeCount, "Opening an old notice does not duplicate the current OS notification");
native.sendUpdateStatus({ state: "ready", version: automatic.version });
assert.equal(rendererMessages.at(-1)[1].version, "9.0.0", "Delayed status arguments cannot replace the authoritative native snapshot");

nativePolicyValue = { formatVersion: 1, maintenance: true, maintenanceMessage: "Scheduled maintenance", features: {} };
await nativePolicy.refresh();
await native.applyPolicy(nativePolicy.snapshot());
assert.equal(rendererMessages.at(-1)[1].state, "disabled");
assert.equal(rendererMessages.at(-1)[1].detail, "Scheduled maintenance", "Maintenance still controls effective status");
nativePolicyValue = { formatVersion: 1, features: {} };
await nativePolicy.refresh();
native.safeMode = true;
await native.applyPolicy(nativePolicy.snapshot());
assert.equal(rendererMessages.at(-1)[1].state, "disabled");
assert.match(rendererMessages.at(-1)[1].detail, /safe mode/);
native.safeMode = false;
await native.applyPolicy(nativePolicy.snapshot());
assert.equal(rendererMessages.at(-1)[1].version, "9.0.0");
native.canMessageRenderer = () => false;
const messagesBeforeMissingRenderer = rendererMessages.length;
oldNotice.handlers.get("click")();
assert.equal(rendererMessages.length, messagesBeforeMissingRenderer, "A closed renderer receives no update message");
native.canMessageRenderer = () => true;
native.quitting = true;
native.sendUpdateStatus();
oldNotice.handlers.get("click")();
assert.equal(rendererMessages.length, messagesBeforeMissingRenderer, "Retired callbacks cannot message during shutdown");
nativePolicy.dispose();
updater.dispose();
console.log("PASS: native update policy publication, current notification snapshots, late callbacks, re-enable, maintenance, safe mode and renderer lifetime");

// A missing installation ID is outside a 25% rollout (bucket 99).
for (const test of [
  { name: "manual update opts into staged release", manual: true, percent: 25, state: "ready", checks: 1 },
  { name: "automatic update retains staged rollout", percent: 25, state: "deferred", checks: 0 },
  { name: "zero rollout remains paused for manual checks", manual: true, percent: 0, state: "deferred", checks: 0 },
  { name: "equal version is current outside rollout", installed: automatic.version, percent: 25, state: "up-to-date", checks: 0 },
  { name: "older release cannot replace newer installation", installed: "99.0.0", percent: 25, state: "up-to-date", checks: 0 },
  { name: "manual stable upgrade from prerelease", installed: `${automatic.version}-beta.1`, manual: true, percent: 25, state: "ready", checks: 1 },
  { name: "manual update cannot bypass signature", manual: true, percent: 25, manifest: { signed: false }, state: "disabled", checks: 0 },
  { name: "manual update cannot bypass integrity", manual: true, percent: 25, manifest: { sha512: "invalid" }, state: "error", checks: 0 },
  { name: "manual update cannot invent a release", manual: true, percent: 25, manifest: { published: false }, state: "disabled", checks: 0 },
  { name: "required minimum keeps existing rollout exception", installed: "1.0.0", percent: 0, state: "ready", checks: 1 },
  { name: "automatic updates can remain disabled", autoUpdate: false, percent: 100, state: "disabled", checks: 0 },
  { name: "explicit check works with automatic updates disabled", autoUpdate: false, manual: true, percent: 25, state: "ready", checks: 1 },
]) {
  manifest = { ...publishedManifest, ...test.manifest };
  const before = checkCount;
  const candidate = new sandbox.DesktopUpdater({
    app: { isPackaged: true, getVersion: () => test.installed || "1.2.8" },
    store: { get: key => key === "autoUpdate" ? test.autoUpdate : undefined },
    rolloutPercent: () => test.percent,
  });
  const state = await candidate.checkNow({ manual: test.manual === true });
  assert.equal(state.state, test.state, test.name);
  assert.equal(checkCount - before, test.checks, `${test.name}: native download checks`);
  if (test.checks) assert.equal(state.version, manifest.latest, `${test.name}: exact newer release version`);
  candidate.dispose();
}
// A user check arriving during an automatic preflight must retain manual intent.
for (const percent of [25, 0]) {
  manifest = { ...publishedManifest };
  let releaseManifest;
  const previousFetch = sandbox.fetch;
  sandbox.fetch = () => new Promise(resolve => { releaseManifest = () => resolve({ ok: true, json: async () => manifest }); });
  const candidate = new sandbox.DesktopUpdater({
    app: { isPackaged: true, getVersion: () => "1.2.8" },
    store: { get: () => undefined }, rolloutPercent: () => percent,
  });
  const before = checkCount;
  const background = candidate.checkNow();
  await Promise.resolve();
  const manual = candidate.checkNow({ manual: true });
  assert.equal(background, manual, "Concurrent checks share one preflight");
  releaseManifest();
  const result = await manual;
  assert.equal(result.state, percent > 0 ? "ready" : "deferred", "A pending background check preserves the explicit user request without bypassing a paused rollout");
  assert.equal(checkCount - before, percent > 0 ? 1 : 0);
  candidate.dispose(); sandbox.fetch = previousFetch;
}
{
  manifest = { ...publishedManifest };
  const candidate = new sandbox.DesktopUpdater({
    app: { isPackaged: true, getVersion: () => "1.2.8" },
    store: { get: key => key === "autoUpdate" ? false : undefined }, rolloutPercent: () => 25,
  });
  const background = candidate.checkNow();
  const manual = candidate.checkNow({ manual: true });
  assert.equal(background, manual);
  assert.equal((await manual).state, "ready", "Immediate manual request is honored even when scheduled checks are disabled");
  candidate.dispose();
}
console.log("PASS: signing readiness, blocked signed releases fail CI, secret redaction, automatic stable versioning, preserved internal/manual channels, updater discovery/download/restart states and Windows notification");
console.log("PASS: manual and automatic rollout, paused releases, current/newer/prerelease versions and preserved signature/integrity gates");

const { verifiedManifest } = await import("./check-release-delivery.mjs");
manifest = verifiedManifest;
const delivered = new sandbox.DesktopUpdater({
  app: { isPackaged: true, getVersion: () => "1.0.0" },
  store: { get: () => undefined }, rolloutPercent: () => 100,
});
const previousInstalls = installs;
const deliveredStatus = await delivered.checkNow({ manual: true });
assert.equal(deliveredStatus.state, "ready");
assert.equal(deliveredStatus.version, verifiedManifest.latest);
assert.equal(installs, previousInstalls, "Discovery/download do not force a restart");
await delivered.installReadyUpdate();
assert.equal(installs, previousInstalls + 1, "Explicit restart reaches the native installation command");
delivered.dispose();
{
  // The manifest request goes through the fetch main.mjs injects (Electron's net.fetch: system proxy
  // and certificate store), not the global fetch.
  const requested = [];
  const globalFetch = sandbox.fetch;
  sandbox.fetch = () => { throw new Error("global fetch must not be used when fetchImpl is given"); };
  const injected = new sandbox.DesktopUpdater({
    app: { isPackaged: true, getVersion: () => "1.0.0" }, store: { get: () => undefined }, rolloutPercent: () => 100,
    fetchImpl: async (url, options) => { requested.push([url, options.cache]); return { ok: true, json: async () => verifiedManifest }; },
  });
  assert.equal((await injected.checkNow({ manual: true })).state, "ready");
  assert.deepEqual(requested, [["https://heykasa.vercel.app/api/desktop/manifest?channel=stable", "no-store"]]);
  injected.dispose();
  sandbox.fetch = globalFetch;
  assert.match(mainSource, /new DesktopUpdater\(\{[\s\S]*?fetchImpl: \(url, options\) => net\.fetch\(url, options\),[\s\S]*?\}\);/);
  const updaterSource = fs.readFileSync(new URL("../src/updater.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(updaterSource, /process\.env\.HEYKASA_DESKTOP_(UPDATE|MANIFEST)_URL/, "unpackaged builds never check, so the dev URL overrides stay removed");
}
console.log("PASS: produced fixture bundle reaches native ready/version and explicit install command; no real Windows installation performed");
