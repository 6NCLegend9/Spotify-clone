export const DESKTOP_RELEASE_REPOSITORY = "6NCLegend9/Spotify-clone";
export const DESKTOP_RELEASES_API_URL = `https://api.github.com/repos/${DESKTOP_RELEASE_REPOSITORY}/releases?per_page=100`;

const CHANNELS = new Set(["stable", "beta", "internal"]);
const RELEASE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const INSTALLER = /^H[ae]yKasa-Setup-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-x64\.exe$/i;

export function normalizeDesktopReleaseChannel(value) {
  const channel = String(value || "").trim().toLowerCase();
  return CHANNELS.has(channel) ? channel : "";
}

export function isSafeDesktopReleaseFile(value) {
  return RELEASE_FILE.test(String(value || "").trim());
}

export function desktopReleaseTag(channelValue, versionValue = "") {
  const channel = normalizeDesktopReleaseChannel(channelValue);
  const version = String(versionValue || "").trim();
  if (!channel) return "";
  if (!SEMVER.test(version)) return "";
  if (channel === "stable" && version.includes("-")) return "";
  if (channel === "stable") return `desktop-v${version}`;
  if (channel === "beta") return `desktop-beta-v${version}`;
  return `desktop-internal-v${version}`;
}

export function desktopReleaseVersionFromTag(tagValue, channelValue) {
  const tag = String(tagValue || "").trim();
  const channel = normalizeDesktopReleaseChannel(channelValue);
  if (!channel) return "";
  const prefix = channel === "stable"
    ? "desktop-v"
    : channel === "beta"
      ? "desktop-beta-v"
      : "desktop-internal-v";
  if (!tag.startsWith(prefix)) return "";
  const version = tag.slice(prefix.length);
  if (!SEMVER.test(version)) return "";
  if (channel === "stable" && version.includes("-")) return "";
  return version;
}

export function desktopGithubReleaseDownloadUrl(tagValue, fileValue) {
  const tag = String(tagValue || "").trim();
  const file = String(fileValue || "").trim();
  if (!tag || !isSafeDesktopReleaseFile(file)) return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(tag)) return "";
  return `https://github.com/${DESKTOP_RELEASE_REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
}

// Same ordering as desktop/src/version.mjs compareReleaseVersions (semver precedence); /desktop is
// not deployed with the website, so it cannot be imported here. check-release-delivery.mjs keeps them in step.
function releaseParts(value) {
  const match = String(value || "").trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  return match ? { core: match.slice(1, 4).map(Number), prerelease: match[4] ? match[4].split(".") : [] } : null;
}

export function compareDesktopReleaseVersions(leftValue, rightValue) {
  const left = releaseParts(leftValue);
  const right = releaseParts(rightValue);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index] < right.core[index] ? -1 : 1;
  }
  if (!left.prerelease.length || !right.prerelease.length) {
    return left.prerelease.length === right.prerelease.length ? 0 : left.prerelease.length ? -1 : 1;
  }
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumber = /^\d+$/.test(a);
    const bNumber = /^\d+$/.test(b);
    if (aNumber && bNumber) return Number(a) < Number(b) ? -1 : 1;
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

// Every published release of the channel, highest version first. GitHub lists by creation date,
// which is not version order (hand-published builds, re-runs, same-minute releases).
export function desktopGithubReleaseCandidates(releases, channelValue) {
  const channel = normalizeDesktopReleaseChannel(channelValue);
  if (!channel || !Array.isArray(releases)) return [];
  return releases
    .filter((release) => release && release.draft !== true
      && (channel === "stable" ? release.prerelease !== true : release.prerelease === true))
    .map((release) => ({ release, version: desktopReleaseVersionFromTag(release.tag_name, channel) }))
    .filter((entry) => entry.version)
    .sort((a, b) => compareDesktopReleaseVersions(b.version, a.version))
    .map((entry) => entry.release);
}

export function selectDesktopGithubRelease(releases, channelValue) {
  return desktopGithubReleaseCandidates(releases, channelValue)[0] || null;
}

export function desktopReleaseBundle(release, channelValue) {
  const channel = normalizeDesktopReleaseChannel(channelValue);
  if (!channel || !release || release.draft === true || !Array.isArray(release.assets)) return null;

  const tag = String(release.tag_name || "").trim();
  const tagVersion = desktopReleaseVersionFromTag(tag, channel);
  if (!tagVersion) return null;
  if (channel === "stable" && release.prerelease === true) return null;
  if (channel !== "stable" && release.prerelease !== true) return null;

  const names = new Set(
    release.assets
      // An asset that is still uploading is listed with a state other than "uploaded".
      .filter((asset) => asset?.state === undefined || asset.state === "uploaded")
      .map((asset) => String(asset?.name || "").trim())
      .filter((name) => isSafeDesktopReleaseFile(name)),
  );
  if (!names.has("latest.yml") || !names.has("release-manifest.json")) return null;

  const installers = [...names]
    .map((name) => ({ name, match: name.match(INSTALLER) }))
    .filter((entry) => entry.match);
  if (installers.length !== 1) return null;

  const installerFile = installers[0].name;
  const version = installers[0].match[1];
  if (tagVersion !== version) return null;
  const blockmapFile = `${installerFile}.blockmap`;
  if (!names.has(blockmapFile)) return null;

  return {
    channel,
    tag,
    version,
    installerFile,
    blockmapFile,
    metadataFile: "latest.yml",
    manifestFile: "release-manifest.json",
    installerUrl: desktopGithubReleaseDownloadUrl(tag, installerFile),
    publishedAt: typeof release.published_at === "string" ? release.published_at : "",
    assetNames: names,
  };
}

// shortcut: only the newest 100 releases (by creation date) are considered; page through the
// list if the repository ever publishes more than ~100 releases between two desktop builds.
export async function fetchDesktopGithubReleases(channelValue, fetchImpl = globalThis.fetch) {
  const channel = normalizeDesktopReleaseChannel(channelValue);
  if (!channel || typeof fetchImpl !== "function") return [];
  const response = await fetchImpl(DESKTOP_RELEASES_API_URL, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "HeyKasa-Desktop-Updater",
    },
    next: { revalidate: 300 },
  });
  if (!response?.ok) throw new Error(`GitHub desktop releases returned ${response?.status || "an error"}.`);
  return desktopGithubReleaseCandidates(await response.json(), channel);
}
