import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import UserData from "@/models/UserData";
import { mutateDocument } from "@/utils/documentMutation.mjs";
import { apiError, apiSuccess, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { isRateLimited } from "@/utils/rateLimit";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { parseTransition, parseTransitionPair, publicTransitions, removeTransition, upsertTransition } from "@/utils/transitionStore.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const NO_STORE = { "Cache-Control": "private, no-store" };

// The signed-in user's saved song-to-song transitions.
export async function GET(request) {
  try {
    const { userData } = await getAuthenticatedAccount(request);
    return apiSuccess(publicTransitions(userData.transitions), { headers: NO_STORE });
  } catch (error) { return handleApiError(error, "Read transitions"); }
}

function write(parse, change, message) {
  return async (request) => {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    try {
      const { user, userData } = await getAuthenticatedAccount(request);
      const limit = await isRateLimited(`transitions:${user._id}`, { windowMs: 900_000, max: 120 });
      if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
      const entry = parse(await readRequestJson(request));
      if (!entry) return apiError("VALIDATION_ERROR", { message: "Choose two songs and a valid transition." });
      const updated = await mutateDocument(UserData, userData._id, (current) => {
        const transitions = change(current.transitions, entry);
        return transitions && { transitions };
      });
      return apiSuccess(publicTransitions(updated.transitions), { headers: NO_STORE, message });
    } catch (error) { return handleApiError(error, "Update transitions"); }
  };
}

export const PUT = write(parseTransition, upsertTransition, "Transition saved");
export const DELETE = write(parseTransitionPair, removeTransition, "Transition reset");
