import { EQ_PRESET_BANDS, migrateEqBands } from "./eqPresets.js";
import { isEqualizerSetting, normalizeEqualizer } from "./equalizer.mjs";
import { migrateLegacySettings, SUPPORTED_USER_SETTING_KEYS } from "./settingsMigration.mjs";
import { TRANSITION_STYLES } from "./transitions.mjs";

// Shared by the settings API and account restore so both accept exactly the
// same values. `fail(message)` must throw.
const allowedKeys = SUPPORTED_USER_SETTING_KEYS;
const booleanKeys = new Set([
  "dataSaver", "audioOnly", "wifiOnlyDownloads", "monoAudio", "normalizeLoudness", "explicitContent",
  "privateSession", "listeningInsights", "syncedLyrics", "pictureInPicture",
  "keyboardShortcuts", "captions", "fadeEnabled",
  "discordPresence", "discordPresenceConsent", "browserNotifications", "shareListening",
]);
const enumValues = {
  normalization: new Set(["quiet", "normal", "loud"]),
  kasaMixBlend: new Set(["familiar", "balanced", "new"]),
  transitionStyle: new Set(TRANSITION_STYLES),
};
const eqPresets = new Set([...Object.keys(EQ_PRESET_BANDS), "Custom"]);

export function validatedSettings(value, invalidSetting) {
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
    } else if (key === "equalizer") {
      if (!isEqualizerSetting(setting)) {
        invalidSetting("equalizer must be on or off, use a known preset and have six bands between -12 and 12.");
      }
      settings[key] = normalizeEqualizer(setting);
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
    } else if (key === "kasaMixLength") {
      if (![25, 50, 100].includes(setting)) invalidSetting("kasaMixLength must be 25, 50 or 100.");
    } else if (key === "kasaMixSkipArtists") {
      if (!Array.isArray(setting) || setting.length > 20
        || setting.some((name) => typeof name !== "string" || !name.trim() || name.length > 120)) {
        invalidSetting("kasaMixSkipArtists must be up to 20 artist names.");
      }
      settings[key] = [...new Set(setting.map((name) => name.trim()))];
      continue;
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
