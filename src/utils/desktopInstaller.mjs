export const DESKTOP_INSTALLER_APP_PATH = "/api/desktop/download";
export const DESKTOP_INSTALLER_PUBLIC_NAME = "HeyKasa-Setup-x64.exe";
// Releases made before the rename used this name; installed apps may still ask for it.
export const DESKTOP_INSTALLER_LEGACY_NAME = "HayKasa-Setup-x64.exe";

export function desktopAppDownloadUrl(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === DESKTOP_INSTALLER_APP_PATH) return DESKTOP_INSTALLER_APP_PATH;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}
