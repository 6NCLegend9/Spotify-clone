import { apiError, apiSuccess, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { getClientKey, isRateLimited } from "@/utils/rateLimit";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { markVideoDead } from "@/utils/catalogPlayback.mjs";

export const runtime = "nodejs";
export const maxDuration = 10;

// The player reports a video that failed with YouTube error 100/101/150. Nothing changes unless
// YouTube's own oEmbed confirms the video is gone or not embeddable, so a report can't hide a song.
export async function POST(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const limit = await isRateLimited(getClientKey(request, "catalog-broken"), { windowMs: 60 * 60_000, max: 20 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const { id } = await readRequestJson(request, { maxBytes: 256 });
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(id)) return apiError("VALIDATION_ERROR");
    const marked = catalogEnabled() ? await markVideoDead(id) : false;
    return apiSuccess({ marked }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, "Report a video");
  }
}
