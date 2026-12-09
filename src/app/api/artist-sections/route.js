import { NextResponse } from "next/server";
import { fetchYouTubeArtistSections, searchChannelsViaInnertube } from "@/utils/youtubeApi";
import { getClientKey, isRateLimited } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";

export const runtime = "nodejs";
export const maxDuration = 15;

export async function GET(request) {
  try {
    const limit = await isRateLimited(getClientKey(request), { windowMs: 60_000, max: 30 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    // A credit read from a song title has no channel: its picture comes from a channel search by name.
    const name = request.nextUrl.searchParams.get("name")?.trim().slice(0, 120) || "";
    if (!id && name) {
      const thumbs = (await searchChannelsViaInnertube(name, 1)).data?.items?.[0]?.snippet?.thumbnails || {};
      return NextResponse.json({ artist: { thumbnail: thumbs.high?.url || thumbs.medium?.url || thumbs.default?.url || "" } }, {
        headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" },
      });
    }
    if (!/^UC[A-Za-z0-9_-]{20,24}$/.test(id)) {
      return apiError("VALIDATION_ERROR", { message: "A valid artist id is required." });
    }
    return NextResponse.json(await fetchYouTubeArtistSections(id), {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return handleApiError(error, "Artist music catalog");
  }
}
