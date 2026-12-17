function cleanText(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Whole seconds, 0..86400; anything else is left out so the mini player draws no progress line.
function seconds(value) {
  return Number.isFinite(value) ? Math.min(86400, Math.max(0, Math.floor(value))) : undefined;
}

// "Your files" covers arrive as a small canvas-made data: image (160px JPEG, about 10 KB).
// Only base64 PNG/JPEG/WebP within the cap passes: never SVG, text or another scheme.
const LOCAL_ARTWORK = /^data:image\/(?:png|jpeg|webp);base64,(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export const LOCAL_ARTWORK_MAX_LENGTH = 200_000;
export function isLocalArtwork(value) {
  return typeof value === "string" && value.length <= LOCAL_ARTWORK_MAX_LENGTH && LOCAL_ARTWORK.test(value);
}

function cleanArtwork(value) {
  if (isLocalArtwork(value)) return value;
  const artwork = String(value || "").slice(0, 600).trim();
  return /^https:\/\//i.test(artwork) ? artwork.slice(0, 500) : "";
}

export function sanitizePlaybackState(value) {
  if (!value || typeof value !== "object") {
    return {
      hasTrack: false,
      playing: false,
      canPlay: false,
      canSkip: false,
      canPrev: false,
      title: "",
      artist: "",
      artwork: "",
    };
  }
  const hasTrack = value.hasTrack === true;
  const position = seconds(value.position);
  const duration = seconds(value.duration);
  return {
    ...(position === undefined ? {} : { position }),
    ...(duration === undefined ? {} : { duration }),
    hasTrack,
    playing: value.playing === true,
    canPlay: hasTrack && value.canPlay === true,
    canSkip: hasTrack && value.canSkip === true,
    canPrev: hasTrack && value.canPrev === true,
    title: cleanText(value.title, 120),
    artist: cleanText(value.artist, 120),
    artwork: cleanArtwork(value.artwork),
  };
}

// True when only the progress moved, so the title, tray, thumbar and accent need no refresh.
export function onlyProgressChanged(previous, next) {
  return Object.keys(next).every((key) => key === "position" || key === "duration" || previous?.[key] === next[key]);
}

export function isPlaybackCommand(value) {
  return value === "play-pause" || value === "skip" || value === "prev";
}
