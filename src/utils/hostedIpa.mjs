import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { PRODUCTION_SITE_URL } from "./appOrigin.mjs";

const ticketLifetime = 15 * 60 * 1000;
const path = "/api/mobile/ios/";
export const inviteCookie = "__Secure-HeyKasa-iOS";

export function inviteValid(invite, record) {
  if (!/^[\w-]{43}$/.test(invite || "") || !/^[a-f0-9]{64}$/.test(record?.inviteHash || "")) return false;
  const digest = createHash("sha256").update(invite).digest();
  return timingSafeEqual(digest, Buffer.from(record.inviteHash, "hex"));
}

// The system installer fetches the plist and IPA outside Safari's session.
// A short-lived ticket covers just this build and one kind of request.
function ticket(secret, sha256, kind, until) {
  const mac = createHmac("sha256", secret).update(["heykasa-ota-v1", sha256, kind, until].join(":")).digest("base64url");
  return until + "." + mac;
}

export function ticketValid(value, secret, sha256, kind, now = Date.now()) {
  if (!secret || !/^\d{13}\.[\w-]{43}$/.test(value || "")) return false;
  const until = Number(value.slice(0, 13));
  return until > now && until <= now + ticketLifetime
    && timingSafeEqual(Buffer.from(value), Buffer.from(ticket(secret, sha256, kind, until)));
}

export function privateRelease(record, { accountId, allowed = "", invite, token, kind, secret, now = Date.now() }) {
  if (!record || !(Date.parse(record.expiresAt) > now)
    || !/^\d{1,10}$/.test(record.build) || !/^[a-zA-Z0-9.-]+$/.test(record.bundleId)
    || !/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.sizeBytes) || record.sizeBytes <= 0) return null;
  const { build, sha256, sizeBytes } = record;
  const approved = /^[a-f0-9]{24}$/.test(accountId || "")
    && (allowed.split(",").some(id => id.trim().toLowerCase() === accountId) || record.allowedUserIds?.includes(accountId));
  if (!approved && !inviteValid(invite, record) && !(kind && ticketValid(token, secret, sha256, kind, now))) return null;
  const until = Math.min(now + ticketLifetime, Date.parse(record.expiresAt));
  const plist = secret && PRODUCTION_SITE_URL + path + "manifest.plist?ticket=" + ticket(secret, sha256, "plist", until);
  return {
    fileId: record.fileId,
    manifest: {
      build, sizeBytes, filename: "HeyKasa-iOS-" + build + ".ipa", download: path + "download",
      install: plist ? "itms-services://?action=download-manifest&url=" + encodeURIComponent(plist) : null,
      qr: approved ? PRODUCTION_SITE_URL + "/settings#ios-app-heading" : null,
      refreshAfter: plist ? Math.max(1000, until - now - 30000) : null,
    },
  };
}

export function installationPlist(record, token, secret, now = Date.now()) {
  if (!privateRelease(record, { token, kind: "plist", secret, now })) return null;
  const download = PRODUCTION_SITE_URL + path + "download?ticket=" + ticket(secret, record.sha256, "ipa", Number(token.slice(0, 13)));
  const asset = (kind, url) => "<dict><key>kind</key><string>" + kind + "</string><key>url</key><string>" + url + "</string></dict>";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict><key>items</key><array><dict><key>assets</key><array>',
    asset("software-package", download),
    asset("display-image", PRODUCTION_SITE_URL + "/icon-192x192.png"),
    asset("full-size-image", PRODUCTION_SITE_URL + "/icon-512x512.png"),
    "</array><key>metadata</key><dict>",
    "<key>bundle-identifier</key><string>" + record.bundleId + "</string>",
    "<key>bundle-version</key><string>" + record.build + "</string>",
    "<key>kind</key><string>software</string><key>title</key><string>HeyKasa</string>",
    "</dict></dict></array></dict></plist>",
  ].join("\n");
}
