import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { NextResponse } from "next/server";
import UserData from "@/models/UserData";
import { isRateLimited } from "@/utils/rateLimit";
import {
  ApiRouteError,
  apiError,
  handleApiError,
  readRequestJson,
} from "@/utils/apiResponse";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { migrateLegacySettings } from "@/utils/settingsMigration.mjs";
import { validatedSettings } from "@/utils/userSettingsValidation.mjs";
import { deleteWeekPulseMarkers } from "@/utils/weekPulseStore.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

function invalidSetting(message) {
  throw new ApiRouteError("VALIDATION_ERROR", { message });
}

export async function GET(request) {
  try {
    const account = await getAuthenticatedAccount(request, { optional: true });
    const headers = { "Cache-Control": "private, no-store" };
    if (!account) return NextResponse.json({ authenticated: false, settings: null }, { headers });
    const { userData } = account;
    return NextResponse.json({ authenticated: true, settings: migrateLegacySettings(userData?.settings || {}), genres: userData?.genres || [] }, { headers });
  } catch (error) {
    return handleApiError(error, "Load settings");
  }
}

export async function PUT(request) {
  if (!isTrustedRequestOrigin(request)) return apiError("FORBIDDEN");
  try {
    const { user, userData: accountData, email } = await getAuthenticatedAccount(request);
    const rateLimit = await isRateLimited(`settings:${email}`, {
      windowMs: 15 * 60_000,
      max: 60,
    });
    if (rateLimit.limited) {
      return apiError("RATE_LIMITED", {
        retryAfter: rateLimit.retryAfter,
        message: "Too many settings updates. Please wait before trying again.",
      });
    }

    const body = await readRequestJson(request);
    const settings = validatedSettings(body.settings, invalidSetting);
    const userData = await UserData.findByIdAndUpdate(
      accountData._id,
      { $set: { ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [`settings.${key}`, value])),
        ...(settings.listeningInsights === false ? { listeningEvents: [], yearStats: [] } : {}) }, $inc: { __v: 1 } },
      { returnDocument: "after", runValidators: true },
    ).select("settings").lean();
    if (!userData) {
      return apiError("NOT_FOUND", { message: "User profile not found." });
    }
    if (settings.listeningInsights === false) await deleteWeekPulseMarkers(String(user._id));
    return NextResponse.json({ success: true, settings: migrateLegacySettings(userData.settings || {}) });
  } catch (error) {
    return handleApiError(error, "Update settings");
  }
}
