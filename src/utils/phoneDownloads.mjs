import { stat } from "node:fs/promises";

// Pin the signed phone package independently of the WebView preview updater.
const androidApk = "https://raw.githubusercontent.com/6NCLegend9/Spotify-clone/7c11e1e0d0a6a488f2ff1f09b1707c4649a237f5/downloads/HeyKasa-Phone-9.apk";

// File downloads and the Safari installation page serve different purposes.
// Only fixed, operator-configured packages can be served. Never accept a path
// or destination from a request.
function httpsUrl(value, extension) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const path = url.pathname.toLowerCase();
  if (extension ? !path.endsWith(extension) : /\.(apk|ipa)\/?$/.test(path)) return null;
  return url.href;
}

function localPreview(request, env) {
  return env.NODE_ENV === "development"
    && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.get("host") || "")
    && request.headers.get("sec-fetch-site") !== "cross-site";
}

export async function phoneRelease(platform, request, env = process.env, now = Date.now()) {
  if (platform === "android") {
    return {
      remote: androidApk,
      manifest: {
        version: "1.0.0",
        build: "9",
        filename: "HeyKasa-Phone-9.apk",
        sizeBytes: 44352554,
        sha256: "ba56045dcfd5df97a9ff0e26b1cffd6d8de7e6f21d6bddd95f1a9f2d9fb3c1dc",
        download: "/api/mobile/android/download",
        qr: androidApk,
      },
    };
  }
  // Hosted iOS is resolved only by the authenticated GridFS handler.
  if (platform !== "ios" || !localPreview(request, env)) return null;
  const version = env.HEYKASA_IOS_BUILD;
  const build = /^\d{1,10}$/.test(version) ? version : null;
  const file = env.HEYKASA_IOS_IPA_FILE;
  const expiry = env.HEYKASA_IOS_EXPIRES;
  const expiresAt = expiry ? Date.parse(expiry) : null;
  const active = !expiry || expiresAt > now;
  const remote = active ? httpsUrl(env.HEYKASA_IOS_IPA_URL, ".ipa") : null;
  const install = active ? httpsUrl(env.HEYKASA_IOS_INSTALL_URL) : null;
  // A local preview can keep offering the saved file after the wireless
  // installer expires. Never read a development machine's files in production.
  const local = file?.toLowerCase().endsWith(".ipa")
    ? await stat(file).catch(() => null) : null;
  const localPath = local?.isFile() && local.size > 0 ? file : null;
  if (!localPath && !remote && !install) return null;
  const filename = "HeyKasa-iOS" + (build ? "-" + build : "") + ".ipa";
  return {
    localPath,
    remote,
    manifest: {
      build, filename,
      sizeBytes: localPath ? local.size : null,
      download: localPath || remote ? "/api/mobile/ios/download" : null,
      install,
      qr: install || remote,
      privateNetwork: [remote, install].some(url => url && new URL(url).hostname.endsWith(".ts.net")),
      expiresAt: active && (remote || install) ? expiresAt : null,
    },
  };
}
