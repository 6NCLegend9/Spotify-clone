import { isTrustedRequestOrigin } from "@/utils/trustedOrigin";
import { NextResponse } from "next/server";
import UserData from "@/models/UserData";
import { EQ_PRESET_BANDS, migrateEqBands } from "@/utils/eqPresets";
import { isRateLimited } from "@/utils/rateLimit";
import {
  ApiRouteError,
  apiError,
  handleApiError,
  readRequestJson,
} from "@/utils/apiResponse";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { migrateLegacySettings, SUPPORTED_USER_SETTING_KEYS } from "@/utils/settingsMigration.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

const allowedKeys = SUPPORTED_USER_SETTING_KEYS;
const booleanKeys = new Set([
  "dataSaver", "audioOnly", "wifiOnlyDownloads", "monoAudio", "normalizeLoudness", "explicitContent",
  "privateSession", "listeningInsights", "syncedLyrics", "pictureInPicture",
  "keyboardShortcuts", "captions", "fadeEnabled",
  "discordPresence", "discordPresenceConsent", "browserNotifications",
]);
const enumValues = {
  normalization: new Set(["quiet", "normal", "loud"]),
};
const eqPresets = new Set([...Object.keys(EQ_PRESET_BANDS), "Custom"]);

function invalidSetting(message) {
  throw new ApiRouteError("VALIDATION_ERROR", { message });
}

function validatedSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalidSetting("Settings must be provided as an object.");
  }

  const migratedValue = migrateLegacySettings(value);
  const settings = {};
  for (const key of allowedKeys) {
    if (migratedValue[key] === undefined) continue;
    const setting = migratedValue[key];

    if (booleanKeys.has(key)) {
      if (typeof setting !== "boolean") invalidSetting(`${key} must be true or false.`);
    } else if (enumValues[key]) {
      if (typeof setting !== "string" || !enumValues[key].has(setting)) {
        invalidSetting(`${key} has an unsupported value.`);
      }
    } else if (key === "eqPreset") {
      if (typeof setting !== "string" || !eqPresets.has(setting)) {
        invalidSetting("eqPreset has an unsupported value.");
      }
    } else if (key === "eqBands") {
      if (
        !Array.isArray(setting)
        || ![5, 6].includes(setting.length)
        || setting.some((band) => !Number.isFinite(band) || band < -12 || band > 12)
      ) {
        invalidSetting("eqBands must contain five or six numbers between -12 and 12.");
      }
      settings[key] = migrateEqBands(setting);
      continue;
    } else if (
      key === "masterVolume"
      && (!Number.isFinite(setting) || setting < 0 || setting > 1)
    ) {
      invalidSetting("masterVolume must be a number between 0 and 1.");
    } else if (
      key === "fadeSeconds"
      && (!Number.isFinite(setting) || setting < 0 || setting > 12)
    ) {
      invalidSetting("fadeSeconds must be a number between 0 and 12.");
    } else if (
      key === "crossfadeSeconds"
      && (!Number.isFinite(setting) || setting < 0 || setting > 6)
    ) {
      invalidSetting("crossfadeSeconds must be a number between 0 and 6.");
    }

    settings[key] = setting;
  }
  return settings;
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
    const { userData: accountData, email } = await getAuthenticatedAccount(request);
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
    const settings = validatedSettings(body.settings);
    const userData = await UserData.findByIdAndUpdate(
      accountData._id,
      { $set: { ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [`settings.${key}`, value])),
        ...(settings.listeningInsights === false ? { listeningEvents: [] } : {}) }, $inc: { __v: 1 } },
      { new: true, runValidators: true },
    ).select("settings").lean();
    if (!userData) {
      return apiError("NOT_FOUND", { message: "User profile not found." });
    }
    return NextResponse.json({ success: true, settings: migrateLegacySettings(userData.settings || {}) });
  } catch (error) {
    return handleApiError(error, "Update settings");
  }
}
