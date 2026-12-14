import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import User from "@/models/User";
import Playlist from "@/models/Playlist";
import UserData from "@/models/UserData";
import { upsertTransition } from "@/utils/transitionStore.mjs";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { isRateLimited } from "@/utils/rateLimit";
import { apiError, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { validatedCover } from "@/utils/coverValidation";
import { dateMapForMembers, mutateDocument } from "@/utils/documentMutation.mjs";
import { durationMapForMembers } from "@/utils/playlistDuration.mjs";
import { playlistItemChanges } from "@/utils/playlistItems.mjs";
import { mergeUnique, planAccountRestore, RESTORE_LIMITS, RestoreFileError } from "@/utils/accountRestore.mjs";

export const runtime = "nodejs";
export const maxDuration = 60;

// Vercel caps request bodies at 4.5 MB; the client drops covers above this.
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const lower = (value) => String(value).toLowerCase();
// Never shrink what the account already holds, even if it is past a limit.
const room = (current, limit) => Math.max(limit, Array.isArray(current) ? current.length : 0);
const playlistKey = (name, songs) => `${name.toLowerCase()}\u0000${songs.join(",")}`;

// Restores the library from a HeyKasa export into the signed-in account. It only
// adds: nothing already in the account is removed or replaced (settings aside),
// so running it twice with the same file changes nothing the second time.
export async function POST(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { user, userData } = await getAuthenticatedAccount(request);
    const limit = await isRateLimited(`account:restore:${user._id}`, { windowMs: 60 * 60_000, max: 5 });
    if (limit.limited) {
      return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter, message: "Too many restores. Please try again later." });
    }

    let plan;
    try {
      plan = planAccountRestore(await readRequestJson(request, { maxBytes: MAX_IMPORT_BYTES }));
    } catch (error) {
      if (error instanceof RestoreFileError) return apiError("VALIDATION_ERROR", { message: error.message });
      throw error;
    }

    // Covers are re-encoded like uploads; one that fails is dropped, not fatal.
    for (const playlist of plan.playlists) {
      playlist.coverImage = playlist.coverImage ? await validatedCover(playlist.coverImage).catch(() => "") : "";
    }

    // Only public playlists by other people can be liked again.
    const likedIds = plan.likedPlaylistIds.length
      ? (await Playlist.find({ _id: { $in: plan.likedPlaylistIds }, visibility: "public", user: { $ne: user._id } })
        .select("_id").lean()).map((playlist) => String(playlist._id))
      : [];

    const before = await UserData.findById(userData._id).select("favourites followedArtists likedPlaylists songHistory").lean();
    await mutateDocument(UserData, userData._id, (current) => {
      const favourites = mergeUnique(current.favourites, plan.favourites, room(current.favourites, RESTORE_LIMITS.favourites));
      const history = [...(current.songHistory || []), ...plan.history]
        .sort((a, b) => (Date.parse(b?.playedAt) || 0) - (Date.parse(a?.playedAt) || 0));
      return {
        favourites,
        favouriteAddedAt: dateMapForMembers(favourites, { ...plan.favouriteAddedAt, ...(current.favouriteAddedAt || {}) }),
        favouriteDurations: durationMapForMembers(favourites, current.favouriteDurations),
        songHistory: mergeUnique([], history, room(current.songHistory, RESTORE_LIMITS.history), (entry) => entry?.id),
        searches: mergeUnique(current.searches, plan.searches, room(current.searches, RESTORE_LIMITS.searches), lower),
        followedArtists: mergeUnique(current.followedArtists, plan.followedArtists, room(current.followedArtists, RESTORE_LIMITS.followedArtists), lower),
        followedArtistsMeta: mergeUnique(current.followedArtistsMeta, plan.followedArtistsMeta,
          room(current.followedArtistsMeta, RESTORE_LIMITS.followedArtists), (artist) => artist?.channelId || lower(artist?.name || "")),
        notInterested: mergeUnique(current.notInterested, plan.notInterested, room(current.notInterested, RESTORE_LIMITS.notInterested)),
        genres: mergeUnique(current.genres, plan.genres, room(current.genres, RESTORE_LIMITS.labels), lower),
        tags: mergeUnique(current.tags, plan.tags, room(current.tags, RESTORE_LIMITS.labels), lower),
        language: mergeUnique(current.language, plan.language, room(current.language, RESTORE_LIMITS.languages), lower),
        settings: { ...(current.settings || {}), ...plan.settings },
        // Current saves win over the file: only pairs the account lacks are added.
        transitions: plan.transitions.filter((entry) => !(current.transitions || []).some((item) => item.from === entry.from && item.to === entry.to))
          .reduce((kept, entry) => upsertTransition(kept, entry), current.transitions || []),
        ...(plan.explicitContent === undefined ? {} : { explicitContent: plan.explicitContent }),
      };
    });

    let createdPlaylists = 0;
    let skippedPlaylists = 0;
    if (plan.playlists.length || likedIds.length) {
      await User.db.transaction(async (session) => {
        createdPlaylists = 0;
        const profile = await UserData.findById(userData._id).select("playlists likedPlaylists").session(session);
        if (!profile) throw new Error("Profile missing");
        // Likes live on both sides (profile list and playlist.likedBy), as in the like route.
        const likedPlaylists = mergeUnique((profile.likedPlaylists || []).map(String), likedIds,
          room(profile.likedPlaylists, RESTORE_LIMITS.likedPlaylists));
        const newLikes = likedPlaylists.slice((profile.likedPlaylists || []).length);
        if (newLikes.length) {
          await UserData.updateOne({ _id: profile._id }, { $set: { likedPlaylists }, $inc: { __v: 1 } }, { session });
          await Playlist.updateMany({ _id: { $in: newLikes } }, { $addToSet: { likedBy: user._id }, $inc: { __v: 1 } }, { session });
        }
        const owned = await Playlist.find({ user: user._id }).select("name songs").session(session).lean();
        const seen = new Set(owned.map((playlist) => playlistKey(playlist.name || "", playlist.songs || [])));
        const fresh = plan.playlists.filter((playlist) => {
          const key = playlistKey(playlist.name, playlist.songs);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const toCreate = fresh.slice(0, Math.max(0, RESTORE_LIMITS.playlists - (profile.playlists || []).length));
        skippedPlaylists = plan.playlists.length - toCreate.length;
        if (!toCreate.length) return;
        const now = new Date().toISOString();
        const docs = toCreate.map(({ songs, songAddedAt, ...fields }) => ({
          ...fields,
          user: user._id,
          ...playlistItemChanges({}, songs.map((id) => ({
            entryId: randomUUID(), id, addedAt: songAddedAt[id] ? new Date(songAddedAt[id]).toISOString() : now,
          }))),
        }));
        const created = await Playlist.create(docs, { session, ordered: true });
        createdPlaylists = created.length;
        await UserData.updateOne({ _id: profile._id }, {
          $set: { playlists: [...(profile.playlists || []), ...created.map((playlist) => playlist._id)] }, $inc: { __v: 1 },
        }, { session });
      });
    }

    const after = await UserData.findById(userData._id).select("favourites followedArtists likedPlaylists songHistory").lean();
    const added = (field) => Math.max(0, (after?.[field]?.length || 0) - (before?.[field]?.length || 0));
    return NextResponse.json({
      success: true,
      message: "Your library was restored.",
      data: {
        favourites: added("favourites"),
        followedArtists: added("followedArtists"),
        likedPlaylists: added("likedPlaylists"),
        history: added("songHistory"),
        playlists: createdPlaylists,
        skippedPlaylists,
        settings: Object.keys(plan.settings).length,
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, "Restore account data");
  }
}
