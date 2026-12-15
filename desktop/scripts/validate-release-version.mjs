import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { compareReleaseVersions } from "../src/version.mjs";

const CHANNELS = new Set(["stable", "beta", "internal"]);

function semantic(value, label) {
  const text = String(value || "").trim();
  if (!text) throw new Error(`${label} is required.`);
  if (compareReleaseVersions(text, text) !== 0) throw new Error(`${label} must be a semantic version.`);
  return text;
}

// Newest version among desktop-internal-v* tags; installed internal apps never accept a lower one.
export function newestInternalTagVersion(tags) {
  return tags
    .map(tag => String(tag).trim().match(/^desktop-internal-v(.+)$/)?.[1])
    .filter(version => version && compareReleaseVersions(version, version) === 0)
    .sort(compareReleaseVersions)
    .at(-1) || "";
}

export function validateReleaseVersion({ channel, requested, minimum, current }) {
  channel = String(channel || "").trim().toLowerCase();
  if (!CHANNELS.has(channel)) throw new Error("Release version preflight needs the stable, beta or internal channel.");
  requested = semantic(requested, "Requested version");
  minimum = semantic(minimum, "Minimum version");
  if (channel === "stable" && requested.includes("-")) {
    throw new Error("Stable desktop releases cannot use prerelease versions.");
  }
  if (channel === "internal" && !/-internal\./.test(requested)) {
    throw new Error(`Internal desktop versions must contain "-internal." (for example 1.1.0-internal.20001), got ${requested}.`);
  }
  if (compareReleaseVersions(minimum, requested) > 0) {
    throw new Error(`Minimum supported version ${minimum} cannot be newer than release ${requested}.`);
  }
  current = String(current || "").trim();
  if (current && compareReleaseVersions(current, current) === 0 && compareReleaseVersions(requested, current) <= 0) {
    throw new Error(`Requested desktop version ${requested} must be newer than currently published ${current}.`);
  }
  return { channel, requested, minimum, current: current || null };
}

async function currentVersion(channel) {
  if (channel === "internal") {
    const tags = execFileSync("git", ["tag", "--list", "desktop-internal-v*"], { encoding: "utf8" }).split("\n");
    return newestInternalTagVersion(tags);
  }
  const manifestUrl = new URL(String(
    process.env.HEYKASA_DESKTOP_CURRENT_MANIFEST_URL || "https://heykasa.vercel.app/api/desktop/manifest",
  ).trim());
  manifestUrl.searchParams.set("channel", channel);
  const response = await fetch(manifestUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Current desktop manifest returned HTTP ${response.status}.`);
  return String((await response.json())?.latest || "").trim();
}

async function main() {
  const channel = String(process.env.HEYKASA_DESKTOP_RELEASE_CHANNEL || "").trim().toLowerCase();
  if (!CHANNELS.has(channel)) throw new Error("HEYKASA_DESKTOP_RELEASE_CHANNEL must be stable, beta or internal.");
  const result = validateReleaseVersion({
    channel,
    requested: process.env.HEYKASA_DESKTOP_REQUESTED_VERSION,
    minimum: process.env.HEYKASA_DESKTOP_MINIMUM_VERSION,
    current: await currentVersion(channel),
  });
  console.log(JSON.stringify({ event: "desktop_release_version_validated", ...result }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
