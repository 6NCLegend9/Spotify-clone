import { NextResponse } from "next/server";
import { getClientKey, isRateLimited } from "@/utils/rateLimit";
import { apiError, handleApiError } from "@/utils/apiResponse";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { songAlternates } from "@/utils/catalogPlayback.mjs";

export const runtime = "nodejs";
export const maxDuration = 10;

// Other videos of the same song, for the player when a video can't play (errors 100/101/150).
export async function GET(request) {
  try {
    const limit = await isRateLimited(getClientKey(request, "catalog-alternates"), { windowMs: 60_000, max: 30, storage: "memory" });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const id = request.nextUrl.searchParams.get("id")?.trim() || "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return apiError("VALIDATION_ERROR", { message: "A valid video id is required." });
    // source tells the player whether it may fall back to a search ("off": YouTube mode only).
    const enabled = catalogEnabled();
    const tracks = enabled ? await songAlternates(id) : [];
    return NextResponse.json({ tracks, source: enabled ? "catalog" : "off" }, { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } });
  } catch (error) {
    return handleApiError(error, "Song alternates");
  }
}
