import mongoose from "mongoose";
import dbConnect from "@/utils/dbconnect";
import { authSecret } from "@/utils/authToken";
import { getSessionUser } from "@/utils/sessionAuth";
import { phoneRelease } from "@/utils/phoneDownloads.mjs";
import { inviteCookie, privateRelease } from "@/utils/hostedIpa.mjs";

export async function iphoneRecord() {
  const connection = await dbConnect();
  const db = connection.connection.db;
  return { db, record: await db.collection("phoneReleases").findOne({ _id: "ios" }) };
}

export async function resolveRelease(platform, request, downloading = false) {
  if (platform !== "ios" || process.env.NODE_ENV === "development") {
    return phoneRelease(platform, request);
  }
  const token = downloading && new URL(request.url).searchParams.get("ticket");
  const invite = request.cookies.get(inviteCookie)?.value;
  const user = token || invite ? null : await getSessionUser(request);
  if (!user && !token && !invite) return null;
  const { record, db } = await iphoneRecord();
  const release = privateRelease(record, {
    accountId: user?._id.toString(), allowed: process.env.HEYKASA_IOS_ALLOWED_USER_IDS,
    invite, token, kind: downloading ? "ipa" : null, secret: authSecret(),
  });
  if (!release) return null;
  return {
    manifest: release.manifest,
    openStream(start, end) {
      const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: "phonePackages" });
      return bucket.openDownloadStream(release.fileId, { start, end: end + 1 });
    },
  };
}
