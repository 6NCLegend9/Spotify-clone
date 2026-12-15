import { fetchLatestDesktopPreview } from "../../../../utils/desktopManualDownload.mjs";
import { fetchVerifiedDesktopGithubRelease } from "../../../../utils/desktopReleaseTrust.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RETRY_AFTER_SECONDS = "180";

// Without a token GitHub allows 60 API requests an hour per server IP; the optional
// GITHUB_TOKEN raises that. Only api.github.com gets it, never the download hosts.
function githubFetch(url, options = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token || new URL(url).origin !== "https://api.github.com") return fetch(url, options);
  return fetch(url, { ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } });
}
const verifiedRelease = (channel) => fetchVerifiedDesktopGithubRelease(channel, { fetchImpl: githubFetch });

// { installer } when a build is available; { failed: true } when GitHub could not be asked
// (rate limit, outage), so the visitor is told to retry instead of getting an old installer.
async function availableInstaller() {
  let failed = false;
  try {
    const verified = await verifiedRelease("stable");
    if (verified?.bundle?.installerUrl) return { installer: verified.bundle.installerUrl };
  } catch (error) {
    failed = true;
    console.error(JSON.stringify({
      level: "error",
      msg: "desktop_download_release_lookup_failed",
      error: error instanceof Error ? error.message : String(error),
    }));
  }
  // No signed stable release yet: serve the newest verified unsigned build.
  try {
    const preview = await fetchLatestDesktopPreview(verifiedRelease);
    if (preview?.installerUrl) return { installer: preview.installerUrl };
  } catch (error) {
    failed = true;
    console.error(JSON.stringify({ level: "error", msg: "desktop_preview_lookup_failed",
      error: error instanceof Error ? error.message : String(error) }));
  }
  return { failed };
}

function unavailable(failed, body) {
  return {
    status: failed ? 503 : 404,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(failed ? { "Retry-After": RETRY_AFTER_SECONDS } : {}),
    },
    body: failed
      ? { title: "Download busy", message: "The download is busy right now. Try again in a few minutes." }
      : body,
  };
}

export async function GET() {
  const { installer, failed } = await availableInstaller();
  if (installer) return new Response(null, { status: 302, headers: { Location: installer, "Cache-Control": "no-store" } });
  const { status, headers, body } = unavailable(failed, {
    title: "Installer unavailable",
    message: "No HeyKasa Windows installer is available. Please try again later.",
  });
  return Response.json(body, { status, headers });
}

export async function HEAD() {
  const { installer, failed } = await availableInstaller();
  if (installer) return new Response(null, { status: 302, headers: { Location: installer, "Cache-Control": "no-store" } });
  const { status, headers } = unavailable(failed);
  return new Response(null, { status, headers });
}
