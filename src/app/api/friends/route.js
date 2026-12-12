import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import User from "@/models/User";
import UserData from "@/models/UserData";
import { apiError, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { FRIEND_CODE, MAX_FRIENDS, friendActivity } from "@/utils/friends.mjs";
import { isRateLimited } from "@/utils/rateLimit";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { withCatalogDetails } from "@/utils/catalogPlayback.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const NO_STORE = { "Cache-Control": "private, no-store" };
const newCode = () => randomBytes(12).toString("base64url");

async function limited(email) {
  const limit = await isRateLimited(`friends:${email}`, { windowMs: 60_000, max: 30 });
  return limit.limited ? apiError("RATE_LIMITED", { retryAfter: limit.retryAfter, message: "Too many friend requests. Try again in a minute." }) : null;
}

async function ensureCode(userData) {
  if (userData.friendCode) return userData.friendCode;
  const code = newCode();
  const updated = await UserData.findOneAndUpdate({ _id: userData._id, friendCode: { $exists: false } },
    { $set: { friendCode: code } }, { returnDocument: "after" }).select("friendCode").lean();
  return updated?.friendCode || (await UserData.findById(userData._id).select("friendCode").lean())?.friendCode || code;
}

// The inviter behind a code, or null. Only their display name ever leaves the server.
async function inviterFor(code) {
  if (!FRIEND_CODE.test(code || "")) return null;
  const data = await UserData.findOne({ friendCode: code }).select("_id friends").lean();
  if (!data) return null;
  const user = await User.findOne({ userData: data._id }).select("_id userName imageUrl").lean();
  return user ? { user, data } : null;
}

export async function GET(request) {
  try {
    const { user, userData, email } = await getAuthenticatedAccount(request);
    const code = new URL(request.url).searchParams.get("code");
    if (code !== null) {
      const blocked = await limited(email);
      if (blocked) return blocked;
      const inviter = await inviterFor(code);
      if (!inviter) return apiError("NOT_FOUND", { message: "This friend link doesn't work any more. Ask your friend for a new one." });
      return NextResponse.json({ success: true, inviter: { name: inviter.user.userName, self: String(inviter.user._id) === String(user._id),
        already: (userData.friends || []).some((id) => String(id) === String(inviter.user._id)) } }, { headers: NO_STORE });
    }
    const ids = (userData.friends || []).slice(0, MAX_FRIENDS);
    const users = ids.length ? await User.find({ _id: { $in: ids } }).select("_id userName imageUrl userData").lean() : [];
    const data = users.length ? await UserData.find({ _id: { $in: users.map((friend) => friend.userData).filter(Boolean) } })
      .select("_id settings.shareListening settings.privateSession").slice("songHistory", 1).lean() : [];
    const dataById = new Map(data.map((entry) => [String(entry._id), entry]));
    const friends = users.map((friend) => ({ id: String(friend._id), name: friend.userName, image: friend.imageUrl || "",
      activity: friendActivity(dataById.get(String(friend.userData))) }))
      .sort((first, second) => (Date.parse(second.activity?.playedAt) || 0) - (Date.parse(first.activity?.playedAt) || 0) || first.name.localeCompare(second.name));
    {
      // History keeps only IDs in catalog mode (and a catalog-mode preview shares this database).
      const songs = await withCatalogDetails(friends.map((friend) => friend.activity).filter(Boolean), { missingOnly: !catalogEnabled() });
      const byId = new Map(songs.map((song) => [song.id, song]));
      for (const friend of friends) {
        const song = friend.activity && byId.get(friend.activity.id);
        if (song) Object.assign(friend.activity, { title: song.title || friend.activity.title, channel: song.channel || friend.activity.channel, thumbnail: song.thumbnail || friend.activity.thumbnail });
      }
    }
    return NextResponse.json({ success: true, code: await ensureCode(userData), shareListening: userData.settings?.shareListening === true, friends }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error, "load friends");
  }
}

export async function POST(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { user, userData, email } = await getAuthenticatedAccount(request);
    const blocked = await limited(email);
    if (blocked) return blocked;
    const body = await readRequestJson(request);
    if (body.action === "reset-code") {
      const code = newCode();
      await UserData.updateOne({ _id: userData._id }, { $set: { friendCode: code }, $inc: { __v: 1 } });
      return NextResponse.json({ success: true, code }, { headers: NO_STORE });
    }
    if (body.action === "remove") {
      if (typeof body.id !== "string" || !/^[a-f0-9]{24}$/.test(body.id)) return apiError("VALIDATION_ERROR", { message: "Choose a friend to remove." });
      const friend = await User.findById(body.id).select("userData").lean();
      await UserData.updateOne({ _id: userData._id }, { $pull: { friends: body.id }, $inc: { __v: 1 } });
      if (friend?.userData) await UserData.updateOne({ _id: friend.userData }, { $pull: { friends: user._id }, $inc: { __v: 1 } });
      return NextResponse.json({ success: true }, { headers: NO_STORE });
    }
    if (body.action === "add") {
      const inviter = await inviterFor(body.code);
      if (!inviter) return apiError("NOT_FOUND", { message: "This friend link doesn't work any more. Ask your friend for a new one." });
      if (String(inviter.user._id) === String(user._id)) return apiError("VALIDATION_ERROR", { message: "That's your own friend link." });
      const room = { $expr: { $lt: [{ $size: { $ifNull: ["$friends", []] } }, MAX_FRIENDS] } };
      const mine = await UserData.updateOne({ _id: userData._id, ...room }, { $addToSet: { friends: inviter.user._id }, $inc: { __v: 1 } });
      if (!mine.matchedCount) return apiError("VALIDATION_ERROR", { message: `You can have up to ${MAX_FRIENDS} friends.` });
      const theirs = await UserData.updateOne({ _id: inviter.data._id, ...room }, { $addToSet: { friends: user._id }, $inc: { __v: 1 } });
      if (!theirs.matchedCount) {
        await UserData.updateOne({ _id: userData._id }, { $pull: { friends: inviter.user._id }, $inc: { __v: 1 } });
        return apiError("VALIDATION_ERROR", { message: `${inviter.user.userName} already has ${MAX_FRIENDS} friends.` });
      }
      return NextResponse.json({ success: true, friend: { id: String(inviter.user._id), name: inviter.user.userName } }, { headers: NO_STORE });
    }
    return apiError("VALIDATION_ERROR", { message: "Unknown friends action." });
  } catch (error) {
    return handleApiError(error, "update friends");
  }
}
