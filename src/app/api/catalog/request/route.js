import SongRequest from "@/models/SongRequest";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { apiError, apiSuccess, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { isRateLimited } from "@/utils/rateLimit";
import { requestQueryKey } from "@/utils/catalogShape.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const headers = { "Cache-Control": "private, no-store" };

// "Request this song": a search the catalog could not answer, filled by the catalog import job.
export async function POST(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { user } = await getAuthenticatedAccount(request);
    const limit = await isRateLimited(`song-request:${user._id}`, { windowMs: 24 * 60 * 60_000, max: 20 });
    if (limit.limited) {
      return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter, message: "You have requested a lot of songs today. Try again tomorrow." });
    }
    const body = await readRequestJson(request, { maxBytes: 2048 });
    const query = String(body?.query ?? "").normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (query.length < 2 || query.length > 200) {
      return apiError("VALIDATION_ERROR", { message: "Type the song and artist, 2 to 200 characters." });
    }
    try {
      // One request per user and song: asking again changes nothing.
      await SongRequest.updateOne(
        { user: user._id, queryKey: requestQueryKey(query) },
        { $setOnInsert: { query, status: "open" } },
        { upsert: true, runValidators: true },
      );
    } catch (error) {
      if (error?.code !== 11000) throw error; // two requests at once: the other one saved it
    }
    return apiSuccess({ requested: true }, { headers, message: "Song requested" });
  } catch (error) {
    return handleApiError(error, "Request a song");
  }
}
