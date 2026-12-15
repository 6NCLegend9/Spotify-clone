// Who answers media keys, the tray, thumbar and mini player: a loaded "Your files" track owns
// playback until a YouTube song starts; otherwise the YouTube queue does, if it has a song.
export function playbackOwner({ localActive = false, youtubeHasTrack = false } = {}) {
  if (localActive) return "local";
  if (youtubeHasTrack) return "youtube";
  return "none";
}

// The desktop window events (heykasa:desktop-play-pause|skip|prev) go to the owner, except that
// an event carrying detail.playing names the YouTube song explicitly (Featured mix, Remote, phones).
export function desktopEventOwner(event, state) {
  if (typeof event?.detail?.playing === "boolean") return "youtube";
  return playbackOwner(state);
}
