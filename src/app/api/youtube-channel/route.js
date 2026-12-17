import { NextResponse } from "next/server";
import { fetchYouTubeChannel, hasYouTubeApiKey } from "@/utils/youtubeApi";
import { getClientKey, isRateLimited, rateLimitUserId } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { ARTIST_ID_PATTERN } from "@/utils/artistNavigation.mjs";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { artistChannel } from "@/utils/catalogArtists.mjs";

export const runtime = "nodejs";
export const maxDuration = 30;

const CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{20,24}$/;

export async function GET(request) {
  try {
    const userId = await rateLimitUserId(request);
    const rateLimit = await isRateLimited(getClientKey(request, "", userId), { windowMs: 60_000, max: 30 });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "Too many requests. Please slow down and try again shortly.",
      });
    }

    const catalog = catalogEnabled();
    if (!catalog && !hasYouTubeApiKey()) {
      return apiError("SERVICE_UNAVAILABLE", {
        message: "Artist pages are not configured.",
      });
    }

    const channelId = request.nextUrl.searchParams.get("id")?.trim() || "";
    const name = request.nextUrl.searchParams.get("name")?.trim().slice(0, 120) || "";
    const pageToken = request.nextUrl.searchParams.get("pageToken")?.trim() || "";
    if (!(catalog ? ARTIST_ID_PATTERN : CHANNEL_ID_PATTERN).test(channelId)) {
      return apiError("VALIDATION_ERROR", { message: "A valid artist id is required." });
    }

    // Catalog mode answers old UC links with the artist's MBID, so the page can move to it.
    const result = catalog ? await artistChannel(channelId) : await fetchYouTubeChannel(channelId, {
      name,
      maxResults: 50,
      pageToken,
    });
    if (!result) return apiError("NOT_FOUND", { message: "This artist isn't in HeyKasa yet." });
    const { artist, tracks, nextPageToken } = result;
    return NextResponse.json(
      { artist, tracks, nextPageToken: nextPageToken || "" },
      {
        headers: {
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, "YouTube channel");
  }
}
