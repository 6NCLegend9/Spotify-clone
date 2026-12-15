// Actual bundle CLI, trust verifier and manifest route with isolated files/HTTP.
// The installer bytes are a fixture; this does not prove Windows signing/install.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { desktopAppDownloadUrl, DESKTOP_INSTALLER_PUBLIC_NAME, DESKTOP_INSTALLER_LEGACY_NAME } from "../../src/utils/desktopInstaller.mjs";
import { compareDesktopReleaseVersions, desktopGithubReleaseDownloadUrl, isSafeDesktopReleaseFile, normalizeDesktopReleaseChannel, selectDesktopGithubRelease, DESKTOP_RELEASES_API_URL } from "../../src/utils/desktopRelease.mjs";
import { compareReleaseVersions } from "../src/version.mjs";
import { fetchVerifiedDesktopGithubRelease, githubFetch, verifyDesktopReleaseEnvelope } from "../../src/utils/desktopReleaseTrust.mjs";
import { desktopRolloutPercent } from "../../src/utils/desktopRollout.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "haykasa-delivery-"));
const dist = path.join(directory, "desktop/dist");
const version = "1.2.3", installer = `HeyKasa-Setup-${version}-x64.exe`;
const fixtureKey = "fixture-manifest-authentication-key-only";
const bytes = Buffer.from("Isolated QA bytes; not an executable or signed Windows installer.");
const hash = crypto.createHash("sha512").update(bytes).digest("base64");
const tag = `desktop-v${version}`;
const baseUrl = `https://github.com/6NCLegend9/Spotify-clone/releases/download/${tag}/`;
const metadata = `version: ${version}\nfiles:\n  - url: ${installer}\n    sha512: ${hash}\n    size: ${bytes.length}\npath: ${installer}\nsha512: ${hash}\n`;
let verifiedManifest;
try {
  for (const relative of [
    "desktop/scripts/prepare-github-release.mjs", "src/utils/desktopRelease.mjs",
    "src/utils/desktopReleaseTrust.mjs", "src/utils/desktopInstaller.mjs",
  ]) {
    const destination = path.join(directory, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, relative), destination);
  }
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(directory, "desktop/package.json"), JSON.stringify({ version, heykasaReleaseChannel: "stable" }));
  fs.writeFileSync(path.join(dist, installer), bytes);
  fs.writeFileSync(path.join(dist, `${installer}.blockmap`), "isolated fixture");
  fs.writeFileSync(path.join(dist, "latest.yml"), metadata);
  const prepare = () => spawnSync(process.execPath, [path.join(directory, "desktop/scripts/prepare-github-release.mjs")], {
    encoding: "utf8", env: { ...process.env,
      HEYKASA_DESKTOP_RELEASE_CHANNEL: "stable", HEYKASA_DESKTOP_MINIMUM_VERSION: "1.0.0",
      HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET: fixtureKey,
      HEYKASA_DESKTOP_RELEASE_NOTES_URL: "https://example.invalid/release-notes",
      GITHUB_OUTPUT: path.join(directory, "output"),
    },
  });
  const prepared = prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  assert(!prepared.stdout.includes(fixtureKey), "Bundle CLI never logs the manifest key");
  const envelope = JSON.parse(fs.readFileSync(path.join(dist, "release-manifest.json"), "utf8"));
  const assets = [installer, `${installer}.blockmap`, "latest.yml", "release-manifest.json"].map(name => ({ name }));
  let release = { draft: false, prerelease: false, tag_name: tag, assets };
  let releases = null; // when set, the whole GitHub list; otherwise just [release]
  let servedEnvelope = envelope;
  let previewDownload = null;
  const requests = [];
  const fetchImpl = async value => {
    const url = String(value); requests.push(url);
    if (url === DESKTOP_RELEASES_API_URL) return Response.json(releases || [release]);
    if (url === `${baseUrl}release-manifest.json`) return Response.json(servedEnvelope);
    if (url === `${baseUrl}latest.yml`) return new Response(metadata);
    throw new Error("Unexpected outbound request in isolated delivery fixture");
  };
  const trust = channel => fetchVerifiedDesktopGithubRelease(channel, { fetchImpl, manifestSecret: fixtureKey });
  const verified = await trust("stable");
  assert.equal(verified.payload.latest, version);
  assert.equal(verified.payload.sha512, hash);
  assert.equal(verified.payload.sizeBytes, bytes.length);

  const code = fs.readFileSync(path.join(root, "src/app/api/desktop/manifest/route.js"), "utf8")
    .replace(/^import[\s\S]*?from ["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");
  const route = vm.createContext({
    Response, URL, console: { error() {} }, process: { env: {} },
    fetchManualDesktopDownload: async () => null, fetchLatestDesktopPreview: async () => previewDownload, CURRENT_DESKTOP_API_VERSION: 1,
    desktopAppDownloadUrl, normalizeDesktopReleaseChannel, desktopRolloutPercent,
    fetchVerifiedDesktopGithubRelease: trust, verifyDesktopReleaseEnvelope, githubFetch,
  });
  vm.runInContext(`${code}\nglobalThis.getManifest = GET;`, route);
  const getManifest = async () => (await route.getManifest(new Request("https://example.invalid/api/desktop/manifest?channel=stable"))).json();
  verifiedManifest = await getManifest();
  assert.equal(verifiedManifest.latest, version);
  assert.equal(verifiedManifest.published, true, "A complete verified GitHub fixture becomes published naturally");
  assert.equal(verifiedManifest.signed, true, "Manifest retains its authenticated signed-release claim");
  assert.equal(verifiedManifest.downloadUrl, `${baseUrl}${installer}`);
  assert.equal(verifiedManifest.sha512, hash);

  const feedCode = fs.readFileSync(path.join(root, "src/app/api/desktop/update/[channel]/[file]/route.js"), "utf8")
    .replace(/^import[\s\S]*?from ["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");
  const feed = vm.createContext({
    Response, console: { error() {} }, DESKTOP_INSTALLER_PUBLIC_NAME, DESKTOP_INSTALLER_LEGACY_NAME,
    desktopGithubReleaseDownloadUrl, isSafeDesktopReleaseFile,
    normalizeDesktopReleaseChannel, fetchVerifiedDesktopGithubRelease: trust, githubFetch,
  });
  vm.runInContext(`${feedCode}\nglobalThis.getFeed = GET;`, feed);
  const getFeed = file => feed.getFeed(null, { params: Promise.resolve({ channel: "stable", file }) });
  for (const [file, target] of [["latest.yml", "latest.yml"], [installer, installer], [`${installer}.blockmap`, `${installer}.blockmap`], [DESKTOP_INSTALLER_PUBLIC_NAME, installer], [DESKTOP_INSTALLER_LEGACY_NAME, installer]]) {
    const response = await getFeed(file);
    assert.equal(response.status, 307, file);
    assert.equal(response.headers.get("location"), `${baseUrl}${target}`, `${file}: same verified version`);
  }
  assert.equal((await getFeed("../../other.exe")).status, 404);

  release = { ...release, assets: assets.filter(asset => asset.name !== "latest.yml") };
  assert.equal((await getManifest()).published, false, "An incomplete release is not advertised as installable");
  assert.equal((await getFeed("latest.yml")).status, 404);
  release = { ...release, assets };
  servedEnvelope = { ...envelope, signature: "x".repeat(43) };
  const rejected = await getManifest();
  assert.equal(rejected.published, false);
  assert.equal(rejected.signed, false, "An invalid manifest signature cannot become a signed release");
  assert.equal(rejected.manualDownload, null, "No preview or legacy build: nothing is offered");
  previewDownload = { downloadUrl: "/api/desktop/download", installerUrl: "https://github.com/x/releases/download/desktop-internal-v1.1.0-internal.7/HeyKasa-Setup-1.1.0-internal.7-x64.exe",
    version: "1.1.0-internal.7", sizeBytes: 123, source: "github-internal", signatureVerified: false, preview: true };
  const withPreview = await getManifest();
  assert.equal(withPreview.published, false, "An unsigned preview never becomes the signed stable release");
  assert.equal(withPreview.signed, false);
  assert.equal(withPreview.manualDownload.preview, true, "Unsigned preview is offered as the website download");
  assert.equal(withPreview.manualDownload.version, "1.1.0-internal.7");
  assert.equal("installerUrl" in withPreview.manualDownload, false, "Public manifest hides the raw installer URL");
  previewDownload = null;
  assert.equal((await getFeed(installer)).status, 404, "Untrusted metadata cannot redirect to an installer");
  assert(requests.every(url => url === DESKTOP_RELEASES_API_URL || url.startsWith(baseUrl)));

  // A newer release whose assets are still uploading (or failed) is skipped: the newest
  // complete verified release is served instead of nothing.
  const newerTag = "desktop-v1.2.4", newerInstaller = "HeyKasa-Setup-1.2.4-x64.exe";
  const newerAssets = [newerInstaller, `${newerInstaller}.blockmap`, "latest.yml", "release-manifest.json"].map(name => ({ name, state: "uploaded" }));
  const newer = { draft: false, prerelease: false, tag_name: newerTag, assets: newerAssets };
  servedEnvelope = envelope;
  for (const [label, incomplete] of [
    ["installer missing", { ...newer, assets: newerAssets.filter(asset => asset.name !== newerInstaller) }],
    ["manifest still uploading", { ...newer, assets: newerAssets.map(asset => asset.name === "release-manifest.json" ? { ...asset, state: "open" } : asset) }],
  ]) {
    releases = [incomplete, release];
    assert.equal((await trust("stable")).bundle.tag, tag, `${label}: falls back to the previous verified release`);
    assert.equal((await getFeed("latest.yml")).headers.get("location"), `${baseUrl}latest.yml`, `${label}: updates keep working`);
  }
  // A complete newer release that does not verify fails closed; it never falls back silently.
  releases = [newer, release];
  await assert.rejects(trust("stable"), /Unexpected outbound request|does not match/, "tampered newest release fails closed");
  assert.equal((await getFeed("latest.yml")).status, 404, "tampered newest release serves no update");
  releases = null;

  for (const test of [
    { name: "mismatched YAML version", text: metadata.replace(`version: ${version}`, "version: 99.0.0") },
    { name: "mismatched YAML installer", text: metadata.replace(`path: ${installer}`, "path: other.exe") },
    { name: "mismatched YAML hash", text: metadata.replaceAll(hash, "a".repeat(86) + "==") },
    { name: "mismatched YAML size", text: metadata.replace(`size: ${bytes.length}`, `size: ${bytes.length + 1}`) },
    { name: "empty installer", text: metadata.replaceAll(hash, crypto.createHash("sha512").update("").digest("base64")).replace(`size: ${bytes.length}`, "size: 0"), empty: true },
  ]) {
    fs.rmSync(path.join(dist, "release-manifest.json"), { force: true });
    fs.writeFileSync(path.join(dist, "latest.yml"), test.text);
    fs.writeFileSync(path.join(dist, installer), test.empty ? "" : bytes);
    const result = prepare();
    assert.notEqual(result.status, 0, `${test.name}: fail before publishing an unusable bundle`);
    assert.equal(fs.existsSync(path.join(dist, "release-manifest.json")), false, test.name);
    assert(!(result.stdout + result.stderr).includes(fixtureKey), test.name);
  }
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
{
  // Download button: a GitHub failure (rate limit) gives a short 503 to retry, never the old 1.0.0
  // installer; the optional GITHUB_TOKEN goes to api.github.com only.
  const code = fs.readFileSync(path.join(root, "src/app/api/desktop/download/route.js"), "utf8")
    .replace(/^import[\s\S]*?from ["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");
  assert.doesNotMatch(code, /fetchManualDesktopDownload|legacy/i, "no legacy installer fallback");
  const sent = [];
  let stable = async () => { throw new Error("GitHub desktop releases returned 403."); };
  let preview = async () => { throw new Error("GitHub desktop releases returned 403."); };
  const env = {};
  const download = vm.createContext({
    Response, URL, console: { error() {} }, process: { env }, githubFetch,
    fetchVerifiedDesktopGithubRelease: (channel, options) => stable(channel, options),
    fetchLatestDesktopPreview: verify => preview(verify),
  });
  vm.runInContext(`${code}\nglobalThis.routeGet = GET; globalThis.routeHead = HEAD;`, download);
  const busy = await download.routeGet();
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "180");
  assert.equal(busy.headers.get("cache-control"), "no-store");
  assert.match((await busy.json()).message, /Try again in a few minutes/);
  assert.equal((await download.routeHead()).status, 503);
  // Nothing published and GitHub answered: still a plain 404.
  stable = async () => null; preview = async () => null;
  assert.equal((await download.routeGet()).status, 404);
  // No signed stable release (GitHub answered): the newest verified unsigned preview is served.
  preview = async () => ({ installerUrl: "https://github.com/x/releases/download/desktop-internal-v1.1.0-internal.10001/HeyKasa-Setup-1.1.0-internal.10001-x64.exe" });
  env.HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET = "fixture-manifest-authentication-key-only";
  const redirected = await download.routeGet();
  assert.equal(redirected.status, 302);
  assert.match(redirected.headers.get("location"), /desktop-internal-v1\.1\.0-internal\.10001/);
  // Signed releases configured but the stable lookup failed (rate limit, tampered release):
  // retry later, never quietly fall back to the unsigned build.
  stable = async () => { throw new Error("GitHub desktop manifest version does not match the release assets."); };
  const refused = await download.routeGet();
  assert.equal(refused.status, 503, "a failed signed lookup is not replaced by the unsigned preview");
  assert.equal((await download.routeHead()).status, 503);
  // Without the key no stable release can verify yet, so the preview is still served.
  delete env.HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET;
  assert.equal((await download.routeGet()).status, 302);
  // The fetch the route hands to the release lookup is the shared githubFetch: token on the API only, and only when set.
  let fetchImpl;
  stable = async (_channel, options) => { fetchImpl = options.fetchImpl; return null; };
  await download.routeGet();
  assert.equal(fetchImpl, githubFetch);
  const realFetch = globalThis.fetch, savedToken = process.env.GITHUB_TOKEN;
  globalThis.fetch = async (url, options) => { sent.push([url, options.headers?.authorization]); return new Response("[]"); };
  try {
    delete process.env.GITHUB_TOKEN;
    await githubFetch("https://api.github.com/repos/x/releases", { headers: { accept: "application/json" } });
    process.env.GITHUB_TOKEN = "fixture-token";
    await githubFetch("https://api.github.com/repos/x/releases", { headers: { accept: "application/json" } });
    await githubFetch("https://github.com/x/releases/download/t/latest.yml", { headers: {} });
  } finally {
    globalThis.fetch = realFetch;
    if (savedToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = savedToken;
  }
  assert.deepEqual(sent, [["https://api.github.com/repos/x/releases", undefined], ["https://api.github.com/repos/x/releases", "Bearer fixture-token"], ["https://github.com/x/releases/download/t/latest.yml", undefined]]);
  const manifestCode = fs.readFileSync(path.join(root, "src/app/api/desktop/manifest/route.js"), "utf8");
  assert.doesNotMatch(manifestCode, /fetchManualDesktopDownload/, "the manifest offers no legacy installer either");
  assert.match(manifestCode, /fetchVerifiedDesktopGithubRelease\(channel, \{ fetchImpl: githubFetch \}\)/);
  const feedSource = fs.readFileSync(path.join(root, "src/app/api/desktop/update/[channel]/[file]/route.js"), "utf8");
  assert.match(feedSource, /fetchVerifiedDesktopGithubRelease\(channel, \{ fetchImpl: githubFetch \}\)/, "the update feed sends the GitHub token too");
}
{
  // Release selection: the highest version of the channel, whatever order GitHub lists them in.
  const make = (tagName, prerelease, extra = {}) => ({ draft: false, prerelease, tag_name: tagName, published_at: "2026-12-01T00:00:00Z", ...extra });
  const internal = Array.from({ length: 40 }, (_, index) => make(`desktop-internal-v1.1.0-internal.${10000 + index}`, true));
  // Out of creation order, more than 30 entries, all published in the same second.
  const shuffled = [...internal.slice(0, 20), make("desktop-v1.0.9", false), ...internal.slice(20).reverse()];
  assert.equal(selectDesktopGithubRelease(shuffled, "internal").tag_name, "desktop-internal-v1.1.0-internal.10039");
  assert.equal(selectDesktopGithubRelease([make("desktop-internal-v1.1.0-internal.9003", true), make("desktop-internal-v1.1.0-internal.10002", true)], "internal").tag_name,
    "desktop-internal-v1.1.0-internal.10002", "numeric, not text, prerelease ordering");
  assert.equal(selectDesktopGithubRelease([make("desktop-internal-v1.1.0-internal.10099", true), make("desktop-internal-v1.2.0-internal.1", true)], "internal").tag_name,
    "desktop-internal-v1.2.0-internal.1", "a higher base version wins");
  assert.equal(selectDesktopGithubRelease([make("desktop-v1.2.9", false), make("desktop-v1.2.10", false), make("desktop-v1.3.0", true), make("desktop-v2.0.0", false, { draft: true })], "stable").tag_name,
    "desktop-v1.2.10", "stable ignores prereleases and drafts");
  assert.equal(selectDesktopGithubRelease([make("desktop-beta-v2.0.0-beta.2", true), make("desktop-beta-v2.0.0-beta.10", true), make("desktop-internal-v9.0.0-internal.1", true)], "beta").tag_name,
    "desktop-beta-v2.0.0-beta.10", "beta reads only beta tags");
  assert.equal(selectDesktopGithubRelease([], "internal"), null);
  assert.match(DESKTOP_RELEASES_API_URL, /per_page=100$/);
  // The website copy of the comparator agrees with the app's.
  const versions = ["1.0.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.1.0-internal.9", "1.1.0-internal.10", "1.1.0", "2.0.0", "x"];
  for (const left of versions) for (const right of versions) {
    assert.equal(compareDesktopReleaseVersions(left, right), compareReleaseVersions(left, right), `${left} vs ${right}`);
  }
}
export { verifiedManifest };
console.log("PASS: actual bundle CLI -> authenticated GitHub fixture -> actual manifest/feed routes; incomplete/tampered releases and inconsistent metadata rejected");
