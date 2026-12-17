import { DESKTOP_INSTALLER_APP_PATH } from "./desktopInstaller.mjs";
import { DESKTOP_RELEASE_REPOSITORY } from "./desktopRelease.mjs";

// Newest verified unsigned internal build. Used for website downloads until a
// code-signed stable release exists. Internal builds never claim a signature.
export async function fetchLatestDesktopPreview(fetchVerified) {
  const verify = fetchVerified || (await import("./desktopReleaseTrust.mjs")).fetchVerifiedDesktopGithubRelease;
  const verified = await verify("internal");
  if (!verified?.bundle?.installerUrl || verified.payload?.signed === true) return null;
  const { bundle, payload } = verified;
  return {
    downloadUrl: DESKTOP_INSTALLER_APP_PATH,
    installerUrl: bundle.installerUrl,
    version: String(payload.latest || bundle.version || ""),
    sizeBytes: Number.isSafeInteger(payload.sizeBytes) ? payload.sizeBytes : null,
    publishedAt: typeof payload.publishedAt === "string" ? payload.publishedAt.slice(0, 40) : "",
    releaseNotesUrl: `https://github.com/${DESKTOP_RELEASE_REPOSITORY}/releases/tag/${bundle.tag}`,
    source: "github-internal",
    signatureVerified: false,
    preview: true,
  };
}
