// The "Your files" player engine: one detached <audio>, its Web Audio equalizer chain and the
// Media Session, owned by this module so playback outlives the /library/files page.
// <LocalPlayer /> (mounted once in AppShell) wires it to Redux settings and the YouTube player.
import { useSyncExternalStore } from "react";
import { createEqualizerChain } from "@/utils/equalizer.mjs";
import { resumeAudioContext } from "@/utils/nativeAudio.mjs";
import { publishMediaMetadata, publishMediaPlaybackState } from "@/utils/mediaSessionCompatibility.mjs";
import { localCommand } from "@/utils/playbackOwner.mjs";
import { ACCOUNT_DATA_CLEARED } from "@/utils/accountStorage.mjs";

const SESSION_ACTIONS = ["play", "pause", "stop", "previoustrack", "nexttrack", "seekto", "seekbackward", "seekforward"];
const FLAT = [0, 0, 0, 0, 0, 0];

// active: a file is loaded and is the current source, so media keys and the desktop app's
// controls go to it (see utils/playbackOwner.mjs); a YouTube song starting takes it back.
let state = { files: [], currentId: null, active: false, playing: false, position: 0, duration: 0, failedId: null, eqUnavailable: false };
const listeners = new Set();
const engine = { audio: null, graph: null, url: "", bands: FLAT, volume: 1, sessionOwned: false, beforePlay: () => {} };

const set = (patch) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
const getState = () => state;
const currentFile = () => state.files.find((file) => file.id === state.currentId) || null;
export const isLocalActive = () => state.active;
export const getLocalPlayerState = getState;
export const subscribeLocalPlayer = subscribe;
export const canSkipLocalFile = ({ files, currentId }) => {
  const index = files.findIndex((file) => file.id === currentId);
  return index >= 0 && index + 1 < files.length;
};

export function useLocalPlayer(selector = getState) {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

const claimMediaSession = () => {
  const session = globalThis.navigator?.mediaSession;
  const file = currentFile();
  if (!session || !file) return;
  publishMediaMetadata(session, {
    title: file.title,
    artist: file.artist,
    album: file.album,
    artwork: file.artwork ? [{ src: file.artwork, type: "image/jpeg" }] : [],
  }, window.MediaMetadata);
  publishMediaPlaybackState(session, true);
  const handlers = {
    play: () => play(state.currentId),
    pause,
    stop: pause,
    previoustrack: () => step(-1),
    nexttrack: canSkipLocalFile(state) ? nextFile : null,
    seekto: (details) => { if (Number.isFinite(details?.seekTime)) seek(details.seekTime); },
  };
  // Replaces the YouTube player's handlers while your file plays; it sets its own again when it starts.
  for (const action of SESSION_ACTIONS) { try { session.setActionHandler(action, handlers[action] || null); } catch { /* unsupported action */ } }
  engine.sessionOwned = true;
};

const releaseMediaSession = () => {
  const session = globalThis.navigator?.mediaSession;
  if (!engine.sessionOwned || !session) return;
  for (const action of SESSION_ACTIONS) { try { session.setActionHandler(action, null); } catch { /* unsupported action */ } }
  try { session.metadata = null; } catch { /* optional */ }
  engine.sessionOwned = false;
};

const ensureAudio = () => {
  if (engine.audio) return engine.audio;
  const audio = new Audio();
  audio.preload = "metadata";
  audio.volume = engine.volume;
  const time = () => {
    set({ position: audio.currentTime || 0, duration: Number.isFinite(audio.duration) ? audio.duration : 0 });
    if (engine.sessionOwned && state.duration > 0) {
      try { navigator.mediaSession.setPositionState({ duration: state.duration, playbackRate: 1, position: Math.min(state.position, state.duration) }); } catch { /* unsupported */ }
    }
  };
  for (const name of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) audio.addEventListener(name, time);
  audio.addEventListener("play", () => { set({ playing: true }); claimMediaSession(); });
  audio.addEventListener("pause", () => { set({ playing: false }); if (engine.sessionOwned) publishMediaPlaybackState(navigator.mediaSession, false); });
  audio.addEventListener("ended", () => step(1));
  // A file that cannot play gives the media keys and desktop controls back to the online queue.
  audio.addEventListener("error", () => { if (engine.url) set({ failedId: state.currentId, active: false }); });
  engine.audio = audio;
  return audio;
};

const ensureGraph = () => {
  if (engine.graph !== null) return engine.graph;
  let context;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    context = new AudioContext();
    const chain = createEqualizerChain(context, context.createMediaElementSource(engine.audio));
    chain.apply(engine.bands);
    engine.graph = { context, chain };
  } catch {
    void context?.close().catch(() => {});
    engine.graph = false; // play without the equalizer rather than not at all
    set({ eqUnavailable: true });
  }
  return engine.graph;
};

export function play(id = state.currentId || state.files[0]?.id) {
  const file = state.files.find((item) => item.id === id);
  if (!file) return;
  const audio = ensureAudio();
  if (state.currentId !== file.id || !engine.url) {
    if (engine.url) URL.revokeObjectURL(engine.url);
    engine.url = URL.createObjectURL(file.blob);
    audio.src = engine.url;
    set({ currentId: file.id, position: 0, duration: 0, failedId: null });
  }
  if (!state.active) set({ active: true });
  const graph = ensureGraph();
  engine.beforePlay();
  // Unsupported files surface through the audio element's error event.
  Promise.all([graph ? resumeAudioContext(graph.context) : null, audio.play()]).catch(() => {});
}

export function pause() { engine.audio?.pause(); }

export function toggle(id = state.currentId || state.files[0]?.id) {
  if (id === state.currentId && state.playing) pause();
  else play(id);
}

export function seek(seconds) { if (engine.audio) engine.audio.currentTime = seconds; }

export function step(offset) {
  const audio = engine.audio;
  const index = state.files.findIndex((file) => file.id === state.currentId);
  if (offset < 0 && audio && audio.currentTime > 3) { seek(0); return; }
  const next = state.files[index + offset];
  if (next) play(next.id);
  else if (offset < 0 && audio) seek(0);
}

function nextFile() { step(1); }

// Media keys, tray, thumbar and mini player (the Windows app) arrive as window events; YouTubePlayer
// ignores the ones a loaded file answers, so the two never both act on one key.
export function handleDesktopEvent(event) {
  const command = localCommand(event, { localActive: state.active });
  if (command === "toggle") toggle();
  else if (command === "next") step(1);
  else if (command === "prev") step(-1);
}

// Unloads the current file (removed, or all removed); the list stays whatever setFiles last gave.
export function stop() {
  const audio = engine.audio;
  audio?.pause();
  audio?.removeAttribute("src");
  audio?.load();
  if (engine.url) URL.revokeObjectURL(engine.url);
  engine.url = "";
  releaseMediaSession();
  set({ currentId: null, active: false, playing: false, position: 0, duration: 0, failedId: null });
}

// A YouTube song started: the file pauses and stops owning media keys and desktop controls.
export function release() {
  pause();
  // The online player has installed its own media handlers.
  engine.sessionOwned = false;
  if (state.active) set({ active: false });
}

export function setFiles(files) {
  const couldSkip = canSkipLocalFile(state);
  set({ files });
  if (state.currentId && !files.some((file) => file.id === state.currentId)) stop();
  if (engine.sessionOwned && couldSkip !== canSkipLocalFile(state)) {
    try { navigator.mediaSession.setActionHandler("nexttrack", couldSkip ? null : nextFile); } catch { /* unsupported */ }
  }
}

export function applyEqualizer(bands = FLAT) {
  engine.bands = bands;
  engine.graph?.chain.apply(bands);
}

export function setVolume(volume) {
  engine.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  if (engine.audio) engine.audio.volume = engine.volume;
}

// Called just before a file starts, so the YouTube player can be paused first.
export function onBeforePlay(callback) { engine.beforePlay = callback; }

// Sign-out or an account switch: the old account's file stops and its list is dropped (each account has its own files).
export function clearForAccountChange() {
  stop();
  setFiles([]);
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener(ACCOUNT_DATA_CLEARED, clearForAccountChange);
