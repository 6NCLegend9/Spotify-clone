import { NextResponse } from "next/server";
import { fetchYouTubeMusicAlbum } from "@/utils/youtubeApi";
import { isMusicAlbumId } from "@/utils/artistMusicCatalog.mjs";
import { getClientKey, isRateLimited, rateLimitUserId } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { catalogAlbum } from "@/utils/catalogArtists.mjs";
import { isMbid } from "@/utils/catalogShape.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

export async function GET(request) {
  try {
    const userId = await rateLimitUserId(request);
    const limit = await isRateLimited(getClientKey(request, "", userId), { windowMs: 60_000, max: 30 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    const catalog = catalogEnabled();
    // Catalog releases are MusicBrainz release IDs.
    if (!(catalog ? isMbid(id) : isMusicAlbumId(id))) {
      return apiError("VALIDATION_ERROR", { message: "A valid release id is required." });
    }
    const release = catalog ? await catalogAlbum(id) : await fetchYouTubeMusicAlbum(id);
    if (!release) return apiError("NOT_FOUND", { message: "This release isn't in HeyKasa yet." });
    return NextResponse.json(release, {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return handleApiError(error, "YouTube music release");
  }
}
