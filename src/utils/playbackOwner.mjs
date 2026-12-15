// Who answers media keys, the tray, thumbar and mini player: a loaded "Your files" track owns
// playback until a YouTube song starts; otherwise the YouTube queue does, if it has a song.
export function playbackOwner({ localActive = false, youtubeHasTrack = false } = {}) {
  if (localActive) return "local";
  if (youtubeHasTrack) return "youtube";
  return "none";
}

// Remote and the Android card describe the online queue. Only the desktop bridge
// sends transport commands for whichever source currently owns the local controls.
export function desktopEventOwner(event, state) {
  if (event?.detail?.source !== "desktop" || typeof event.detail.playing === "boolean") return "youtube";
  return playbackOwner(state);
}
