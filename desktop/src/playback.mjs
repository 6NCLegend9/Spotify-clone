function cleanText(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Whole seconds, 0..86400; anything else is left out so the mini player draws no progress line.
function seconds(value) {
  return Number.isFinite(value) ? Math.min(86400, Math.max(0, Math.floor(value))) : undefined;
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
  const artwork = String(value.artwork || "").trim();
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
    artwork: /^https:\/\//i.test(artwork) ? artwork.slice(0, 500) : "",
  };
}

// True when only the progress moved, so the title, tray, thumbar and accent need no refresh.
export function onlyProgressChanged(previous, next) {
  return Object.keys(next).every((key) => key === "position" || key === "duration" || previous?.[key] === next[key]);
}

export function isPlaybackCommand(value) {
  return value === "play-pause" || value === "skip" || value === "prev";
}
