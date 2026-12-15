"use client";

import { useEffect } from "react";
import { useSelector, useStore } from "react-redux";
import { useJam } from "@/components/Jam/JamProvider";
import { DESKTOP_PLAY_PAUSE_EVENT, DESKTOP_PREV_EVENT, DESKTOP_SKIP_EVENT } from "@/utils/jam.mjs";
import { nowPlayingUpdate } from "@/utils/androidNowPlaying.mjs";
import { playbackOwner } from "@/utils/playbackOwner.mjs";
import { useLocalPlayer, getLocalPlayerState } from "@/components/LocalFiles/localPlayerStore";
import { youtubePlaybackClock } from "@/components/MusicPlayer/playbackClock";

// Whole seconds for the desktop (its mini player draws a progress line); 0..86400 like its sanitizer.
const wholeSeconds = (value) => Math.min(86400, Math.max(0, Math.floor(Number(value) || 0)));

function desktopPlaybackApi() {
  if (typeof window === "undefined") return null;
  const playback = window.heykasaDesktop?.playback;
  return playback && typeof playback.report === "function" ? playback : null;
}

function androidMediaBridge() {
  const bridge = typeof window === "undefined" ? null : window.HayKasaAndroidMedia;
  return typeof bridge?.postMessage === "function" ? bridge : null;
}

export default function useDesktopPlaybackBridge() {
  const store = useStore();
  const jam = useJam();
  const video = useSelector((state) => state.player.youtubeVideo);
  // A Jam guest's own pause (localHold) silences their speaker while the Jam plays on.
  const isPlaying = useSelector((state) => state.player.isPlaying && !state.player.localHold);
  const isJamGuest = jam?.role === "guest" && Boolean(jam.code);
  const canPlay = Boolean(video?.id) && !isJamGuest;
  const canSkip = Boolean(video?.id) && (!isJamGuest || jam?.hasAux === true);
  const canPrev = Boolean(video?.id) && !isJamGuest;
  // A loaded "Your files" track owns the desktop's controls, title and tray until a YouTube song starts.
  const localActive = useLocalPlayer((state) => state.active);
  const localPlaying = useLocalPlayer((state) => state.playing);
  const localFile = useLocalPlayer((state) => state.files.find((file) => file.id === state.currentId) || null);
  const owner = playbackOwner({ localActive, youtubeHasTrack: Boolean(video?.id) });

  useEffect(() => {
    const api = desktopPlaybackApi();
    if (!api) return undefined;
    // shortcut: local artwork is a data: URL the desktop drops (https only), so none is sent.
    const base = owner === "local"
      ? { hasTrack: true, playing: localPlaying, canPlay: true, canSkip: true, canPrev: true, title: localFile?.title || "", artist: localFile?.artist || "", artwork: "" }
      : { hasTrack: Boolean(video?.id), playing: Boolean(isPlaying && video?.id), canPlay, canSkip, canPrev, title: video?.title || "", artist: video?.channel || "", artwork: video?.thumbnail || "" };
    const progress = () => (owner === "local" ? getLocalPlayerState() : youtubePlaybackClock.read());
    let sent = null;
    const send = () => {
      const { position, duration } = progress();
      sent = wholeSeconds(position);
      void api.report({ ...base, position: sent, duration: wholeSeconds(duration) });
    };
    send();
    if (!base.playing) return undefined;
    // Once a second at most: the IPC round-trip redraws the mini player's progress line.
    const timer = window.setInterval(() => { if (wholeSeconds(progress().position) !== sent) send(); }, 1000);
    return () => window.clearInterval(timer);
  }, [canPlay, canPrev, canSkip, isPlaying, localFile, localPlaying, owner, video]);

  // Android app: the system media card and keep-screen-on follow the page's player.
  // The app sends card buttons back as the same window events the Windows app uses.
  useEffect(() => {
    const bridge = androidMediaBridge();
    if (!bridge) return undefined;
    const readPosition = () => Math.round((Number(store.getState().player.position) || 0) * 1000);
    let sent = null;
    let lastPosition = readPosition();
    let lastMove = Date.now();
    const send = (buffering = false) => {
      const positionMs = readPosition();
      const playing = Boolean(isPlaying && video?.id);
      sent = { positionMs, playing, buffering, at: Date.now() };
      bridge.postMessage(JSON.stringify({
        action: "nowPlaying",
        hasTrack: Boolean(video?.id),
        playing,
        canPlay,
        canSkip,
        canPrev,
        title: String(video?.title || "").slice(0, 200),
        artist: String(video?.channel || "").slice(0, 200),
        artwork: String(video?.thumbnail || "").slice(0, 500),
        durationMs: Math.round((Number(video?.duration) || 0) * 1000),
        positionMs,
        buffering,
      }));
    };
    send();
    // The card moves its seek bar on its own; only a seek or a stall needs a new report.
    const check = (moved) => {
      const now = Date.now();
      const update = nowPlayingUpdate({ sent, positionMs: lastPosition, moved, sinceMoveMs: now - lastMove, now });
      if (update) send(update === "buffering");
    };
    const unsubscribe = store.subscribe(() => {
      const position = readPosition();
      if (position === lastPosition) return;
      lastPosition = position;
      lastMove = Date.now();
      check(true);
    });
    const stallTimer = isPlaying ? window.setInterval(() => check(false), 1000) : null;
    return () => {
      unsubscribe();
      if (stallTimer) window.clearInterval(stallTimer);
    };
  }, [canPlay, canPrev, canSkip, isPlaying, store, video]);

  useEffect(() => {
    const api = desktopPlaybackApi();
    if (!api?.onCommand) return undefined;
    return api.onCommand((command) => {
      if (command === "play-pause") window.dispatchEvent(new Event(DESKTOP_PLAY_PAUSE_EVENT));
      if (command === "skip") window.dispatchEvent(new Event(DESKTOP_SKIP_EVENT));
      if (command === "prev") window.dispatchEvent(new Event(DESKTOP_PREV_EVENT));
    });
  }, []);
}
