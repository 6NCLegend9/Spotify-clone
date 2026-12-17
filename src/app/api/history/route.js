import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { NextResponse } from "next/server";
import { apiError, handleApiError, readRequestJson } from "@/utils/apiResponse";
import { isRateLimited } from "@/utils/rateLimit";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import UserData from "@/models/UserData";
import { mutateDocument } from "@/utils/documentMutation.mjs";
import { allowlistedMediaUrl } from "@/utils/mediaUrl.mjs";
import { catalogEnabled } from "@/utils/catalog.mjs";
import { trackRef, withCatalogDetails } from "@/utils/catalogPlayback.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const MAX_HISTORY_ENTRIES = 100;
const NO_STORE = { "Cache-Control": "private, no-store" };
// In catalog mode history keeps IDs and dates; titles and pictures are read when shown. YouTube mode
// fills only entries stored without a title (a preview in catalog mode shares this database).
const shown = async (history) => {
  const entries = (Array.isArray(history) ? history : []).slice(0, MAX_HISTORY_ENTRIES);
  return withCatalogDetails(entries, { missingOnly: !catalogEnabled() });
};

export async function DELETE(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { userData, email } = await getAuthenticatedAccount(request);
    const limit = await isRateLimited(`history:${email}`, { windowMs: 60_000, max: 120 });
    if (limit.limited) return apiError("RATE_LIMITED", { retryAfter: limit.retryAfter });
    const body = await readRequestJson(request);
    if (typeof body.id !== "string" || !YOUTUBE_ID_PATTERN.test(body.id)) {
      return apiError("VALIDATION_ERROR", { message: "A valid track is required" });
    }
    const updated = await mutateDocument(UserData, userData._id, (current) => ({
      songHistory: (Array.isArray(current.songHistory) ? current.songHistory : []).filter((track) => track?.id !== body.id).slice(0, MAX_HISTORY_ENTRIES),
    }));
    return NextResponse.json({ success: true, data: await shown(updated.songHistory) }, { headers: NO_STORE });
  } catch (error) { return handleApiError(error, "delete history entry"); }
}

// Fetch the signed-in user's server-synced listening history.
export async function GET(request) {
  try {
    const { userData } = await getAuthenticatedAccount(request);
    return NextResponse.json({
      success: true,
      message: "History found",
      data: await shown(userData.songHistory),
    }, { headers: NO_STORE });
  } catch (e) {
    return handleApiError(e, "get history");
  }
}

// Record a played track in the signed-in user's server-synced listening history.
export async function POST(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { userData, email } = await getAuthenticatedAccount(request);
    const rateLimit = await isRateLimited(`history:${email}`, {
      windowMs: 60_000,
      max: 120,
    });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "Too many activity updates. Please slow down.",
      });
    }
    const body = await readRequestJson(request);
    const raw = body.entry;
    const clip = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    const entry = raw && typeof raw === "object" && !Array.isArray(raw) && typeof raw.id === "string"
      ? {
          id: raw.id.trim(),
          source: "youtube",
          playedAt: new Date().toISOString(),
          title: clip(raw.title, 200),
          channel: clip(raw.channel, 120),
          thumbnail: allowlistedMediaUrl(raw.thumbnail),
        }
      : null;
    if (!entry || !YOUTUBE_ID_PATTERN.test(entry.id)) {
      return apiError("VALIDATION_ERROR", {
        message: "A valid YouTube track entry is required",
      });
    }

    if (userData.settings?.privateSession) {
      return NextResponse.json({
        success: true,
        message: "Private session enabled; history not updated",
        data: await shown(userData.songHistory),
      }, { headers: NO_STORE });
    }
    const updated = await mutateDocument(UserData, userData._id, (current) => {
      if (current.settings?.privateSession) return null;
      const existing = Array.isArray(current.songHistory) ? current.songHistory : [];
      const stored = catalogEnabled() ? trackRef(entry) : entry;
      return { songHistory: [stored, ...existing.filter((song) => song?.id !== entry.id)].slice(0, MAX_HISTORY_ENTRIES) };
    }, { "settings.privateSession": { $ne: true } });
    return NextResponse.json({ success: true, message: "History updated", data: await shown(updated.songHistory) }, { headers: NO_STORE });
  } catch (e) {
    return handleApiError(e, "update history");
  }
}
