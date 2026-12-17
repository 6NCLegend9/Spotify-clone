import { NextResponse } from "next/server";
import { fetchYouTubeArtistSections, searchChannelsViaInnertube } from "@/utils/youtubeApi";
import { getClientKey, isRateLimited, rateLimitUserId } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { ARTIST_ID_PATTERN } from "@/utils/artistNavigation.mjs";
import { catalogEnabled, searchArtists } from "@/utils/catalog.mjs";
import { artistSections } from "@/utils/catalogArtists.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

export async function GET(request) {
  try {
    const userId = await rateLimitUserId(request);
    const limit = await isRateLimited(getClientKey(request, "", userId), { windowMs: 60_000, max: 30 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    // A credit read from a song title has no channel: its picture comes from a channel search by name.
    const name = request.nextUrl.searchParams.get("name")?.trim().slice(0, 120) || "";
    const catalog = catalogEnabled();
    if (!id && name) {
      let thumbnail;
      // Catalog mode: the top artist match, pictured by their most popular song.
      if (catalog) thumbnail = (await searchArtists(name))[0]?.thumbnail || "";
      else {
        const thumbs = (await searchChannelsViaInnertube(name, 1)).data?.items?.[0]?.snippet?.thumbnails || {};
        thumbnail = thumbs.high?.url || thumbs.medium?.url || thumbs.default?.url || "";
      }
      return NextResponse.json({ artist: { thumbnail } }, {
        headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" },
      });
    }
    if (!(catalog ? ARTIST_ID_PATTERN : /^UC[A-Za-z0-9_-]{20,24}$/).test(id)) {
      return apiError("VALIDATION_ERROR", { message: "A valid artist id is required." });
    }
    const sections = catalog ? await artistSections(id) : await fetchYouTubeArtistSections(id);
    if (!sections) return apiError("NOT_FOUND", { message: "This artist isn't in HeyKasa yet." });
    return NextResponse.json(sections, {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return handleApiError(error, "Artist music catalog");
  }
}
