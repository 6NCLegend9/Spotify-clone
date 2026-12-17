// One active invitation. Reissuing revokes the previous link and browser cookie.
import { createHash, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import mongoose from "mongoose";
import { PRODUCTION_SITE_URL } from "../src/utils/appOrigin.mjs";
import { resolveMongoConnectionUrl } from "../src/utils/mongoSrvUrl.mjs";

const path = process.argv[2];
if (!path || !(isAbsolute(relative(process.cwd(), resolve(path))) || relative(process.cwd(), resolve(path)).startsWith(".."))) {
  throw new Error("Save the private link outside this checkout.");
}
const invite = randomBytes(32).toString("base64url");
const inviteHash = createHash("sha256").update(invite).digest("hex");
try {
  await mongoose.connect(await resolveMongoConnectionUrl(process.env.MONGODB_URL || process.env.MONGODB_URI),
    { dbName: process.env.DB_NAME || undefined, family: 4, serverSelectionTimeoutMS: 15000 });
  const releases = mongoose.connection.db.collection("phoneReleases");
  const record = await releases.findOne({ _id: "ios" });
  if (!record || !(Date.parse(record.expiresAt) > Date.now())) throw new Error("Publish a valid IPA first.");
  await writeFile(path, PRODUCTION_SITE_URL + "/settings#ios-invite=" + invite + "\n",
    { flag: "wx", mode: 0o600 });
  const result = await releases.updateOne({ _id: "ios", sha256: record.sha256 }, { $set: { inviteHash } });
  if (!result.matchedCount) throw new Error("Release changed. Issue a fresh invitation.");
  console.log("Private invitation ready for build", record.build);
} finally {
  await mongoose.disconnect();
}
