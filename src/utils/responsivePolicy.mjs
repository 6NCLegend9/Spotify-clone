export const PHONE_PORTRAIT_QUERY = "(max-width: 767px)";
export const PHONE_LANDSCAPE_QUERY =
  "(orientation: landscape) and (pointer: coarse) and (max-height: 540px) and (max-width: 1100px)";
export const PHONE_QUERY = `${PHONE_PORTRAIT_QUERY}, ${PHONE_LANDSCAPE_QUERY}`;
export const COMPACT_TOUCH_QUERY =
  `${PHONE_QUERY}, (pointer: coarse) and (max-width: 1180px)`;

function finiteDimension(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

// Android WebView can report a fine pointer when a mouse is attached (including
// an emulator). A native phone still needs its phone navigation after rotation.
// Use the app marker and physical CSS screen size so a tablet's short window or
// keyboard does not turn its workspace into a phone layout.
export function isNativeAndroidPhone({ userAgent = "", screenWidth, screenHeight, width, height } = {}) {
  if (!/Android/i.test(userAgent) || !/Mobile/i.test(userAgent) || !/\bHayKasaAndroid\//.test(userAgent)) return false;
  const screenW = finiteDimension(screenWidth), screenH = finiteDimension(screenHeight);
  const shortSide = screenW && screenH ? Math.min(screenW, screenH) : Math.min(finiteDimension(width), finiteDimension(height));
  return shortSide > 0 && shortSide <= 600;
}

export function nativeAndroidPhoneLayout(viewport = {}) {
  return isNativeAndroidPhone(viewport)
    && finiteDimension(viewport.width) > 0 && finiteDimension(viewport.height) > 0
    && finiteDimension(viewport.width) <= 1100
    && (finiteDimension(viewport.width) <= 767 || finiteDimension(viewport.height) <= 600);
}

export function initialMediaQueryMatch(query, matchMedia) {
  if (typeof query !== "string" || !query.trim() || typeof matchMedia !== "function") return false;
  try {
    return matchMedia(query).matches === true;
  } catch {
    return false;
  }
}
