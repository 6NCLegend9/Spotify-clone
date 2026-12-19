import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";
import { apiError, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { authSecret } from "@/utils/authToken";
import { jamPublicKey, signJamEvent } from "@/utils/jamSigning";
import { isRateLimited } from "@/utils/rateLimit";
import { remoteCommand, remotePresence } from "@/utils/remote.mjs";
import { getSessionUser } from "@/utils/sessionAuth";
import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";

export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "private, no-store" };

// One secret realtime channel per account. Its name can't be guessed from the account id.
function channelFor(userId) {
  const secret = authSecret();
  if (!secret) throw new Error("Remote is not configured");
  return `remote-${createHmac("sha256", secret).update(`heykasa:remote:v1:${userId}`).digest("hex").slice(0, 32)}`;
}

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return apiError("UNAUTHORIZED");
    // The phone apps join the same realtime channel; the URL and anon key are the public values the website ships.
    const url = String(process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
    const key = String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
    return NextResponse.json({ success: true, channel: channelFor(String(user._id)), publicKey: jamPublicKey(),
      ...(url && key ? { realtime: { url, key } } : {}) }, { headers: NO_STORE });
  } catch (error) { return handleApiError(error, "open remote"); }
}

export async function POST(request) {
  try {
    if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
    const user = await getSessionUser(request);
    if (!user) return apiError("UNAUTHORIZED");
    const limited = await isRateLimited(`remote:${user._id}`, { windowMs: 60_000, max: 120 });
    if (limited.limited) return apiError("RATE_LIMITED", { retryAfter: limited.retryAfter });
    // A transfer of 100 songs is under 2 KB; nothing a device sends needs more.
    const body = await readRequestJson(request, { maxBytes: 8_192 });
    const payload = body.event === "presence" ? remotePresence(body.payload) : body.event === "command" ? remoteCommand(body.payload) : null;
    if (!payload) return apiError("VALIDATION_ERROR", { message: "That remote message isn't valid." });
    const userId = String(user._id);
    return NextResponse.json({ success: true, data: signJamEvent({ roomId: channelFor(userId), event: body.event, senderId: `${userId}:${payload.deviceId}`, role: "owner", payload }) }, { headers: NO_STORE });
  } catch (error) { return handleApiError(error, "send remote message"); }
}
