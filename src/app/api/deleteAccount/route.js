import { getSessionUser } from "@/utils/sessionAuth";
import mailSender from "@/utils/mailSender";
import User from "@/models/User";
import UserData from "@/models/UserData";
import Playlist from "@/models/Playlist";
import Genre from "@/models/Genre";
import SongRequest from "@/models/SongRequest";
import JamRoom from "@/models/JamRoom";
import { ApiRouteError, apiError, apiSuccess, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { isRateLimited } from "@/utils/rateLimit";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { deleteWeekPulseMarkers } from "@/utils/weekPulseStore.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request) {
  try {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    const user = await getSessionUser(request);
    if (!user) {
      return apiError("UNAUTHORIZED");
    }
    if (request.headers.get("X-HeyKasa-Owner") !== `account:${user._id}`) {
      return apiError("FORBIDDEN", { message: "Your account changed. Reload and try again." });
    }
    const body = await readRequestJson(request);
    // Both the typed word and the "this is permanent" box must arrive together.
    if (body.confirm !== "DELETE" || body.acknowledged !== true) {
      return apiError("VALIDATION_ERROR", { message: "Confirm that you understand deletion is permanent, then type DELETE." });
    }
    const userEmail = user.email;

    const rateLimit = await isRateLimited(`delete-account:${userEmail}`, {
      windowMs: 60 * 60_000,
      max: 3,
    });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "Too many account deletion attempts. Please wait before trying again.",
      });
    }

    await User.db.transaction(async (session) => {
      const current = await User.findById(user._id).session(session);
      if (!current || (current.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
        throw new ApiRouteError("UNAUTHORIZED");
      }
      const owned = await Playlist.find({ user: user._id }).select("_id").session(session).lean();
      const ids = owned.map((playlist) => playlist._id);
      await Playlist.updateMany(
        { $or: [{ collaborators: user._id }, { likedBy: user._id }, { "pendingCollaborators.user": user._id }] },
        { $pull: { collaborators: user._id, likedBy: user._id, pendingCollaborators: { user: user._id } }, $inc: { __v: 1 } },
        { session },
      );
      // Raw collection: Mongoose drops $pull on paths the schema doesn't declare. Ids are ObjectIds like pendingCollaborators.
      await Playlist.collection.updateMany({ "declinedInvites.user": current._id }, { $pull: { declinedInvites: { user: current._id } } }, { session });
      if (ids.length) {
        await UserData.updateMany(
          { $or: [{ playlists: { $in: ids } }, { likedPlaylists: { $in: ids } }] },
          { $pull: { playlists: { $in: ids }, likedPlaylists: { $in: ids } }, $inc: { __v: 1 } },
          { session },
        );
      }
      await UserData.updateMany({ friends: user._id }, { $pull: { friends: user._id }, $inc: { __v: 1 } }, { session });
      await Playlist.deleteMany({ user: user._id }, { session });
      await Genre.deleteMany({ scope: "personal", ownerId: user._id }, { session });
      // The retired tags API stored personal rows separately from the user's profile.
      await User.db.collection("tags").deleteMany({ scope: "personal", ownerId: current._id }, { session });
      await SongRequest.deleteMany({ user: user._id }, { session });
      await deleteWeekPulseMarkers(String(user._id), { session });
      // Jam rooms store account ids as strings.
      const jamId = String(user._id);
      await JamRoom.deleteMany({ hostId: jamId }, { session });
      await JamRoom.updateMany(
        { $or: [{ members: jamId }, { removedMembers: jamId }] },
        { $pull: { members: jamId, removedMembers: jamId } },
        { session },
      );
      if (current.userData) await UserData.deleteOne({ _id: current.userData }, { session });
      await User.deleteOne({ _id: user._id }, { session });
    });

    const monitoredInbox = process.env.MONITORED_INBOX;
    if (monitoredInbox) {
      try {
        await mailSender(
          monitoredInbox,
          "Account deletion completed",
          "<p>An account and its associated data were deleted successfully.</p>"
        );
      } catch {
        console.error("Account deletion notification could not be sent.");
      }
    }

    return apiSuccess(null, { message: "Account data permanently deleted." });
  } catch (error) {
    return handleApiError(error, "Account deletion");
  }
}
