import { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_PREV_EVENT, DESKTOP_SKIP_EVENT, JAM_AUX_SKIP_EVENT } from "./jam.mjs";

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

// True when the loaded file answers this window event. A Jam aux skip is always the online queue's.
export function ownedByLocalFile(event, state) {
  return event?.type !== JAM_AUX_SKIP_EVENT && desktopEventOwner(event, state) === "local";
}

const LOCAL_COMMANDS = { [DESKTOP_PLAY_PAUSE_EVENT]: "toggle", [DESKTOP_SKIP_EVENT]: "next", [DESKTOP_PREV_EVENT]: "prev" };
// What the "Your files" player does with a window event: "toggle", "next", "prev" or null (not its event).
export function localCommand(event, state) {
  return ownedByLocalFile(event, state) ? LOCAL_COMMANDS[event.type] || null : null;
}

// Wraps a YouTubePlayer listener so it stays out of the events a loaded file answers.
export function unlessLocalFile(isLocalActive, handler) {
  return (event) => { if (!ownedByLocalFile(event, { localActive: isLocalActive() })) handler(event); };
}
