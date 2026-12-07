import { NextResponse } from "next/server";
import { fetchYouTubeMusicRadio } from "@/utils/youtubeApi";
import { filterDiscoveryMusicResults } from "@/utils/officialMusicSearch.mjs";
import { getClientKey, isRateLimited } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";

export const runtime = "nodejs";
export const maxDuration = 15;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// Similar songs for autoplay, from YouTube Music's radio for the seed track.
export async function GET(request) {
  try {
    const limit = await isRateLimited(getClientKey(request, "youtube-radio"), { windowMs: 60_000, max: 30 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    if (!VIDEO_ID.test(id)) {
      return apiError("VALIDATION_ERROR", { message: "A valid video id is required." });
    }
    const { tracks } = await fetchYouTubeMusicRadio(id);
    const results = filterDiscoveryMusicResults(tracks.map((track) => ({
      id: track.id,
      type: "video",
      title: track.title,
      channel: track.channel,
      channelId: track.channelId,
      thumbnail: track.thumbnail,
      duration: track.duration,
      ...(track.artists?.[0]?.name ? { artist: track.artists[0].name } : {}),
    })));
    return NextResponse.json({ results, source: "youtube-music-radio" }, {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return handleApiError(error, "YouTube music radio");
  }
}
