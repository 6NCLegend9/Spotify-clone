import { stat } from "node:fs/promises";

const publicApk = "https://raw.githubusercontent.com/6NCLegend9/Spotify-clone/7c11e1e0d0a6a488f2ff1f09b1707c4649a237f5/downloads/HeyKasa-Phone-9.apk";
const blobApk = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/[\w./-]+\.apk$/i;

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
  if (platform !== "ios" && platform !== "android") return null;
  const preview = localPreview(request, env);
  if (env.NODE_ENV === "development" && !preview) return null;
  const ios = platform === "ios";
  if (!preview) {
    // Hosted iOS is resolved only by the authenticated GridFS handler.
    if (ios) return null;
    const override = env.NEXT_PUBLIC_ANDROID_PHONE_APK_URL;
    const remote = blobApk.test(override || "") ? override : publicApk;
    return {
      remote,
      manifest: {
        build: remote === publicApk ? "9" : null,
        filename: remote === publicApk ? "HeyKasa-Phone-9.apk" : "HeyKasa-Phone.apk",
        sizeBytes: remote === publicApk ? 44352554 : null,
        download: "/api/mobile/android/download",
        qr: remote,
      },
    };
  }
  const ext = ios ? ".ipa" : ".apk";
  const version = ios ? env.HEYKASA_IOS_BUILD : env.HEYKASA_ANDROID_PHONE_BUILD;
  const build = /^\d{1,10}$/.test(version) ? version : null;
  const file = ios ? env.HEYKASA_IOS_IPA_FILE : env.HEYKASA_ANDROID_APK_FILE;
  const expiry = ios ? env.HEYKASA_IOS_EXPIRES : env.HEYKASA_ANDROID_PHONE_EXPIRES;
  const expiresAt = expiry ? Date.parse(expiry) : null;
  const active = !expiry || expiresAt > now;
  const remote = active ? httpsUrl(ios ? env.HEYKASA_IOS_IPA_URL : env.HEYKASA_ANDROID_APK_URL, ext) : null;
  const install = active ? httpsUrl(ios ? env.HEYKASA_IOS_INSTALL_URL : env.HEYKASA_ANDROID_PHONE_URL) : null;
  // A local preview can keep offering the saved file after the wireless
  // installer expires. Never read a development machine's files in production.
  const local = preview && file?.toLowerCase().endsWith(ext)
    ? await stat(file).catch(() => null) : null;
  const localPath = local?.isFile() && local.size > 0 ? file : null;
  if (!localPath && !remote && !install) return null;
  const filename = "HeyKasa-" + (ios ? "iOS" : "Android") + (build ? "-" + build : "") + ext;
  return {
    localPath,
    remote,
    manifest: {
      build, filename,
      sizeBytes: localPath ? local.size : null,
      download: localPath || remote ? "/api/mobile/" + platform + "/download" : null,
      install: ios || (!remote && !localPath) ? install : null,
      qr: ios ? install || remote : remote || install,
      privateNetwork: [remote, install].some(url => url && new URL(url).hostname.endsWith(".ts.net")),
      expiresAt: active && (remote || install) ? expiresAt : null,
    },
  };
}
