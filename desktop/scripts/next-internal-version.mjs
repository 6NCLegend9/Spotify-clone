// Version for the automatic internal build (desktop-internal-auto.yml): <package base>-internal.<n>.
// n starts at run number + 10000, above the hand-published test builds (up to internal.9003), and
// always goes above the newest internal tag, because installed apps never take a lower version.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { compareReleaseVersions } from "../src/version.mjs";
import { newestInternalTagVersion } from "./validate-release-version.mjs";

export function nextInternalVersion({ packageVersion, runNumber, tags }) {
  const base = String(packageVersion || "").split("-")[0];
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new Error(`desktop/package.json version is not semantic: ${packageVersion}`);
  if (!/^\d+$/.test(String(runNumber))) throw new Error("GITHUB_RUN_NUMBER is missing.");
  let number = Number(runNumber) + 10000;
  const newest = newestInternalTagVersion(tags);
  if (newest) {
    const newestBase = newest.split("-")[0];
    // A build like 1.2.0-internal.1 while package.json says 1.1.0: every 1.1.0 build would be
    // older, rejected by validate-release-version.mjs and ignored by installed apps.
    if (compareReleaseVersions(newestBase, base) > 0) {
      throw new Error(`The newest internal build is ${newest}. Bump desktop/package.json to at least ${newestBase}.`);
    }
    const newestNumber = Number(newest.match(/-internal\.(\d+)$/)?.[1]);
    if (newestBase === base && Number.isSafeInteger(newestNumber) && newestNumber >= number) number = newestNumber + 1;
  }
  return `${base}-internal.${number}`;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const tags = execFileSync("git", ["tag", "--list", "desktop-internal-v*"], { encoding: "utf8" }).split("\n");
    console.log(nextInternalVersion({ packageVersion: pkg.version, runNumber: process.env.GITHUB_RUN_NUMBER, tags }));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
