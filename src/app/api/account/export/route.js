import { NextResponse } from "next/server";
import { getSessionUser } from "@/utils/sessionAuth";
import UserData from "@/models/UserData";
import Playlist from "@/models/Playlist";
import Genre from "@/models/Genre";
import SongRequest from "@/models/SongRequest";
import JamRoom from "@/models/JamRoom";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { isRateLimited } from "@/utils/rateLimit";
import { retainedListeningEvents } from "@/utils/listeningInsights.mjs";
import { invitedPlaylistFilter, invitesForUser } from "@/utils/playlistAccess.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return apiError("UNAUTHORIZED");
    const userEmail = user.email;

    const rateLimit = await isRateLimited(`export-account:${userEmail}`, {
      windowMs: 60_000,
      max: 5,
    });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", { retryAfter: rateLimit.retryAfter });
    }

    const [userData, playlists, personalGenres, songRequests, jamRooms, invited] = await Promise.all([
      user.userData ? UserData.findById(user.userData).lean() : Promise.resolve(null),
      Playlist.find({ user: user._id }).lean(),
      Genre.find({ scope: "personal", ownerId: user._id }).select("displayName parentId category createdAt updatedAt").lean(),
      SongRequest.find({ user: user._id }).select("query status songId createdAt -_id").lean(),
      JamRoom.find({ hostId: String(user._id) }).select("name persistent savedQueue savedTrack startedAt hostSeenAt -_id").lean(),
      Playlist.find(invitedPlaylistFilter(user._id)).select("name user pendingCollaborators").populate("user", "userName").limit(50).lean(),
    ]);

    const exportPayload = {
      formatVersion: 2,
      exportedAt: new Date().toISOString(),
      account: {
        userName: user.userName,
        email: user.email,
        imageUrl: user.imageUrl,
        isVerified: user.isVerified,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      profile: userData
        ? {
            favourites: userData.favourites,
            favouriteAddedAt: userData.favouriteAddedAt,
            songHistory: userData.songHistory,
            completedPlays: userData.completedPlays,
            skippedTracks: userData.skippedTracks,
            notInterested: userData.notInterested,
            snoozedTracks: userData.snoozedTracks,
            snoozedUntil: userData.snoozedUntil,
            transitions: userData.transitions || [],
            listeningEvents: retainedListeningEvents(userData.listeningEvents),
            yearStats: userData.yearStats || [],
            friends: (userData.friends || []).map(String),
            friendCode: userData.friendCode || "",
            favouriteDurations: userData.favouriteDurations || {},
            searches: userData.searches,
            genres: userData.genres,
            followedArtists: userData.followedArtists,
            followedArtistsMeta: userData.followedArtistsMeta,
            seenNotificationIds: userData.seenNotificationIds,
            genreIds: userData.genreIds,
            likedPlaylists: userData.likedPlaylists,
            explicitContent: userData.explicitContent,
            settings: userData.settings,
            createdAt: userData.createdAt,
            updatedAt: userData.updatedAt,
          }
        : null,
      songRequests: songRequests || [],
      jamRooms: (jamRooms || []).map((room) => ({
        name: room.name || "",
        persistent: room.persistent === true,
        savedQueue: room.savedQueue || [],
        savedTrack: room.savedTrack || null,
        createdAt: Number.isFinite(room.startedAt) ? new Date(room.startedAt).toISOString() : null,
        updatedAt: room.hostSeenAt || null,
      })),
      playlists: (playlists || []).map((playlist) => ({
        id: playlist._id,
        name: playlist.name,
        description: playlist.description,
        songs: playlist.songs,
        songAddedAt: playlist.songAddedAt,
        visibility: playlist.visibility,
        category: playlist.category,
        subgenre: playlist.subgenre,
        pinned: playlist.pinned,
        folder: playlist.folder || "",
        smartShuffle: playlist.smartShuffle,
        mix: playlist.mix,
        coverImage: playlist.coverImage,
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt,
      })),
      // Invites you have not answered yet. Invites you sent are not listed: they name other people's accounts.
      playlistInvites: invitesForUser(invited, user._id),
      personalGenres: personalGenres.map(({ _id, displayName, parentId, createdAt, updatedAt }) => ({ id: _id, displayName, parentId, createdAt, updatedAt })),
    };

    return new NextResponse(JSON.stringify(exportPayload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="heykasa-account-data.json"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleApiError(error, "Account export");
  }
}
