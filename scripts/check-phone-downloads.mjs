import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { installationPlist, privateRelease, ticketValid } from "../src/utils/hostedIpa.mjs";
import { phoneRelease, publicIosLink } from "../src/utils/phoneDownloads.mjs";

test("public iPhone distribution accepts only Apple listing and beta links", () => {
  for (const url of ["https://testflight.apple.com/join/abCD1234", "https://apps.apple.com/us/app/heykasa/id123456789"]) {
    assert.equal(publicIosLink(url).href, url);
  }
  for (const url of [undefined, "https://example.org/app.ipa", "https://testflight.apple.com.evil.org/join/abCD1234", "https://apps.apple.com/redirect"]) {
    assert.equal(publicIosLink(url), null);
  }
});

const id = "0123456789abcdef01234567";
const production = {
  NODE_ENV: "production",
  HEYKASA_IOS_IPA_URL: "https://private.example/app.ipa",
  HEYKASA_IOS_INSTALL_URL: "https://private.example/install/",
  HEYKASA_IOS_ALLOWED_USER_IDS: id,
  HEYKASA_ANDROID_APK_URL: "https://public.example/app.apk",
};
const request = new Request("https://example/api/mobile/manifest", { headers: { host: "example" } });
const record = {
  sha256: "c".repeat(64), build: "15", bundleId: "app.heykasa.test", sizeBytes: 1200,
  expiresAt: "2099-01-01T00:00:00Z",
};

test("the public Android download and QR code target the signed native build 9", async () => {
  const { manifest, remote } = await phoneRelease("android", request, production);
  assert.equal(manifest.filename, "HeyKasa-Phone-9.apk");
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.build, "9");
  assert.equal(manifest.download, "/api/mobile/android/download");
  assert.equal(remote, "https://heykasa.vercel.app/downloads/" + manifest.filename);
  const config = readFileSync(new URL("../next.config.js", import.meta.url), "utf8");
  assert.match(config, /source: "\/downloads\/:file\*\.apk"[\s\S]*?application\/vnd\.android\.package-archive[\s\S]*?attachment/, "phones get it as an app download");
  assert.equal(manifest.qr, remote);
  const apk = await readFile(new URL("../public/downloads/" + manifest.filename, import.meta.url));
  assert.equal(manifest.sizeBytes, apk.length);
  assert.equal(manifest.sha256, createHash("sha256").update(apk).digest("hex"));
});

test("old Blob and local preview settings cannot substitute a different Android APK", async () => {
  const expected = await phoneRelease("android", request, production);
  const local = new Request("http://localhost/", { headers: { host: "localhost:3000" } });
  for (const NODE_ENV of ["production", "development"]) {
    const env = { ...production, NODE_ENV, NEXT_PUBLIC_ANDROID_PHONE_APK_URL: "https://demo.public.blob.vercel-storage.com/phone.apk" };
    assert.deepEqual(await phoneRelease("android", local, env), expected);
  }
});

test("guests and unapproved accounts get no IPA, even with a configured development URL", async () => {
  assert.equal(await phoneRelease("ios", request, production), null);
  assert.equal(privateRelease(record, {}), null);
  assert.equal(privateRelease(record, { allowed: id, accountId: "b".repeat(24) }), null);
  const release = privateRelease(record, { allowed: id, accountId: id });
  assert.equal(release.manifest.download, "/api/mobile/ios/download");
  assert.ok(!JSON.stringify(release.manifest).includes(id));
});

test("invitation is revocable and installer tickets are scoped to the file, purpose and expiry", () => {
  const secret = randomBytes(32).toString("hex");
  const invite = randomBytes(32).toString("base64url");
  const data = { ...record, inviteHash: createHash("sha256").update(invite).digest("hex") };
  assert.equal(privateRelease(record, { invite, secret }), null);
  assert.equal(privateRelease(data, { invite: "a".repeat(43), secret }), null);
  const { manifest } = privateRelease(data, { invite, secret });
  assert.ok(!JSON.stringify(manifest).includes(invite));
  const plistUrl = new URL(new URL(manifest.install).searchParams.get("url"));
  const token = plistUrl.searchParams.get("ticket");
  assert.equal(privateRelease(data, { token, kind: "ipa", secret }), null);
  const plist = installationPlist(data, token, secret);
  const ipaToken = /download\?ticket=([^<]+)/.exec(plist)[1];
  assert.ok(ticketValid(ipaToken, secret, data.sha256, "ipa"));
  assert.equal(installationPlist(data, ipaToken, secret), null);
  assert.equal(installationPlist(data, token, secret, Date.now() + 16 * 60000), null);
  assert.equal(installationPlist({ ...data, sha256: "b".repeat(64) }, token, secret), null);
  assert.ok(!ticketValid(ipaToken, secret + "x", data.sha256, "ipa"));
});

test("invalid platforms and expired profiles stay unavailable", async () => {
  assert.equal(await phoneRelease("other", request, production), null);
  for (const expiry of ["invalid", "2000-01-01T00:00:00Z"]) {
    assert.equal(privateRelease({ ...record, expiresAt: expiry }, { allowed: id, accountId: id }), null);
  }
});

test("local files survive link expiry but are never served on the network or in production", async t => {
  const dir = await mkdtemp(join(tmpdir(), "heykasa-download-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "app.ipa");
  await writeFile(file, "fixture");
  const local = new Request("http://localhost/", { headers: { host: "localhost:3000" } });
  const env = { ...production, NODE_ENV: "development", HEYKASA_IOS_IPA_FILE: file, HEYKASA_IOS_EXPIRES: "2000-01-01T00:00:00Z" };
  const release = await phoneRelease("ios", local, env);
  assert.equal(release.localPath, file);
  assert.equal(release.manifest.sizeBytes, 7);
  assert.equal(release.manifest.qr, null);
  assert.equal(release.manifest.install, null);
  assert.ok(!JSON.stringify(release.manifest).includes("fixture"));
  assert.ok(!Object.hasOwn(release.manifest, "localPath"));
  assert.equal(await phoneRelease("ios", request, env), null);
  assert.equal(await phoneRelease("ios", local, { ...env, NODE_ENV: "production" }), null);
  local.headers.set("sec-fetch-site", "cross-site");
  assert.equal(await phoneRelease("ios", local, env), null);
});

test("phone app links: assetlinks names the phone app's signing key; the iPhone file needs a Team ID and keeps the API in Safari", async () => {
  const android = await import("../src/app/.well-known/assetlinks.json/route.js");
  const [entry] = await android.GET().json();
  assert.equal(entry.target.package_name, "app.heykasa.phone");
  assert.deepEqual(entry.target.sha256_cert_fingerprints, ["CB:98:77:1D:58:A1:C3:BE:07:6D:03:D9:FE:A5:B1:21:7E:F7:B2:08:20:EB:3E:A5:85:35:54:1E:F8:7D:63:F8"]);
  const ios = await import("../src/app/.well-known/apple-app-site-association/route.js");
  const saved = process.env.HEYKASA_IOS_APP_ID;
  try {
    delete process.env.HEYKASA_IOS_APP_ID;
    assert.equal(ios.GET().status, 404);
    process.env.HEYKASA_IOS_APP_ID = "not an id";
    assert.equal(ios.GET().status, 404);
    process.env.HEYKASA_IOS_APP_ID = "ABCDE12345.app.heykasa.ios";
    const { applinks } = await ios.GET().json();
    assert.deepEqual(applinks.details[0].appIDs, ["ABCDE12345.app.heykasa.ios"]);
    assert.deepEqual(applinks.details[0].components[0], { "/": "/api/*", exclude: true });
    assert.ok(applinks.details[0].components.some(rule => rule["/"] === "/settings" && rule.exclude),
      "installation invitations stay in Safari even if an older app is installed");
    assert.deepEqual(applinks.details[0].components.at(-1), { "/": "/*" });
  } finally { if (saved === undefined) delete process.env.HEYKASA_IOS_APP_ID; else process.env.HEYKASA_IOS_APP_ID = saved; }
});
