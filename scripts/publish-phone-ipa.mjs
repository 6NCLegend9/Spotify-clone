// Run from the build machine after signing. No upload or admin API is exposed.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import mongoose from "mongoose";
import { resolveMongoConnectionUrl } from "../src/utils/mongoSrvUrl.mjs";

const [path, expected] = process.argv.slice(2);
if (!path?.endsWith(".ipa") || !/^[a-f0-9]{64}$/i.test(expected)) {
  throw new Error("Pass a signed IPA path and its verified SHA-256.");
}
const hash = async stream => {
  const digest = createHash("sha256");
  for await (const part of stream) digest.update(part);
  return digest.digest("hex");
};
const sha256 = await hash(createReadStream(path));
if (sha256 !== expected.toLowerCase()) throw new Error("Unexpected IPA checksum.");
const sizeBytes = (await stat(path)).size;
// Read both XML and binary plists, including xtool's signed bundle identifier.
const info = JSON.parse(execFileSync(process.env.PYTHON || "python", ["-c", String.raw`
import json, plistlib, re, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    [p] = [s for s in z.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info.plist", s)]
    app = plistlib.loads(z.read(p))
    data = z.read(p[:-len("Info.plist")] + "embedded.mobileprovision")
    profile = plistlib.loads(data[data.index(b"<?xml"):data.index(b"</plist>") + 8])
    if not profile.get("ProvisionedDevices") or app["CFBundleDisplayName"] != "HeyKasa":
        raise ValueError("Expected a signed HeyKasa device build")
    print(json.dumps(dict(bundleId=app["CFBundleIdentifier"], build=str(app["CFBundleVersion"]),
                          expiresAt=profile["ExpirationDate"].isoformat() + "Z")))
`, path], { encoding: "utf8" }));
if (!/^[a-zA-Z0-9.-]+$/.test(info.bundleId) || !/^\d{1,10}$/.test(info.build)
    || !(Date.parse(info.expiresAt) > Date.now())) throw new Error("Invalid or expired build.");

try {
  await mongoose.connect(await resolveMongoConnectionUrl(process.env.MONGODB_URL || process.env.MONGODB_URI),
    { dbName: process.env.DB_NAME || undefined, family: 4, serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: "phonePackages" });
  const releases = db.collection("phoneReleases");
  const current = await releases.findOne({ _id: "ios" });
  if (current && current.sha256 !== sha256 && Number(current.build) >= Number(info.build)) {
    throw new Error("Use a higher build number to replace a release.");
  }
  const filename = "HeyKasa-iOS-" + info.build + ".ipa";
  const stored = await bucket.find({ "metadata.sha256": sha256, length: sizeBytes }).next();
  let fileId = stored?._id;
  if (!fileId) {
    const upload = bucket.openUploadStream(filename, { chunkSizeBytes: 1024 * 1024, metadata: { sha256 } });
    console.log("Uploading signed build", info.build, sizeBytes, "bytes");
    await pipeline(createReadStream(path, { highWaterMark: 1024 * 1024 }), upload);
    fileId = upload.id;
  }
  if (await hash(bucket.openDownloadStream(fileId)) !== sha256) throw new Error("Stored file failed verification.");
  // Switch the pointer only after an independent readback. Never overwrite access grants.
  await releases.updateOne({ _id: "ios", ...(current ? { sha256: current.sha256 } : { sha256: { $exists: false } }) },
    { $set: { ...info, fileId, filename, sizeBytes, sha256 } }, { upsert: true });
  console.log("Verified private release", filename, sha256, "profile valid until", info.expiresAt);
} finally {
  await mongoose.disconnect();
}
