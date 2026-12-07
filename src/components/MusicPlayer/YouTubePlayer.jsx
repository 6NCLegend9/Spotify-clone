"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { isTrackAllowed } from "@/utils/explicitContent.mjs";
import {
  alternateSearchQuery,
  sourceAudioFallbackMessage,
  youtubePlaybackFailurePolicy,
  youtubeRecoveryScope,
  youtubeRecoveryScopeMatches,
} from "@/utils/youtubePlaybackError.mjs";
import PlayerDock from "./PlayerDock";
import { MEDIA_PLAYER_STATES } from "./media/mediaPlayerStates.mjs";
import { createNativeMediaDeck } from "./media/nativeMediaDeck.mjs";
import { automaticMediaHeight, supportedMediaProfile } from "./media/mediaCapabilities.mjs";
import PlaybackQualityControl from "./media/PlaybackQualityControl";
import {
  nextQueueTrack,
  queueAdvanceDecision,
  queueEntryIdentity,
  queueOccurrenceMatches,
  queueTrackIndex,
} from "@/utils/playerQueue.mjs";
import { useDispatch, useSelector, useStore } from "react-redux";
import { useSession } from "next-auth/react";
import { toast } from "react-hot-toast";
import {
  playPause,
  playPreviousFromHistory,
  setYoutubeVideo,
  replaceCurrentYoutubeTrack,
  setQueueShuffle,
  addToQueue,
  appendToQueue,
  setPlaybackPosition,
  editQueue,
  undoQueueEdit,
  expireQueueUndo,
} from "@/redux/features/playerSlice";
import { createPlaylist } from "@/services/playlistApi";
import useListeningInsights from "@/hooks/useListeningInsights";
import { recordDiagnostic } from "@/utils/diagnostics.mjs";
import { watchYoutubeIframeApi } from "@/utils/youtubeIframeApi.mjs";
import { Plus as FiPlus, Search as FiSearch, X as FiX, Maximize2 as FiMaximize2 } from "lucide-react";
import FavouriteTrackButton from "@/components/FavouriteTrackButton";
import AddToPlaylistButton from "@/components/AddToPlaylistButton";
const ClockedPictureInPictureWindow = dynamic(() => import("./ClockedPictureInPictureWindow"), { ssr: false });
const FloatingPlayer = dynamic(() => import("./FloatingPlayer"), { ssr: false });
import PlayerVolume from "@/components/MusicPlayer/PlayerVolume";
import { useJam } from "@/components/Jam/JamProvider";
import useSyncedLyrics from "@/hooks/useSyncedLyrics";
import { requestJson } from "@/services/http";
import { applyLatestOutputVolume, armVolumeRestore, youtubePlaybackVolume, bandsForPreset } from "@/utils/eqPresets";
import { THUMB_FALLBACK } from "@/utils/imageOptimize";
import {
  DESKTOP_PLAY_PAUSE_EVENT,
  DESKTOP_PREV_EVENT,
  DESKTOP_SKIP_EVENT,
  JAM_AUX_SKIP_EVENT,
  JAM_PLAYBACK_STATE_EVENT,
  JAM_REMOTE_PLAYBACK_EVENT,
  JAM_REMOTE_SEEK_EVENT,
} from "@/utils/jam.mjs";
import { decodeTrackFields } from "@/utils/text";
import { buildRadioDiscoveryQueries, collectRadioArtistExclusions, diversifyRadioTracks, radioArtistIdentity } from "@/utils/radioSeed.mjs";
import { buildYoutubeSearchUrl } from "@/utils/youtubeSearchUrl.mjs";
import { createPlaybackClockStore, publishPlaybackTick } from "./playbackClock";
import useYoutubeCaptions from "@/hooks/useYoutubeCaptions";
import useWakeLock from "@/hooks/useWakeLock";
import useKeyboardShortcuts from "@/hooks/useKeyboardShortcuts";
import { updateSetting } from "@/redux/features/settingsSlice";
import { authenticatedPlaybackOwner, shouldDeferYoutubeResume } from "@/utils/youtubeResumePolicy.mjs";
import { accountStorageGeneration } from "@/utils/accountStorage.mjs";
import { publishMediaMetadata, publishMediaPlaybackState } from "@/utils/mediaSessionCompatibility.mjs";
import { shouldHoldPlaybackWakeLock } from "@/utils/wakeLockPolicy.mjs";
import { hiddenYoutubeViewportStyle, HIDDEN_YOUTUBE_VIEWPORT } from "@/utils/youtubePresentationPolicy.mjs";
import { effectiveCrossfadeSeconds } from "@/utils/crossfade.mjs";
const ClockedCaptionKaraoke = dynamic(() => import("./ClockedCaptionKaraoke"), { ssr: false });

const handleThumbError = (event) => {
  if (event.currentTarget.src !== THUMB_FALLBACK) {
    event.currentTarget.src = THUMB_FALLBACK;
  }
};

const safeMediaTime = (value) => {
  const next = Number(value);
  return Number.isFinite(next) && next >= 0 ? next : 0;
};

const requestMediaPresentation = (command) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("heykasa:media-presentation-command", {
    detail: { command },
  }));
};

const otherDeck = (key) => (key === "A" ? "B" : "A");
const mediaLoadOptions = (player, track, startSeconds) => ({
  videoId: track.id,
  startSeconds,
  ...(player?.provider === "native" ? {
    title: track.title || "",
    ...(startSeconds === 0 && track.queueEntryId ? { occurrenceId: track.queueEntryId } : {}),
  } : {}),
});
const SEEK_GUARD_MS = 5000;
const TRACK_CHANGE_GUARD_MS = 8000;
const ACTIVE_BUFFER_RECOVERY_MS = 4500;
const HEALTHY_PLAYBACK_RESET_MS = 12000;
const PRELOAD_START_DELAY_MS = 10000;
const STALL_NUDGE_MS = 3000;
const STALL_RELOAD_MS = 7000;
const INCOMING_STALL_MS = 1000;
const VERIFIED_ADVANCE_SECONDS = 0.2;
const STARTUP_GRACE_MS = 12000;
const MAX_SAFE_YOUTUBE_CROSSFADE_SECONDS = 6;
// Skips should still feel instant, so cap the outgoing ramp well below the configured fade length.
const MAX_SKIP_FADE_SECONDS = 1;
function applyYouTubeCaptions(player, enabled) {
  if (!player) return;
  try {
    if (enabled) player.loadModule?.("captions");
    else player.unloadModule?.("captions");
  } catch {
    // Captions are only available when YouTube exposes them for the video.
  }
}

function isEditableKeyboardTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}


// Best-effort signal for recommendations.js's skip exclusion filter; never blocks playback.
const recordPlayEvent = (id, event) => {
  if (!id) return;
  fetch("/api/playEvent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, event }),
  }).catch(() => {});
};

function YouTubePlayer() {
  const dispatch = useDispatch();
  const store = useStore();
  const [repeatMode, setRepeatMode] = useState("off");
  const repeat = repeatMode !== "off";
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const repeatRef = useRef(false);
  repeatRef.current = repeat;
  const { data: session, status } = useSession();
  const jam = useJam();
  const { youtubeVideo: rawVideo, youtubeQueue: rawQueue, isPlaying, restorePosition, playbackOwner, queueUndo, queueManualEnd, queueMode, playbackContext, shuffleEnabled: shuffle, history: playbackHistory } = useSelector(
    (state) => state.player,
  );
  const backgroundAccountRef = useRef(false);
  backgroundAccountRef.current = authenticatedPlaybackOwner(session, status, playbackOwner);
  const video = useMemo(() => decodeTrackFields(rawVideo), [rawVideo]);
  const queue = useMemo(
    () => (Array.isArray(rawQueue) ? rawQueue.map((item) => decodeTrackFields(item)) : []),
    [rawQueue],
  );
  const {
    dataSaver,
    audioOnly,
    normalization,
    normalizeLoudness,
    eqPreset,
    eqBands,
    monoAudio,
    syncedLyrics,
    pictureInPicture,
    masterVolume,
    keyboardShortcuts,
    captions,
    fadeEnabled,
    fadeSeconds,
    crossfadeSeconds: crossfadeSetting,
    privateSession,
    listeningInsights,
    owner: settingsOwner,
  } = useSelector((state) => state.settings);
  // Overlapping crossfade needs two YouTube players sounding at once, which
  // phones, data saver and the native Android engine cannot do.
  const [overlapEnvironment, setOverlapEnvironment] = useState({ coarsePointer: false, finePointer: true });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    setOverlapEnvironment({
      coarsePointer: window.matchMedia("(pointer: coarse)").matches,
      finePointer: window.matchMedia("(any-pointer: fine)").matches,
    });
  }, []);
  const crossfadeSeconds = effectiveCrossfadeSeconds(crossfadeSetting, { ...overlapEnvironment, dataSaver });
  const transitionMode = crossfadeSeconds > 0 ? "crossfade" : "off";
  const videoId = video?.id || "";
  const playbackVolume = youtubePlaybackVolume(undefined, normalization);
  const captionsEnabled = captions !== false;
  const letterShortcutsEnabled = keyboardShortcuts !== false;
  const isJamGuest = jam?.role === "guest" && Boolean(jam.code);
  const jamLocked = isJamGuest && jam?.hasAux !== true;
  const userPausedRef = useRef(false);
  const waitingForProviderRef = useRef(null);
  const pageHiddenWhilePlayingRef = useRef(false);
  const volumeLevelsRef = useRef({ playbackVolume, masterVolume });
  const volumeRestoreRef = useRef({ clear() {}, holds() { return false; } });
  const lastShortcutVolumeRef = useRef(masterVolume > 0 ? masterVolume : 1);
  if (masterVolume > 0) lastShortcutVolumeRef.current = masterVolume;
  volumeLevelsRef.current = { playbackVolume, masterVolume };
  const trackChangeUntilRef = useRef(0);
  const insights = useListeningInsights({
    owner: playbackOwner,
    trackId: videoId,
    occurrenceId: video?.queueEntryId || videoId,
    enabled: status === "authenticated" && settingsOwner === playbackOwner && listeningInsights === true && !privateSession && !jam?.code,
    getSample: () => {
      const player = getActivePlayer();
      return { position: player?.getCurrentTime?.(), playing: player?.getPlayerState?.() === MEDIA_PLAYER_STATES.PLAYING && isPlayingRef.current };
    },
  });
  const manualEndRef = useRef(queueManualEnd);
  manualEndRef.current = queueManualEnd;
  useEffect(() => {
    if (!queueUndo) return;
    const timer = setTimeout(() => dispatch(expireQueueUndo()), Math.max(0, queueUndo.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [dispatch, queueUndo]);
  // Dual decks let one track fade out while the next fades in at the same time.
  const deckHostRefs = { A: useRef(null), B: useRef(null) };
  const deckPlayerRefs = { A: useRef(null), B: useRef(null) };
  const deckGenerationRef = useRef({ A: 0, B: 0 });
  const activeDeckRef = useRef("A");
  const [activeDeck, setActiveDeck] = useState("A");
  const [fadeProgress, setFadeProgress] = useState(0);
  const crossfadeArrivalRef = useRef(null);
  const crossfadeInProgressRef = useRef(false);
  const crossfadeTimerRef = useRef(null);
  const waitForPlayRef = useRef(null);
  const failSafeRef = useRef(null);
  const pendingNextRef = useRef(null);
  const handledOccurrenceRef = useRef(null);
  const tickRef = useRef(() => {});
  const pendingJamSeekRef = useRef(null);
  const pendingJamPlaybackRef = useRef(null);
  const lastJamPlaybackReportRef = useRef(0);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const playbackClockRef = useRef(null);
  if (!playbackClockRef.current) playbackClockRef.current = createPlaybackClockStore();
  const playbackClock = playbackClockRef.current;
  const lastUiClockCommitRef = useRef(0);
  const durationRef = useRef(0);
  durationRef.current = duration;
  const [apiReady, setApiReady] = useState(false);
  const [iframeApiFailed, setIframeApiFailed] = useState(false);
  const [iframeApiAttempt, setIframeApiAttempt] = useState(0);
  const [sourceAudioReason, setSourceAudioReason] = useState(null);
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [mediaAsset, setMediaAsset] = useState(null);
  const [mediaQualities, setMediaQualities] = useState([]);
  const [qualitySelection, setQualitySelection] = useState("auto");
  const [sourceRevision, setSourceRevision] = useState(0);
  const sourceSwitchRef = useRef(null);
  const fallbackOccurrenceRef = useRef(null);
  const sourceContextRef = useRef("");
  const audioSettingsRef = useRef({});
  audioSettingsRef.current = { bands: bandsForPreset(eqPreset, eqBands), normalization, normalizeLoudness, monoAudio };
  const [deliveredVideoQuality, setDeliveredVideoQuality] = useState("");
  const [playerError, setPlayerError] = useState(null);
  const [androidUpdateRequired, setAndroidUpdateRequired] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [addResults, setAddResults] = useState([]);
  const [addSearching, setAddSearching] = useState(false);
  const [addSearchError, setAddSearchError] = useState("");
  const [mediaTheater, setMediaTheater] = useState(false);
  const videoVisible = !dataSaver && !audioOnly && (!nativeAvailable || mediaTheater);
  useWakeLock(shouldHoldPlaybackWakeLock({ isPlaying, mediaTheater, videoVisible }));
  const karaokeHasLinesRef = useRef(false);
  const karaokeSurface = Boolean(mediaTheater);
  const karaokeLines = useYoutubeCaptions(videoId, karaokeSurface && captionsEnabled);
  const karaokeHasLines = karaokeLines.length > 0;
  karaokeHasLinesRef.current = karaokeHasLines;
  const autoExtendingRef = useRef(null);
  const lastExtendScopeRef = useRef(null);
  const asyncPlaybackLifetimeRef = useRef(null);
  useEffect(() => {
    const lifetime = {};
    asyncPlaybackLifetimeRef.current = lifetime;
    return () => {
      if (asyncPlaybackLifetimeRef.current === lifetime) asyncPlaybackLifetimeRef.current = null;
      autoExtendingRef.current?.controller?.abort();
    };
  }, []);
  const lastExtendEmptyRef = useRef(false);
  const lastExtendAtRef = useRef(0);
  const extendQueueRef = useRef(async () => []);
  const playNextOrContinueRef = useRef(() => {});
  const pipWindowRef = useRef(null);
  const pipMountRef = useRef(null);
  const [pipWindow, setPipWindow] = useState(null);
  const [pipFloat, setPipFloat] = useState(false);
  const videoRef = useRef(video);
  const queueRef = useRef(queue);
  const isPlayingRef = useRef(isPlaying);
  const savedProgressRef = useRef({ identity: null, position: 0 });
  const isJamGuestRef = useRef(isJamGuest);
  const jamRef = useRef(jam);
  const seekGuardRef = useRef({ seeking: false, until: 0, target: null, videoId: null });
  const nearEndStreakRef = useRef(0);
  const endFadeOccurrenceRef = useRef(null);
  const preloadedIdRef = useRef(null);
  const preloadingRef = useRef(null);
  const preloadNextRef = useRef(() => {});
  const preloadRetryAtRef = useRef(0);
  const preloadPollTimerRef = useRef(null);
  const activeBufferTimerRef = useRef(null);
  const fadeTimerRef = useRef(null);
  const fadeInTimerRef = useRef(null);
  const healthyPlaybackTimerRef = useRef(null);
  const activeRecoveryRef = useRef({
    videoId: null,
    attempts: 0,
    lastAttemptAt: 0,
    lastTime: 0,
    lastAdvancedAt: 0,
    healthySince: 0,
  });
  const incomingProgressRef = useRef({
    id: null,
    key: null,
    generation: 0,
    lastTime: -1,
    lastAdvancedAt: 0,
  });
  const activeTrackStartedRef = useRef({ identity: null, videoId: null, startedAt: 0 });
  const handoffTimerRef = useRef(null);
  const handoffWaitingRef = useRef(null);
  const endedTransitionRef = useRef(null);
  const sameIdRetryRef = useRef({ identity: null, videoId: null, attempts: 0 });
  const alternateAttemptRef = useRef({ identity: null, attempts: 0, rejectedIds: new Set() });
  const failureResolveRef = useRef(null);
  const handlePlaybackFailureRef = useRef(async () => {});
  videoRef.current = video;
  const safeQueue = useMemo(
    () => (Array.isArray(queue) ? queue.filter((item) => item?.id) : []),
    [queue],
  );
  const nativeQueueEligible = backgroundAccountRef.current && !jam?.code && !privateSession && queueManualEnd
    && safeQueue.length > 0 && safeQueue.length <= 100
    && safeQueue.every((track) => /^[A-Za-z0-9:_-]{1,160}$/.test(track.queueEntryId || "")
      && /^[A-Za-z0-9_-]{11}$/.test(track.id || ""))
    && safeQueue.some((track) => track.queueEntryId === video?.queueEntryId && track.id === video?.id);
  queueRef.current = safeQueue;
  isPlayingRef.current = isPlaying;
  isJamGuestRef.current = isJamGuest;
  jamRef.current = jam;

  const syncPlaybackClock = (position, nextDuration, { commitUi = true } = {}) => {
    const nextPosition = safeMediaTime(position);
    const safeDuration = safeMediaTime(nextDuration);
    playbackClock.publish({ position: nextPosition, duration: safeDuration });
    durationRef.current = safeDuration;
    if (commitUi) {
      lastUiClockCommitRef.current = performance.now();
      setCurrentTime(nextPosition);
      setDuration(safeDuration);
    }
  };

  const syncPlaybackDuration = (nextDuration) => {
    const safeDuration = safeMediaTime(nextDuration);
    playbackClock.publish({
      position: playbackClock.read().position,
      duration: safeDuration,
    });
    if (durationRef.current !== safeDuration) {
      durationRef.current = safeDuration;
      setDuration(safeDuration);
    }
  };

  const lyricsQuery = useSyncedLyrics({
    title: video?.title || "",
    artist: video?.channel || "",
    duration,
    enabled: Boolean(video?.title) && syncedLyrics !== false && Boolean(pipWindow),
  });

  const getActivePlayer = () => deckPlayerRefs[activeDeckRef.current]?.current;

  const playerVideoId = (player) => {
    try {
      return player?.getVideoData?.()?.video_id || "";
    } catch (error) {
      return "";
    }
  };

  const isSeekGuarded = () => {
    const guard = seekGuardRef.current;
    return guard.seeking || performance.now() < guard.until;
  };

  const markExpectPlaying = () => {
    userPausedRef.current = false;
    trackChangeUntilRef.current = performance.now() + TRACK_CHANGE_GUARD_MS;
  };

  const wantsPlayback = () =>
    !userPausedRef.current &&
    (isPlayingRef.current || performance.now() < trackChangeUntilRef.current
      || (waitingForProviderRef.current !== null
        && waitingForProviderRef.current === queueEntryIdentity(videoRef.current)));

  // Queue-only preparation may finish while paused. Changing playback also
  // requires the command revision captured after the initiating Play/Next.
  const capturePlaybackScope = ({ intent = true } = {}) => {
    const initial = store.getState();
    const revision = initial.player.playbackIntentRevision;
    const identity = queueEntryIdentity(videoRef.current);
    const id = videoRef.current?.id;
    const owner = playbackOwner;
    const mode = queueMode;
    const manualEnd = queueManualEnd;
    const context = JSON.stringify(playbackContext);
    const room = JSON.stringify([jamRef.current?.code, jamRef.current?.role, jamRef.current?.status]);
    const privateMode = initial.settings.privateSession === true;
    const generation = accountStorageGeneration();
    const lifetime = asyncPlaybackLifetimeRef.current;
    return () => {
      const latest = store.getState();
      const player = latest.player;
      return Boolean(lifetime) && asyncPlaybackLifetimeRef.current === lifetime
        && accountStorageGeneration() === generation && player.playbackOwner === owner
        && player.youtubeVideo?.id === id && queueEntryIdentity(player.youtubeVideo) === identity
        && player.queueMode === mode && player.queueManualEnd === manualEnd
        && JSON.stringify(player.playbackContext) === context
        && JSON.stringify([jamRef.current?.code, jamRef.current?.role, jamRef.current?.status]) === room
        && (latest.settings.privateSession === true) === privateMode
        && (!intent || player.playbackIntentRevision === revision);
    };
  };

  const isPageHidden = () =>
    typeof document !== "undefined" && document.visibilityState === "hidden";

  const markBackgroundPlayback = () => {
    if (!userPausedRef.current) pageHiddenWhilePlayingRef.current = true;
  };

  const resumePlayer = (player, { explicitUserAction = false } = {}) => {
    // Native owns recovery and system intent. A renderer watchdog/visibility
    // callback must not turn its stale state into a new ordered Play command.
    if (player?.orderedTransport && !explicitUserAction) return;
    const hidden = isPageHidden();
    if (shouldDeferYoutubeResume({ hidden, explicitUserAction, provider: player?.provider, authenticated: backgroundAccountRef.current })) {
      markBackgroundPlayback();
      return;
    }
    if (!player?.playVideo) return;
    try {
      // Some YouTube iframe transitions can reset the provider volume while
      // processing unMute(). Keep the current HayKasa level on both sides of
      // that command, then re-apply once more when a tab restore is active.
      applyPlaybackVolume(player);
      player.unMute?.();
      applyPlaybackVolume(player);
      player.playVideo();
      if (volumeRestoreRef.current.holds()) {
        window.requestAnimationFrame(() => {
          if (!volumeRestoreRef.current.holds()) return;
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          applyPlaybackVolume(player);
        });
      }
      if (hidden) pageHiddenWhilePlayingRef.current = true;
    } catch (error) {
      // Player may still be mounting the next video.
    }
  };

  const markSeek = (time, dragging = false) => {
    seekGuardRef.current = {
      seeking: dragging,
      until: performance.now() + SEEK_GUARD_MS,
      target: time,
      videoId: videoRef.current?.id || null,
    };
    nearEndStreakRef.current = 0;
    const recovery = activeRecoveryRef.current;
    if (recovery.videoId === videoRef.current?.id) {
      recovery.lastTime = time;
      recovery.lastAdvancedAt = performance.now();
      recovery.healthySince = 0;
    }
  };

  const getNextVideo = ({ avoidId = null } = {}) => {
    const currentIdentity = queueEntryIdentity(videoRef.current);
    if (!currentIdentity) return null;
    const list = Array.isArray(queueRef.current) ? queueRef.current : [];
    return nextQueueTrack(list, currentIdentity, repeatRef.current, { avoidId });
  };

  const hushIdleDeck = () => {
    abortCrossfade();
    const idle = deckPlayerRefs[otherDeck(activeDeckRef.current)].current;
    if (preloadingRef.current || preloadedIdRef.current) {
      cancelIdlePreload(1000);
    }
    try {
      idle?.mute?.();
      idle?.setVolume?.(0);
      idle?.pauseVideo?.();
    } catch (error) {
      // Idle deck may already be gone.
    }
    setFadeProgress(0);
  };

  const isRealTrackEnd = (player) => {
    if (!player || isSeekGuarded()) return false;
    const id = playerVideoId(player);
    const want = videoRef.current?.id;
    if (want && id && id !== want) return false;
    const endedAt = player.getCurrentTime?.() || 0;
    const endedDur = player.getDuration?.() || 0;
    return endedDur > 8 && endedAt >= endedDur - 1.1;
  };

  const applyPlaybackVolume = (player, ratio = 1) => {
    // Background/focus listeners live longer than a single render. Read the
    // current levels at call time so they never restore the startup volume.
    applyLatestOutputVolume(player, volumeLevelsRef.current, ratio);
  };

  // Fade-in/out is a simple volume ramp on the active player; it never touches deck/crossfade logic.
  const cancelFade = () => {
    if (fadeInTimerRef.current) {
      window.clearTimeout(fadeInTimerRef.current);
      fadeInTimerRef.current = null;
    }
    if (fadeTimerRef.current) {
      window.clearInterval(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };

  const rampVolume = (player, fromRatio, toRatio, options = {}) => {
    cancelFade();
    const { durationMs: overrideMs, onDone } = options;
    const durationMs = Number.isFinite(overrideMs)
      ? overrideMs
      : Math.max(0, (Number(fadeSeconds) || 0) * 1000);
    if (fadeEnabled === false || durationMs < 50 || !player) {
      applyPlaybackVolume(player, toRatio);
      onDone?.();
      return;
    }
    const steps = Math.max(1, Math.round(durationMs / 40));
    let step = 0;
    applyPlaybackVolume(player, fromRatio);
    fadeTimerRef.current = window.setInterval(() => {
      step += 1;
      const progress = Math.min(1, step / steps);
      applyPlaybackVolume(player, fromRatio + (toRatio - fromRatio) * progress);
      if (progress >= 1) {
        cancelFade();
        onDone?.();
      }
    }, 40);
  };

  const emptyRecovery = (videoId = null) => ({
    videoId,
    attempts: 0,
    startupAt: videoId ? performance.now() : 0,
    startupRevision: store.getState().player.playbackIntentRevision,
    lastAttemptAt: 0,
    lastTime: 0,
    lastAdvancedAt: videoId ? performance.now() : 0,
    healthySince: 0,
  });

  const markPreloaded = (videoId, key) => {
    if (!videoId || !key) {
      preloadedIdRef.current = null;
      return;
    }
    preloadedIdRef.current = {
      id: videoId,
      key,
      generation: deckGenerationRef.current[key],
    };
  };

  const isPreloadedFor = (videoId, key = null) => {
    const token = preloadedIdRef.current;
    if (!token?.id || token.id !== videoId) return false;
    if (key && token.key !== key) return false;
    if (deckGenerationRef.current[token.key] !== token.generation) return false;
    return playerVideoId(deckPlayerRefs[token.key].current) === videoId;
  };

  const noteIncomingProgress = (key, player) => {
    const id = playerVideoId(player);
    const time = Number(player?.getCurrentTime?.() || 0);
    const generation = deckGenerationRef.current[key];
    const prev = incomingProgressRef.current;
    const now = performance.now();
    if (prev.id !== id || prev.key !== key || prev.generation !== generation) {
      incomingProgressRef.current = {
        id,
        key,
        generation,
        lastTime: time,
        lastAdvancedAt: time > 0.05 ? now : 0,
      };
      return incomingProgressRef.current;
    }
    if (time > prev.lastTime + 0.08) {
      prev.lastTime = time;
      prev.lastAdvancedAt = now;
    }
    return prev;
  };

  const isVerifiedIncoming = (
    key,
    player,
    videoId,
    { minAdvance = VERIFIED_ADVANCE_SECONDS, maxStallMs = INCOMING_STALL_MS } = {},
  ) => {
    if (!player || !videoId || !key) return false;
    if (playerVideoId(player) !== videoId) return false;
    if (player.getPlayerState?.() !== MEDIA_PLAYER_STATES.PLAYING) return false;
    const progress = noteIncomingProgress(key, player);
    const now = performance.now();
    return (
      progress.id === videoId &&
      progress.key === key &&
      progress.generation === deckGenerationRef.current[key] &&
      progress.lastTime >= minAdvance &&
      progress.lastAdvancedAt > 0 &&
      now - progress.lastAdvancedAt <= maxStallMs
    );
  };

  const isActivePlaybackHealthy = () => {
    const key = activeDeckRef.current;
    const player = deckPlayerRefs[key].current;
    const want = videoRef.current?.id;
    if (!player || !want || playerVideoId(player) !== want) return false;
    if (player.getPlayerState?.() !== MEDIA_PLAYER_STATES.PLAYING) return false;
    const started = activeTrackStartedRef.current;
    const recovery = activeRecoveryRef.current;
    const now = performance.now();
    return (
      started.identity === queueEntryIdentity(videoRef.current) &&
      started.videoId === want &&
      started.startedAt > 0 &&
      now - started.startedAt >= PRELOAD_START_DELAY_MS &&
      recovery.videoId === want &&
      recovery.lastTime >= 2 &&
      recovery.lastAdvancedAt > 0 &&
      now - recovery.lastAdvancedAt <= 1500
    );
  };

  const clearPreloadTimers = () => {
    if (preloadPollTimerRef.current) {
      window.clearInterval(preloadPollTimerRef.current);
      preloadPollTimerRef.current = null;
    }
  };

  const cancelIdlePreload = (backoffMs = 3000) => {
    clearPreloadTimers();
    preloadedIdRef.current = null;
    preloadingRef.current = null;
    preloadRetryAtRef.current = performance.now() + backoffMs;
    const idle = deckPlayerRefs[otherDeck(activeDeckRef.current)].current;
    try {
      idle?.mute?.();
      idle?.setVolume?.(0);
      idle?.pauseVideo?.();
    } catch (error) {
      // Idle deck may already be gone.
    }
  };

  const clearActiveBufferTimers = () => {
    if (activeBufferTimerRef.current) {
      window.clearTimeout(activeBufferTimerRef.current);
      activeBufferTimerRef.current = null;
    }
    if (healthyPlaybackTimerRef.current) {
      window.clearTimeout(healthyPlaybackTimerRef.current);
      healthyPlaybackTimerRef.current = null;
    }
  };

  const resetActiveRecovery = (track = null) => {
    clearActiveBufferTimers();
    const recoveryScope = youtubeRecoveryScope(track);
    activeRecoveryRef.current = emptyRecovery(recoveryScope.videoId);
    if (!recoveryScope.identity || !recoveryScope.videoId) {
      sameIdRetryRef.current = { identity: null, videoId: null, attempts: 0 };
      alternateAttemptRef.current = { identity: null, attempts: 0, rejectedIds: new Set() };
      return;
    }
    if (!youtubeRecoveryScopeMatches(sameIdRetryRef.current, track)) {
      sameIdRetryRef.current = { ...recoveryScope, attempts: 0 };
    }
    if (alternateAttemptRef.current.identity !== recoveryScope.identity) {
      alternateAttemptRef.current = {
        identity: recoveryScope.identity,
        attempts: 0,
        rejectedIds: new Set([recoveryScope.videoId]),
      };
    } else {
      alternateAttemptRef.current.rejectedIds.add(recoveryScope.videoId);
    }
  };

  const markActivePlaybackHealthy = (key, player, generation) => {
    if (activeBufferTimerRef.current) {
      window.clearTimeout(activeBufferTimerRef.current);
      activeBufferTimerRef.current = null;
    }
    if (healthyPlaybackTimerRef.current) {
      window.clearTimeout(healthyPlaybackTimerRef.current);
    }
    const videoId = playerVideoId(player);
    const time = player.getCurrentTime?.() || 0;
    const recovery = activeRecoveryRef.current;
    if (recovery.videoId === videoId && time > (recovery.lastTime || 0) + 0.08) {
      recovery.lastTime = time;
      recovery.lastAdvancedAt = performance.now();
      if (!recovery.healthySince) recovery.healthySince = recovery.lastAdvancedAt;
    }
    healthyPlaybackTimerRef.current = window.setTimeout(() => {
      healthyPlaybackTimerRef.current = null;
      const latest = activeRecoveryRef.current;
      if (
        activeDeckRef.current === key &&
        deckGenerationRef.current[key] === generation &&
        deckPlayerRefs[key].current === player &&
        playerVideoId(player) === videoId &&
        player.getPlayerState?.() === MEDIA_PLAYER_STATES.PLAYING &&
        latest.videoId === videoId &&
        latest.lastAdvancedAt > 0 &&
        performance.now() - latest.lastAdvancedAt <= 1500
      ) {
        activeRecoveryRef.current = {
          ...emptyRecovery(videoId),
          lastTime: latest.lastTime,
          lastAdvancedAt: latest.lastAdvancedAt,
          healthySince: latest.healthySince || performance.now(),
        };
      }
    }, HEALTHY_PLAYBACK_RESET_MS);
  };

  const scheduleActiveBufferRecovery = (key, player, generation) => {
    if (player?.orderedTransport) return;
    if (player?.provider === "native" && player.isResolving) return;
    if (isPageHidden()) {
      markBackgroundPlayback();
      return;
    }
    if (
      crossfadeInProgressRef.current ||
      isSeekGuarded() ||
      !isPlayingRef.current ||
      activeDeckRef.current !== key ||
      deckGenerationRef.current[key] !== generation ||
      deckPlayerRefs[key].current !== player
    ) {
      return;
    }

    const videoId = playerVideoId(player);
    if (!videoId || (videoRef.current?.id && videoRef.current.id !== videoId)) return;
    const isCurrent = capturePlaybackScope();
    if (!isCurrent()) return;
    cancelIdlePreload(3000);
    if (healthyPlaybackTimerRef.current) {
      window.clearTimeout(healthyPlaybackTimerRef.current);
      healthyPlaybackTimerRef.current = null;
    }
    if (activeRecoveryRef.current.videoId !== videoId) {
      activeRecoveryRef.current = emptyRecovery(videoId);
    }
    if (activeBufferTimerRef.current) return;

    const now = performance.now();
    const revision = store.getState().player.playbackIntentRevision;
    if (activeRecoveryRef.current.startupRevision !== revision) {
      activeRecoveryRef.current.startupRevision = revision;
      activeRecoveryRef.current.startupAt = now;
    }
    const recentlyStarted = now - activeRecoveryRef.current.startupAt < STARTUP_GRACE_MS;
    const retryGraceMs = Math.max(
      0,
      1500 - (now - activeRecoveryRef.current.lastAttemptAt),
    );
    const recoveryDelay = Math.max(
      retryGraceMs,
      recentlyStarted ? 1500 : ACTIVE_BUFFER_RECOVERY_MS,
    );
    activeBufferTimerRef.current = window.setTimeout(() => {
      activeBufferTimerRef.current = null;
      if (
        !isCurrent() ||
        isPageHidden() ||
        crossfadeInProgressRef.current ||
        isSeekGuarded() ||
        !isPlayingRef.current ||
        activeDeckRef.current !== key ||
        deckGenerationRef.current[key] !== generation ||
        deckPlayerRefs[key].current !== player ||
        playerVideoId(player) !== videoId
      ) {
        return;
      }

      const state = player.getPlayerState?.();
      const time = player.getCurrentTime?.() || 0;
      const recovery = activeRecoveryRef.current.videoId === videoId
        ? activeRecoveryRef.current
        : emptyRecovery(videoId);
      if (activeRecoveryRef.current.videoId !== videoId) {
        activeRecoveryRef.current = recovery;
      }
      const stalledClock =
        !recovery.lastAdvancedAt ||
        performance.now() - recovery.lastAdvancedAt >= STALL_NUDGE_MS;
      const recoverable =
        state === MEDIA_PLAYER_STATES.BUFFERING ||
        (
          stalledClock &&
          (
            state === MEDIA_PLAYER_STATES.PLAYING ||
            state === MEDIA_PLAYER_STATES.CUED ||
            state === MEDIA_PLAYER_STATES.UNSTARTED ||
            state === MEDIA_PLAYER_STATES.PAUSED
          )
        );
      if (!recoverable) return;

      const stillStarting = performance.now() - recovery.startupAt < STARTUP_GRACE_MS;
      if (stillStarting) {
        player.unMute?.();
        applyPlaybackVolume(player);
        player.playVideo?.();
        return;
      }
      if (time < 1.5) {
        // Zero output cannot keep renewing startup or enter another automatic
        // upload search. A new explicit Play/Retry receives a fresh grace period.
        void handlePlaybackFailureRef.current?.({ code: "startup_timeout", kind: "playback" });
        return;
      }

      const attempts = recovery.attempts;
      if (attempts >= 2) {
        void handlePlaybackFailureRef.current?.({ code: "stall", kind: "playback" });
        return;
      }

      activeRecoveryRef.current = {
        ...recovery,
        videoId,
        attempts: attempts + 1,
        lastAttemptAt: performance.now(),
        healthySince: 0,
      };
      const resumeAt = Math.max(0, time - 0.15);
      player.unMute?.();
      applyPlaybackVolume(player);
      player.loadVideoById?.(mediaLoadOptions(player, { id: videoId, title: videoRef.current?.title }, resumeAt));
      player.playVideo?.();
    }, recoveryDelay);
  };

  const watchActiveProgress = (key, player, generation) => {
    if (player?.orderedTransport) return;
    if (player?.provider === "native" && player.isResolving) return;
    if (isPageHidden()) {
      markBackgroundPlayback();
      return;
    }
    if (
      crossfadeInProgressRef.current ||
      isSeekGuarded() ||
      !isPlayingRef.current ||
      activeDeckRef.current !== key ||
      !player
    ) {
      return;
    }
    const videoId = playerVideoId(player);
    const want = videoRef.current?.id;
    if (!videoId || (want && videoId !== want)) return;
    const time = player.getCurrentTime?.() || 0;
    const dur = player.getDuration?.() || 0;
    const now = performance.now();
    if (activeRecoveryRef.current.videoId !== videoId) {
      activeRecoveryRef.current = {
        ...emptyRecovery(videoId),
        lastTime: time,
        lastAdvancedAt: now,
      };
      return;
    }
    const recovery = activeRecoveryRef.current;
    if (time > (recovery.lastTime || 0) + 0.08) {
      recovery.lastTime = time;
      recovery.lastAdvancedAt = now;
      if (!recovery.healthySince) recovery.healthySince = now;
      if (now - recovery.healthySince >= HEALTHY_PLAYBACK_RESET_MS) {
        recovery.attempts = 0;
      }
      return;
    }
    recovery.healthySince = 0;
    if (dur > 8 && time >= dur - 1.5) return;
    const stalledFor = now - (recovery.lastAdvancedAt || now);
    if (stalledFor < STALL_NUDGE_MS) return;
    cancelIdlePreload(3000);
    if (stalledFor < STALL_RELOAD_MS) {
      player.unMute?.();
      applyPlaybackVolume(player);
      player.playVideo?.();
      return;
    }
    scheduleActiveBufferRecovery(key, player, generation);
  };

  const destroyDeck = (key) => {
    deckGenerationRef.current[key] += 1;
    const player = deckPlayerRefs[key].current;
    deckPlayerRefs[key].current = null;
    player?.destroy?.();
    deckHostRefs[key].current?.replaceChildren();
  };

  const stopFadeTimers = () => {
    clearPreloadTimers();
    if (crossfadeTimerRef.current) {
      window.cancelAnimationFrame(crossfadeTimerRef.current);
      window.clearTimeout(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }
    if (waitForPlayRef.current) {
      window.clearInterval(waitForPlayRef.current);
      waitForPlayRef.current = null;
    }
    if (failSafeRef.current) {
      window.clearTimeout(failSafeRef.current);
      failSafeRef.current = null;
    }
    if (handoffTimerRef.current) {
      window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
    handoffWaitingRef.current = null;
    crossfadeInProgressRef.current = false;
    pendingNextRef.current = null;
    setFadeProgress(0);
  };

  const cancelCrossfade = () => {
    stopFadeTimers();
    preloadedIdRef.current = null;
    preloadingRef.current = null;
  };

  // Abandons an in-flight fade so a manual pause/seek never leaves a second deck audibly playing.
  const abortCrossfade = () => {
    if (!crossfadeInProgressRef.current) return;
    cancelCrossfade();
    destroyDeck(otherDeck(activeDeckRef.current));
    const active = getActivePlayer();
    active?.unMute?.();
    applyPlaybackVolume(active);
    if (isPlayingRef.current) active?.playVideo?.();
  };

  const recoverFromIncomingFailure = (failedKey) => {
    if (failedKey === activeDeckRef.current) return;
    const waiting = handoffWaitingRef.current;
    if (crossfadeInProgressRef.current) stopFadeTimers();
    preloadedIdRef.current = null;
    preloadingRef.current = null;
    destroyDeck(failedKey);
    if (waiting?.incomingKey === failedKey && waiting.nextVideo) {
      hardSwitchOnDeck(waiting.outgoingKey, waiting.nextVideo);
      return;
    }
    const outgoing = getActivePlayer();
    outgoing?.unMute?.();
    applyPlaybackVolume(outgoing);
    if (isPlayingRef.current) outgoing?.playVideo?.();
  };

  const resolveAlternateUpload = async (failedTrack, rejectedIds) => {
    const query = alternateSearchQuery(failedTrack);
    const rejected = rejectedIds || alternateAttemptRef.current.rejectedIds;
    if (failedTrack?.id) rejected.add(failedTrack.id);
    try {
      const data = await requestJson(
        buildYoutubeSearchUrl({ type: "video", q: query }, "queue"),
        {
          fallbackTitle: "Could not find another upload",
          fallbackMessage: "Choose another song or retry playback.",
        },
      );
      const results = Array.isArray(data?.results) ? data.results : [];
      return results
        .map((item) => decodeTrackFields(item))
        .find((item) => item?.id && !rejected.has(item.id)) || null;
    } catch {
      return null;
    }
  };

  const handlePlaybackFailure = async ({ code = null, kind = "playback" } = {}) => {
    const isCurrent = capturePlaybackScope();
    if (!isCurrent()) return;
    if (kind !== "autoplay" && getActivePlayer()?.provider === "native") {
      const player = getActivePlayer();
      sourceSwitchRef.current = { occurrence: queueEntryIdentity(videoRef.current), position: player.getCurrentTime(), forceIframe: true };
      fallbackOccurrenceRef.current = sourceSwitchRef.current.occurrence;
      setSourceAudioReason("source_unavailable");
      setSourceRevision((value) => value + 1);
      return;
    }
    // userPausedRef stops the PAUSED handler from auto-resuming into the same failure.
    const stopWithError = (error) => {
      cancelFade();
      userPausedRef.current = true;
      trackChangeUntilRef.current = 0;
      setPlayerError(error);
      dispatch(playPause(false, { intent: false }));
    };
    // Jam guests follow the host's queue, so they surface the error instead of swapping tracks.
    if (isJamGuestRef.current || kind === "autoplay") {
      stopWithError(youtubePlaybackFailurePolicy({ code, kind }).error);
      return;
    }
    const current = videoRef.current;
    const recoveryScope = youtubeRecoveryScope(current);
    if (!recoveryScope.identity || !recoveryScope.videoId) return;
    if (failureResolveRef.current?.identity === recoveryScope.identity && failureResolveRef.current.isCurrent()) return;
    const request = { identity: recoveryScope.identity, isCurrent };
    failureResolveRef.current = request;

    try {
      abortCrossfade();
      clearActiveBufferTimers();

      if (!youtubeRecoveryScopeMatches(sameIdRetryRef.current, current)) {
        sameIdRetryRef.current = { ...recoveryScope, attempts: 0 };
      }
      if (alternateAttemptRef.current.identity !== recoveryScope.identity) {
        alternateAttemptRef.current = {
          identity: recoveryScope.identity,
          attempts: 0,
          rejectedIds: new Set([current.id]),
        };
      } else {
        alternateAttemptRef.current.rejectedIds.add(current.id);
      }
      const alternateState = alternateAttemptRef.current;

      const policy = youtubePlaybackFailurePolicy({
        code,
        kind,
        sameIdAttempts: sameIdRetryRef.current.attempts,
        alternateAttempts: alternateState.attempts,
      });

      if (policy.action === "fatalUI") {
        getActivePlayer()?.pauseVideo?.();
        stopWithError(policy.error);
        return;
      }

      if (policy.action === "retrySame") {
        sameIdRetryRef.current = {
          ...recoveryScope,
          attempts: sameIdRetryRef.current.attempts + 1,
        };
        setPlayerError(null);
        markExpectPlaying();
        dispatch(playPause(true, { intent: false }));
        const player = getActivePlayer();
        const resumeAt = Math.max(0, player?.getCurrentTime?.() || 0);
        if (player?.loadVideoById) {
          player.loadVideoById(mediaLoadOptions(player, current, resumeAt));
          player.unMute?.();
          applyPlaybackVolume(player);
          player.playVideo?.();
        } else if (apiReady) {
          mountDeck(activeDeckRef.current, current.id, { title: current.title });
        }
        return;
      }

      if (policy.action === "tryAlternate") {
        alternateState.attempts += 1;
        alternateState.rejectedIds.add(current.id);
        const alternate = await resolveAlternateUpload(current, alternateState.rejectedIds);
        if (!isCurrent() || !youtubeRecoveryScopeMatches(recoveryScope, videoRef.current)) return;
        if (alternate?.id && isTrackAllowed(alternate, store.getState().settings.explicitContent)) {
          alternateState.rejectedIds.add(alternate.id);
          toast(`Trying another upload of “${current.title || "this song"}”.`);
          setPlayerError(null);
          sameIdRetryRef.current = {
            identity: recoveryScope.identity,
            videoId: alternate.id,
            attempts: 0,
          };
          markExpectPlaying();
          dispatch(replaceCurrentYoutubeTrack(alternate));
          return;
        }
      }

      // A failed recovery must preserve the user's selected song. Advancing to
      // another queue entry resets its retry budget and can consume the entire
      // queue (or keep extending radio) while the provider remains unavailable.
      alternateState.rejectedIds.add(current.id);
      getActivePlayer()?.pauseVideo?.();
      stopWithError(policy.error);
    } finally {
      if (failureResolveRef.current === request) failureResolveRef.current = null;
    }
  };
  handlePlaybackFailureRef.current = handlePlaybackFailure;

  const configureAndroidQueue = (player) => {
    if (!player?.androidNative || !nativeQueueEligible) return;
    const currentOccurrenceId = videoRef.current?.queueEntryId;
    const entries = safeQueue.map(track => ({
      occurrenceId: track.queueEntryId,
      videoId: track.id,
      title: (track.title || "HayKasa").slice(0, 300),
    }));
    player.configureQueue({ entries, currentOccurrenceId, repeatAll: repeatModeRef.current === "queue" });
  };

  const hardSwitchOnDeck = (
    key,
    nextVideo,
    { recordCompletion = true } = {},
  ) => {
    if (!nextVideo?.id || !isTrackAllowed(nextVideo, store.getState().settings.explicitContent)) return;
    stopFadeTimers();
    let player = deckPlayerRefs[key].current;
    if (!player) {
      dispatch(setYoutubeVideo(nextVideo));
      return;
    }

    const oldVideoId = videoRef.current?.id;
    if (recordCompletion && status === "authenticated" && oldVideoId) {
      recordPlayEvent(oldVideoId, "completed");
    }
    videoRef.current = nextVideo;
    activeDeckRef.current = key;
    setActiveDeck(key);
    destroyDeck(otherDeck(key));
    preloadedIdRef.current = null;
    preloadingRef.current = null;
    preloadRetryAtRef.current = 0;
    resetActiveRecovery(nextVideo);
    handledOccurrenceRef.current = queueEntryIdentity(nextVideo);
    syncPlaybackClock(0, 0);
    setDeliveredVideoQuality("");
    markExpectPlaying();
    const preferNative = nativeAvailable && supportedMediaProfile(videoVisible ? "video" : "audio") && fallbackOccurrenceRef.current !== queueEntryIdentity(nextVideo);
    if (preferNative && player.provider !== "native") {
      player = mountDeck(key, nextVideo.id, { title: nextVideo.title });
    } else {
      setMediaAsset(null); setMediaQualities([]);
      player?.unMute?.();
      applyPlaybackVolume(player);
      player?.loadVideoById?.(mediaLoadOptions(player, nextVideo, 0));
    }
    resumePlayer(player);
    dispatch(playPause(true));
    dispatch(setYoutubeVideo(nextVideo));
  };

  const mountDeck = (
    key,
    videoId,
    { onFirstPlaying, onDeckReady, autoplay = true, title, forceIframe = false, startSeconds = 0 } = {},
  ) => {
    const track = [videoRef.current, ...queueRef.current].find((item) => item?.id === videoId) || { title };
    if (!isTrackAllowed(track, store.getState().settings.explicitContent)) return null;
    const host = deckHostRefs[key].current;
    if (!host) return null;
    destroyDeck(key);
    const generation = deckGenerationRef.current[key];
    const isCurrent = () => deckGenerationRef.current[key] === generation;

    const playerParams = new URLSearchParams({
      autoplay: autoplay ? "1" : "0",
      start: String(Math.floor(startSeconds)),
      cc_load_policy: captionsEnabled ? "1" : "0",
      controls: "0",
      disablekb: "1",
      enablejsapi: "1",
      fs: "0",
      iv_load_policy: "3",
      modestbranding: "1",
      mute: "1",
      origin: window.location.origin,
      playsinline: "1",
      rel: "0",
      showinfo: "0",
      widget_referrer: window.location.href,
    });
    // Let the official IFrame API create and navigate the iframe. Passing an
    // already-navigating iframe can make the API postMessage to YouTube while
    // the frame still has the app origin, which breaks playback in some
    // browsers with a target-origin mismatch.
    const mount = document.createElement("div");
    mount.id = `youtube-deck-${key}-${generation}`;
    host.replaceChildren(mount);

    let hasUnmutedOnce = false;
    let firstPlayingHandled = false;
    const options = {
      host: "https://www.youtube.com",
      videoId,
      width: "100%",
      height: "100%",
      playerVars: Object.fromEntries(playerParams),
      events: {
        onReady: (event) => {
          if (!isCurrent()) return;
          const frame = event.target.getIframe();
          frame.style.width = "100%";
          frame.style.height = "100%";
          frame.style.pointerEvents = "none";
          frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
          if (key === activeDeckRef.current) {
            syncPlaybackDuration(event.target.getDuration());
            configureAndroidQueue(event.target);
          }
          event.target.mute();
          applyYouTubeCaptions(event.target, captionsEnabled && !karaokeHasLinesRef.current);
          if (playerVideoId(event.target) === videoId && occurrence === queueEntryIdentity(videoRef.current)) onDeckReady?.(event.target);
          const shouldPlay = event.target.provider === "native" || key === activeDeckRef.current
            ? wantsPlayback() : autoplay;
          if (shouldPlay && !event.target.nativeTransportRestored) event.target.playVideo();
        },
        onRepeatConfigured: (event) => {
          if (!isCurrent() || key !== activeDeckRef.current || !event.target.nativeRepeatOne || !endFadeOccurrenceRef.current) return;
          cancelFade();
          applyPlaybackVolume(event.target);
          endFadeOccurrenceRef.current = null;
        },
        onQueueChange: ({ data }) => {
          if (!isCurrent() || key !== activeDeckRef.current || !backgroundAccountRef.current
            || data.currentOccurrenceId === videoRef.current?.queueEntryId) return;
          const snapshot = store.getState();
          const next = snapshot.player.youtubeQueue.find(item => item.queueEntryId === data.currentOccurrenceId && item.id === data.currentVideoId);
          if (!next || !isTrackAllowed(next, snapshot.settings.explicitContent)) return;
          handledOccurrenceRef.current = data.currentOccurrenceId;
          dispatch(setYoutubeVideo(next));
          if (!data.playing) dispatch(playPause(false, { intent: false }));
          syncPlaybackClock(data.position, data.duration);
        },
        onQueueError: ({ data }) => {
          if (!isCurrent() || key !== activeDeckRef.current) return;
          if (data.reason === "native_authorization_unavailable") {
            toast.error("Background queue could not connect. Keep the app open to continue playback.");
            return;
          }
          setPlayerError({ kind: "queue", canRetry: true,
            message: data.reason === "authentication_required"
              ? "Your Android playback session expired. Retry to restore the queue."
              : "Android could not load this song. Retry to restore the queue." });
        },
        onRepeat: () => {
          if (!isCurrent() || key !== activeDeckRef.current) return;
          insights.finish("completed");
          const current = videoRef.current;
          if (status === "authenticated" && current?.id) recordPlayEvent(current.id, "completed");
        },
        onTransportIntent: (event) => {
          if (!isCurrent() || key !== activeDeckRef.current || typeof event.data?.playing !== "boolean") return;
          const playing = event.data.playing;
          userPausedRef.current = !playing;
          isPlayingRef.current = playing;
          if (!playing) clearActiveBufferTimers();
          if (store.getState().player.isPlaying !== playing) dispatch(playPause(playing));
        },
        onTransportError: (event) => {
          if (!isCurrent() || key !== activeDeckRef.current) return;
          clearActiveBufferTimers();
          setPlayerError({
            kind: "transport", canRetry: true, needsSource: event.data?.needsSource === true,
            message: event.data?.needsSource
              ? "The Android playback session ended. Reload the track to restore controls."
              : "Playback controls lost connection. Music may still be playing. Reconnect to restore controls.",
          });
        },
        onTransportRecovered: () => {
          if (isCurrent() && key === activeDeckRef.current) setPlayerError((current) => current?.kind === "transport" ? null : current);
        },
        onTransportCapability: (event) => {
          if (!isCurrent() || key !== activeDeckRef.current || !event.target.androidNative) return;
          setAndroidUpdateRequired(event.data?.version === 0 || event.data?.version === 1);
        },
        onStateChange: (event) => {
          if (!isCurrent()) return;
          if (event.data === MEDIA_PLAYER_STATES.PLAYING) {
            if (!hasUnmutedOnce) {
              hasUnmutedOnce = true;
              if (key === activeDeckRef.current) {
                event.target.unMute();
                applyPlaybackVolume(event.target);
              }
            }
            if (key === activeDeckRef.current) {
              setPlayerError((current) => current?.kind === "transport" ? current : null);
              const playingId = playerVideoId(event.target);
              const playingIdentity = queueEntryIdentity(videoRef.current);
              if (
                activeTrackStartedRef.current.identity !== playingIdentity ||
                activeTrackStartedRef.current.videoId !== playingId ||
                !activeTrackStartedRef.current.startedAt
              ) {
                activeTrackStartedRef.current = {
                  identity: playingIdentity,
                  videoId: playingId,
                  startedAt: performance.now(),
                };
              }
              markActivePlaybackHealthy(key, event.target, generation);
            }
            if (!firstPlayingHandled) {
              firstPlayingHandled = true;
              onFirstPlaying?.(event.target);
            }
            const waiting = handoffWaitingRef.current;
            if (
              waiting?.incomingKey === key &&
              waiting?.nextVideo?.id === playerVideoId(event.target) &&
              isVerifiedIncoming(key, event.target, waiting.nextVideo.id)
            ) {
              completeCrossfade(
                waiting.outgoingKey,
                waiting.incomingKey,
                waiting.nextVideo,
              );
              return;
            }
          }
          if (key !== activeDeckRef.current) return;
          const stateCode = ({ 0: "ended", 1: "playing", 2: "paused", 3: "buffering" })[event.data];
          if (stateCode) recordDiagnostic("playback_state", { code: stateCode });
          // Qualified native intent is delivered separately from observed
          // decoder state. Neither a delayed Pause ACK nor focus suppression
          // may manufacture user intent or trigger corrective renderer commands.
          if (event.target.orderedTransport && event.data === MEDIA_PLAYER_STATES.PAUSED) {
            clearActiveBufferTimers();
            return;
          }
          // Older APKs retain their notification behavior, but cannot be
          // qualified for ordered-state guarantees without a binary update.
          if (event.target.androidNative && event.data === MEDIA_PLAYER_STATES.PAUSED) {
            userPausedRef.current = true;
            clearActiveBufferTimers();
            dispatch(playPause(false, { intent: false }));
            return;
          }
          if (event.data === MEDIA_PLAYER_STATES.PLAYING) {
            if (event.target.androidNative && !event.target.orderedTransport) userPausedRef.current = false;
            if (event.target.orderedTransport && !event.target.nativePlayIntent) return;
            if (!event.target.orderedTransport && userPausedRef.current && !isPlayingRef.current) {
              event.target.pauseVideo?.();
              return;
            }
            userPausedRef.current = false;
            dispatch(playPause(true, { intent: Boolean(event.target.androidNative && !event.target.orderedTransport) }));
          }
          if (
            event.data === MEDIA_PLAYER_STATES.CUED ||
            event.data === MEDIA_PLAYER_STATES.UNSTARTED
          ) {
            if (wantsPlayback()) resumePlayer(event.target);
          }
          if (event.data === MEDIA_PLAYER_STATES.BUFFERING) {
            scheduleActiveBufferRecovery(key, event.target, generation);
          }
          if (
            event.data === MEDIA_PLAYER_STATES.PAUSED &&
            !crossfadeInProgressRef.current &&
            !isSeekGuarded()
          ) {
            if (isPageHidden()) {
              markBackgroundPlayback();
              // Keep foreground-resume intent, but report the actual paused
              // engine state to the UI and notification controls.
              publishMediaPlaybackState(navigator.mediaSession, false);
              dispatch(playPause(false, { intent: false }));
              return;
            }
            clearActiveBufferTimers();
            if (userPausedRef.current) {
              dispatch(playPause(false, { intent: false }));
              return;
            }
            if (wantsPlayback()) {
              resumePlayer(event.target);
              dispatch(playPause(true, { intent: false }));
              return;
            }
          }
          if (event.data === MEDIA_PLAYER_STATES.ENDED) {
            clearActiveBufferTimers();
            if (isRealTrackEnd(event.target)) insights.finish("completed");
            if (!isRealTrackEnd(event.target)) {
              const target = seekGuardRef.current.target ?? event.target.getCurrentTime?.() ?? 0;
              const want = videoRef.current?.id;
              if (want && playerVideoId(event.target) && playerVideoId(event.target) !== want) {
                event.target.loadVideoById?.(mediaLoadOptions(event.target, videoRef.current, Math.max(0, target || 0)));
              } else {
                event.target.seekTo?.(Math.max(0, target), true);
              }
              if (isPlayingRef.current) {
                event.target.unMute?.();
                applyPlaybackVolume(event.target);
                if (!event.target.orderedTransport) event.target.playVideo?.();
              }
              return;
            }
            if (isJamGuestRef.current) {
              dispatch(playPause(false));
              return;
            }

            const endedToken = `${key}:${generation}:${queueEntryIdentity(videoRef.current) || ""}`;
            if (endedTransitionRef.current === endedToken) return;
            endedTransitionRef.current = endedToken;
            const nextVideo = pendingNextRef.current || getNextVideo();
            const incomingKey = otherDeck(key);
            const incoming = deckPlayerRefs[incomingKey].current;
            const incomingMatches =
              incoming &&
              nextVideo &&
              playerVideoId(incoming) === nextVideo.id;
            if (
              crossfadeInProgressRef.current &&
              incomingMatches &&
              isVerifiedIncoming(incomingKey, incoming, nextVideo.id)
            ) {
              completeCrossfade(key, incomingKey, nextVideo);
              return;
            }
            if (crossfadeInProgressRef.current && incomingMatches) {
              handoffWaitingRef.current = {
                outgoingKey: key,
                incomingKey,
                nextVideo,
              };
              applyPlaybackVolume(incoming);
              incoming.unMute?.();
              incoming.playVideo?.();
              if (handoffTimerRef.current) {
                window.clearTimeout(handoffTimerRef.current);
              }
              const handoffStartedAt = performance.now();
              const retryHandoff = () => {
                if (
                  handoffWaitingRef.current?.incomingKey !== incomingKey ||
                  !crossfadeInProgressRef.current
                ) {
                  return;
                }
                const candidate = deckPlayerRefs[incomingKey].current;
                if (isVerifiedIncoming(incomingKey, candidate, nextVideo.id)) {
                  completeCrossfade(key, incomingKey, nextVideo);
                  return;
                }
                candidate?.unMute?.();
                applyPlaybackVolume(candidate);
                candidate?.playVideo?.();
                if (performance.now() - handoffStartedAt >= 10000) {
                  hardSwitchOnDeck(key, nextVideo);
                  return;
                }
                handoffTimerRef.current = window.setTimeout(
                  retryHandoff,
                  200,
                );
              };
              handoffTimerRef.current = window.setTimeout(retryHandoff, 200);
              return;
            }
            if (crossfadeInProgressRef.current && nextVideo) {
              hardSwitchOnDeck(key, nextVideo);
              return;
            }
            if (!crossfadeInProgressRef.current && nextVideo) {
              hardSwitchOnDeck(key, nextVideo);
              return;
            }
            if (!nextVideo) {
              void playNextOrContinueRef.current?.(true);
            }
          }
        },
        onPlaybackQualityChange: (event) => {
          if (!isCurrent() || key !== activeDeckRef.current) return;
          const quality = event.data;
          if (quality) {
            setDeliveredVideoQuality((current) => (current === quality ? current : quality));
          }
        },
        onAutoplayBlocked: () => {
          if (!isCurrent()) return;
          if (isPageHidden() && !userPausedRef.current) {
            markBackgroundPlayback();
            return;
          }
          if (key === activeDeckRef.current) {
            clearActiveBufferTimers();
            void handlePlaybackFailureRef.current?.({ kind: "autoplay" });
          } else {
            recoverFromIncomingFailure(key);
          }
        },
        onError: (event) => {
          if (!isCurrent()) return;
          recordDiagnostic("playback_error", { code: `YOUTUBE_${event.data}` });
          if (key === activeDeckRef.current) {
            clearActiveBufferTimers();
            void handlePlaybackFailureRef.current?.({
              code: event.data,
              kind: "playback",
            });
          } else {
            recoverFromIncomingFailure(key);
          }
        },
      },
    };
    const occurrence = queueEntryIdentity(videoRef.current);
    const mode = videoVisible ? "video" : "audio";
    const profile = supportedMediaProfile(mode);
    const useNative = nativeAvailable && profile && !forceIframe && fallbackOccurrenceRef.current !== occurrence;
    let player;
    if (useNative) {
      player = createNativeMediaDeck({
        host, videoId, mode, profile, title, autoplay, startSeconds,
        maxHeight: qualitySelection === "auto" ? automaticMediaHeight() : Number(qualitySelection),
        audioSettings: audioSettingsRef.current,
        repeatOne: !isJamGuestRef.current && repeatModeRef.current === "one",
        events: options.events,
        onAsset: (result) => {
          if (!isCurrent()) return;
          setSourceAudioReason(null);
          setMediaAsset(result.asset); setMediaQualities(result.qualities || []);
          setDeliveredVideoQuality(result.asset.height ? `${result.asset.height}p` : result.asset.codec);
        },
        onFallback: ({ position, reason }) => {
          if (!isCurrent() || key !== activeDeckRef.current) return;
          const currentOccurrence = queueEntryIdentity(videoRef.current);
          recordDiagnostic("provider", { code: "native_fallback", reason });
          setSourceAudioReason(reason || "source_unavailable");
          fallbackOccurrenceRef.current = currentOccurrence;
          sourceSwitchRef.current = { occurrence: currentOccurrence, position, forceIframe: true };
          setSourceRevision((value) => value + 1);
        },
      });
    } else {
      if (!window.YT?.Player) return null;
      player = new window.YT.Player(mount.id, options);
      setMediaAsset(null); setMediaQualities([]);
    }
    deckPlayerRefs[key].current = player;
    return player;
  };

  const completeCrossfade = (outgoingKey, incomingKey, nextVideo) => {
    if (
      !crossfadeInProgressRef.current ||
      queueEntryIdentity(pendingNextRef.current) !== queueEntryIdentity(nextVideo) ||
      activeDeckRef.current !== outgoingKey
    ) {
      return false;
    }
    const incomingPlayer = deckPlayerRefs[incomingKey].current;
    if (!isVerifiedIncoming(incomingKey, incomingPlayer, nextVideo.id)) {
      return false;
    }

    if (status === "authenticated" && videoRef.current?.id) {
      recordPlayEvent(videoRef.current.id, "completed");
    }
    stopFadeTimers();
    videoRef.current = nextVideo;
    activeDeckRef.current = incomingKey;
    setActiveDeck(incomingKey);
    activeTrackStartedRef.current = {
      identity: queueEntryIdentity(nextVideo),
      videoId: nextVideo.id,
      startedAt: performance.now(),
    };
    resetActiveRecovery(nextVideo);
    activeRecoveryRef.current.lastTime = incomingPlayer.getCurrentTime?.() || 0;
    activeRecoveryRef.current.lastAdvancedAt = performance.now();
    applyPlaybackVolume(incomingPlayer);
    incomingPlayer?.unMute?.();
    incomingPlayer?.playVideo?.();
    const outgoingPlayer = deckPlayerRefs[outgoingKey].current;
    outgoingPlayer?.mute?.();
    outgoingPlayer?.setVolume?.(0);
    outgoingPlayer?.pauseVideo?.();
    handledOccurrenceRef.current = queueEntryIdentity(nextVideo);
    // The crossfade already brought this song to full volume; the start-of-song
    // fade-in must not drop it back to silence.
    crossfadeArrivalRef.current = queueEntryIdentity(nextVideo);
    preloadedIdRef.current = null;
    preloadingRef.current = null;
    preloadRetryAtRef.current = 0;
    syncPlaybackClock(0, incomingPlayer?.getDuration?.());
    dispatch(playPause(true));
    dispatch(setYoutubeVideo(nextVideo));
    return true;
  };

  const runCrossfadeRamp = (outgoingKey, incomingKey, nextVideo, durationSeconds) => {
    const totalMs = Math.max(350, Math.min(durationSeconds * 1000, 10000));
    let elapsedMs = 0;
    let lastFrameAt = performance.now();
    let bufferingSince = null;
    const outgoingGeneration = deckGenerationRef.current[outgoingKey];
    const incomingGeneration = deckGenerationRef.current[incomingKey];

    const step = (now) => {
      if (!crossfadeInProgressRef.current) return;
      if (
        deckGenerationRef.current[outgoingKey] !== outgoingGeneration ||
        deckGenerationRef.current[incomingKey] !== incomingGeneration
      ) {
        stopFadeTimers();
        return;
      }
      const outgoingPlayer = deckPlayerRefs[outgoingKey].current;
      const incomingPlayer = deckPlayerRefs[incomingKey].current;
      const incomingState = incomingPlayer?.getPlayerState?.();
      const incomingMatches = playerVideoId(incomingPlayer) === nextVideo.id;
      const incomingProgress = incomingMatches
        ? noteIncomingProgress(incomingKey, incomingPlayer)
        : null;
      const incomingReady =
        incomingState === MEDIA_PLAYER_STATES.PLAYING &&
        incomingProgress?.lastAdvancedAt > 0 &&
        now - incomingProgress.lastAdvancedAt <= INCOMING_STALL_MS;

      if (!incomingMatches) {
        incomingPlayer?.mute?.();
        stopFadeTimers();
        preloadedIdRef.current = null;
        preloadingRef.current = null;
        preloadRetryAtRef.current = performance.now() + 2000;
        outgoingPlayer?.unMute?.();
        applyPlaybackVolume(outgoingPlayer);
        if (isPlayingRef.current) outgoingPlayer?.playVideo?.();
        return;
      }

      // Never fade the audible deck while the incoming deck is buffering or frozen.
      if (!incomingReady) {
        bufferingSince ??= now;
        lastFrameAt = now;
        applyPlaybackVolume(outgoingPlayer);
        applyPlaybackVolume(incomingPlayer, 0);
        if (now - bufferingSince > 3000) {
          incomingPlayer?.mute?.();
          incomingPlayer?.pauseVideo?.();
          incomingPlayer?.seekTo?.(0, true);
          stopFadeTimers();
          preloadedIdRef.current = null;
          preloadingRef.current = null;
          preloadRetryAtRef.current = performance.now() + 2000;
          outgoingPlayer?.unMute?.();
          applyPlaybackVolume(outgoingPlayer);
          if (isPlayingRef.current) outgoingPlayer?.playVideo?.();
          return;
        }
        crossfadeTimerRef.current = window.requestAnimationFrame(step);
        return;
      }

      bufferingSince = null;
      elapsedMs += now - lastFrameAt;
      lastFrameAt = now;
      const progress = Math.min(1, elapsedMs / totalMs);
      applyPlaybackVolume(outgoingPlayer, Math.cos((progress * Math.PI) / 2));
      applyPlaybackVolume(incomingPlayer, Math.sin((progress * Math.PI) / 2));
      if (progress === 0 || progress === 1 || Math.round(progress * 20) !== Math.round((progress - 0.016) * 20)) {
        setFadeProgress(progress);
      }

      if (progress >= 1) {
        if (!completeCrossfade(outgoingKey, incomingKey, nextVideo)) {
          stopFadeTimers();
          outgoingPlayer?.unMute?.();
          applyPlaybackVolume(outgoingPlayer);
          if (isPlayingRef.current) outgoingPlayer?.playVideo?.();
        }
        return;
      }
      crossfadeTimerRef.current = window.requestAnimationFrame(step);
    };
    crossfadeTimerRef.current = window.requestAnimationFrame(step);
  };

  const startCrossfade = (nextVideo, durationSeconds) => {
    if (crossfadeInProgressRef.current || !nextVideo?.id) return;
    const outgoingKey = activeDeckRef.current;
    const incomingKey = otherDeck(outgoingKey);
    const existing = deckPlayerRefs[incomingKey].current;
    if (
      !isPreloadedFor(nextVideo.id, incomingKey) ||
      (existing && playerVideoId(existing) !== nextVideo.id)
    ) {
      preloadedIdRef.current = null;
      return;
    }

    clearPreloadTimers();
    crossfadeInProgressRef.current = true;
    pendingNextRef.current = nextVideo;
    let expectedIncomingGeneration = deckGenerationRef.current[incomingKey];
    let rampStarted = false;

    const isExpectedIncoming = (player) =>
      deckPlayerRefs[incomingKey].current === player &&
      deckGenerationRef.current[incomingKey] === expectedIncomingGeneration &&
      playerVideoId(player) === nextVideo.id;

    const isFreshIncomingPlaying = (player) =>
      isExpectedIncoming(player) &&
      isVerifiedIncoming(incomingKey, player, nextVideo.id, {
        minAdvance: 0.12,
        maxStallMs: 800,
      }) &&
      (player?.getCurrentTime?.() || 0) < 4;

    const restoreOutgoing = () => {
      const outgoing = deckPlayerRefs[outgoingKey].current;
      const incoming = deckPlayerRefs[incomingKey].current;
      incoming?.mute?.();
      incoming?.setVolume?.(0);
      incoming?.pauseVideo?.();
      incoming?.seekTo?.(0, true);
      stopFadeTimers();
      preloadedIdRef.current = null;
      preloadingRef.current = null;
      preloadRetryAtRef.current = performance.now() + 2000;
      outgoing?.unMute?.();
      applyPlaybackVolume(outgoing);
      if (isPlayingRef.current) outgoing?.playVideo?.();
    };

    failSafeRef.current = window.setTimeout(() => {
      if (!crossfadeInProgressRef.current || rampStarted) return;
      const incoming = deckPlayerRefs[incomingKey].current;
      if (isFreshIncomingPlaying(incoming)) {
        beginRamp(incoming);
        return;
      }
      restoreOutgoing();
    }, 4000);

    const beginRamp = (incomingPlayer) => {
      if (
        rampStarted ||
        !crossfadeInProgressRef.current ||
        queueEntryIdentity(pendingNextRef.current) !== queueEntryIdentity(nextVideo) ||
        !isFreshIncomingPlaying(incomingPlayer)
      ) {
        return;
      }
      rampStarted = true;
      if (failSafeRef.current) {
        window.clearTimeout(failSafeRef.current);
        failSafeRef.current = null;
      }
      if (waitForPlayRef.current) {
        window.clearInterval(waitForPlayRef.current);
        waitForPlayRef.current = null;
      }
      incomingPlayer.mute?.();
      incomingPlayer.setVolume?.(0);
      incomingPlayer.unMute();
      applyPlaybackVolume(incomingPlayer, 0);
      incomingPlayer.playVideo?.();
      const outgoingPlayer = deckPlayerRefs[outgoingKey].current;
      const remaining =
        (outgoingPlayer?.getDuration?.() || 0) -
        (outgoingPlayer?.getCurrentTime?.() || 0);
      const rampSeconds =
        remaining > 0
          ? Math.min(durationSeconds, Math.max(0.35, remaining - 0.15))
          : durationSeconds;
      runCrossfadeRamp(outgoingKey, incomingKey, nextVideo, rampSeconds);
    };

    const waitUntilPlaying = (player) => {
      if (isFreshIncomingPlaying(player)) {
        beginRamp(player);
        return;
      }
      waitForPlayRef.current = window.setInterval(() => {
        if (!crossfadeInProgressRef.current || rampStarted) {
          window.clearInterval(waitForPlayRef.current);
          waitForPlayRef.current = null;
          return;
        }
        if (
          deckPlayerRefs[incomingKey].current !== player ||
          deckGenerationRef.current[incomingKey] !== expectedIncomingGeneration
        ) {
          window.clearInterval(waitForPlayRef.current);
          waitForPlayRef.current = null;
          restoreOutgoing();
          return;
        }
        if (isFreshIncomingPlaying(player)) {
          window.clearInterval(waitForPlayRef.current);
          waitForPlayRef.current = null;
          beginRamp(player);
        }
      }, 80);
    };

    // A cue-only deck has no stale media pipeline, so starting it here avoids
    // both iframe startup latency and background-stream contention.
    if (existing) {
      existing.mute?.();
      existing.setVolume?.(0);
      existing.loadVideoById?.(mediaLoadOptions(existing, nextVideo, 0));
      existing.playVideo?.();
      waitUntilPlaying(existing);
      return;
    }

    const mounted = mountDeck(incomingKey, nextVideo.id, {
      onFirstPlaying: waitUntilPlaying,
      title: nextVideo.title,
    });
    expectedIncomingGeneration = deckGenerationRef.current[incomingKey];
    if (mounted) waitUntilPlaying(mounted);
    else restoreOutgoing();
  };

  const preloadNext = (nextVideo) => {
    if (!isTrackAllowed(nextVideo, store.getState().settings.explicitContent)) return;
    if (!nextVideo?.id || !apiReady || transitionMode === "off" || dataSaver || getActivePlayer()?.provider === "native") return;
    if (nextVideo.thumbnail && typeof window !== "undefined") {
      try {
        const image = new Image();
        image.src = youtubeThumb(nextVideo.thumbnail, "hq");
      } catch {
        // Image preload is best-effort.
      }
    }
    if (crossfadeInProgressRef.current) return;
    if (performance.now() < preloadRetryAtRef.current) return;
    if (!isActivePlaybackHealthy()) {
      preloadRetryAtRef.current = performance.now() + 1000;
      return;
    }
    const idleKey = otherDeck(activeDeckRef.current);
    const idle = deckPlayerRefs[idleKey].current;
    if (isPreloadedFor(nextVideo.id, idleKey)) return;
    if (preloadingRef.current === nextVideo.id && idle) return;
    clearPreloadTimers();
    preloadingRef.current = nextVideo.id;
    let expectedGeneration = deckGenerationRef.current[idleKey];

    const isCurrentIdlePreload = (player) =>
      !crossfadeInProgressRef.current &&
      activeDeckRef.current !== idleKey &&
      deckPlayerRefs[idleKey].current === player &&
      deckGenerationRef.current[idleKey] === expectedGeneration &&
      preloadingRef.current === nextVideo.id;

    const cueIdleDeck = (player) => {
      if (!isCurrentIdlePreload(player)) return;
      clearPreloadTimers();
      player.mute?.();
      player.setVolume?.(0);
      player.pauseVideo?.();
      player.cueVideoById?.(mediaLoadOptions(player, nextVideo, 0));
      const cueStartedAt = performance.now();

      preloadPollTimerRef.current = window.setInterval(() => {
        if (!isCurrentIdlePreload(player)) {
          clearPreloadTimers();
          return;
        }
        const state = player.getPlayerState?.();
        const cueReady =
          playerVideoId(player) === nextVideo.id &&
          (
            state === MEDIA_PLAYER_STATES.CUED ||
            (state === MEDIA_PLAYER_STATES.PAUSED && (player.getDuration?.() || 0) > 0)
          );
        if (cueReady) {
          clearPreloadTimers();
          markPreloaded(nextVideo.id, idleKey);
          preloadingRef.current = null;
          preloadRetryAtRef.current = 0;
          return;
        }
        if (performance.now() - cueStartedAt >= 6000) {
          clearPreloadTimers();
          player.mute?.();
          player.setVolume?.(0);
          player.pauseVideo?.();
          preloadedIdRef.current = null;
          preloadingRef.current = null;
          preloadRetryAtRef.current = performance.now() + 3000;
        }
      }, 100);
    };

    if (idle?.cueVideoById) {
      cueIdleDeck(idle);
      return;
    }

    const mounted = mountDeck(idleKey, nextVideo.id, {
      autoplay: false,
      onDeckReady: cueIdleDeck,
      title: nextVideo.title,
    });
    expectedGeneration = deckGenerationRef.current[idleKey];
    if (!mounted) {
      preloadingRef.current = null;
      preloadRetryAtRef.current = performance.now() + 3000;
    }
  };
  preloadNextRef.current = preloadNext;

  useEffect(() => {
    setNativeAvailable(false);
    setSourceAudioReason(null);
    if (status === "loading") return;
    const controller = new AbortController();
    void fetch("/api/media/resolve", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then((response) => response.ok ? response.json() : { enabled: false })
      .then(({ enabled, reason }) => {
        if (controller.signal.aborted) return;
        setSourceAudioReason(enabled ? null : reason || "source_unavailable");
        if (!enabled) recordDiagnostic("provider", { code: "source_unavailable", reason });
        if (enabled && status === "authenticated" && session?.user?.id && supportedMediaProfile("audio")) { setNativeAvailable(true); setApiReady(true); }
      })
      .catch(() => { if (!controller.signal.aborted) setSourceAudioReason("service_unavailable"); });
    return () => controller.abort();
    // Recheck on sign-in/account changes. Viewport resizing does not change providers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, session?.user?.id]);

  useEffect(() => watchYoutubeIframeApi({
    retry: iframeApiAttempt > 0,
    onReady: () => {
      setIframeApiFailed(false);
      setApiReady(true);
      if (sourceSwitchRef.current?.forceIframe) setSourceRevision((value) => value + 1);
    },
    onError: () => setIframeApiFailed(true),
  }), [iframeApiAttempt]);

  useEffect(() => {
    if (!iframeApiFailed || !video?.id || !isPlaying) return;
    if (nativeAvailable && fallbackOccurrenceRef.current !== queueEntryIdentity(video)) return;
    userPausedRef.current = true;
    trackChangeUntilRef.current = 0;
    setPlayerError({ kind: "provider", canRetry: true, message: "The music player could not connect to YouTube.", detail: "Check your connection and select Retry, or open this track on YouTube." });
    dispatch(playPause(false, { intent: false }));
    recordDiagnostic("provider", { code: "sdk_unavailable" });
  }, [iframeApiFailed, video, isPlaying, nativeAvailable, sourceRevision, dispatch]);

  useEffect(() => {
    const context = `${playbackOwner}:${jam?.code || ""}:${jam?.role || ""}:${Boolean(privateSession)}:${videoVisible}:${nativeAvailable}:${nativeQueueEligible}`;
    const previous = sourceContextRef.current;
    sourceContextRef.current = context;
    if (previous && previous !== context && videoRef.current?.id) {
      const player = getActivePlayer();
      sourceSwitchRef.current = { occurrence: queueEntryIdentity(videoRef.current), position: player?.getCurrentTime?.() ?? restorePosition ?? playbackClock.read().position ?? 0, forceIframe: false };
      destroyDeck("A"); destroyDeck("B");
      setSourceRevision((value) => value + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackOwner, jam?.code, jam?.role, privateSession, videoVisible, nativeAvailable, nativeQueueEligible]);

  useEffect(() => {
    cancelFade();
    if (!video?.id) {
      waitingForProviderRef.current = null;
      cancelCrossfade();
      clearActiveBufferTimers();
      destroyDeck("A");
      destroyDeck("B");
      return;
    }
    if (waitingForProviderRef.current !== queueEntryIdentity(video)) waitingForProviderRef.current = null;
    if (!apiReady) return;
    const requestedSwitch = sourceSwitchRef.current;
    if (requestedSwitch && requestedSwitch.occurrence === queueEntryIdentity(video)) {
      cancelFade(); cancelCrossfade(); clearActiveBufferTimers();
      destroyDeck("A"); destroyDeck("B");
      activeDeckRef.current = "A"; setActiveDeck("A");
      if (requestedSwitch.forceIframe && !window.YT?.Player) {
        // Waiting stops the UI; it must not turn a provider delay into a user Pause.
        waitingForProviderRef.current = wantsPlayback() ? queueEntryIdentity(video) : null;
        dispatch(playPause(false, { intent: false }));
        setPlayerError({ message: "Source playback is unavailable. Waiting for the YouTube player; retry playback if it cannot load." });
        return;
      }
      sourceSwitchRef.current = null;
      // Retry/Pause after the switch was requested takes precedence over its snapshot.
      const shouldPlay = wantsPlayback();
      waitingForProviderRef.current = null;
      userPausedRef.current = !shouldPlay;
      if (shouldPlay) markExpectPlaying();
      dispatch(playPause(shouldPlay, { intent: false }));
      syncPlaybackClock(requestedSwitch.position, 0);
      setPlayerError(null);
      mountDeck("A", video.id, {
        title: video.title, autoplay: shouldPlay,
        forceIframe: requestedSwitch.forceIframe, startSeconds: requestedSwitch.position,
        onDeckReady: (player) => {
          // Initial position belongs to the deck; a later seek or pause takes precedence.
          if (wantsPlayback()) resumePlayer(player); else player.pauseVideo?.();
        },
      });
      return;
    }
    sourceSwitchRef.current = null;
    if (restorePosition !== null && restorePosition !== undefined) {
      cancelCrossfade();
      clearActiveBufferTimers();
      destroyDeck("A");
      destroyDeck("B");
      activeDeckRef.current = "A";
      setActiveDeck("A");
      userPausedRef.current = true;
      syncPlaybackClock(restorePosition, 0);
      setPlayerError(null);
      mountDeck("A", video.id, {
        title: video.title,
        autoplay: false,
        startSeconds: restorePosition,
        onDeckReady: (player) => {
          if (player.provider !== "native") player.cueVideoById?.(mediaLoadOptions(player, video, restorePosition));
          if (wantsPlayback()) resumePlayer(player);
        },
      });
      return;
    }
    markExpectPlaying();
    endedTransitionRef.current = null;
    preloadRetryAtRef.current = 0;
    resetActiveRecovery(video);
    const occurrenceIdentity = queueEntryIdentity(video);
    if (activeTrackStartedRef.current.identity !== occurrenceIdentity) {
      activeTrackStartedRef.current = {
        identity: occurrenceIdentity,
        videoId: video.id,
        startedAt: 0,
      };
    }

    // The crossfade engine already loaded and is playing this exact track; just adopt it.
    if (handledOccurrenceRef.current === occurrenceIdentity) {
      handledOccurrenceRef.current = null;
      return;
    }

    const idleKey = otherDeck(activeDeckRef.current);
    const idle = deckPlayerRefs[idleKey].current;
    const idleId = playerVideoId(idle);
    if (idle && idleId === video.id) {
      if (!isPreloadedFor(video.id, idleKey)) {
        hardSwitchOnDeck(activeDeckRef.current, video, {
          recordCompletion: false,
        });
        return;
      }
      stopFadeTimers();
      const outgoingKey = activeDeckRef.current;
      const idleGeneration = deckGenerationRef.current[idleKey];
      const outgoing = deckPlayerRefs[outgoingKey].current;
      let cancelled = false;
      let promoted = false;
      let poll = null;
      let fallback = null;
      preloadedIdRef.current = null;
      preloadingRef.current = null;
      outgoing?.unMute?.();
      applyPlaybackVolume(outgoing);
      if (isPlayingRef.current) outgoing?.playVideo?.();

      try {
        idle.mute?.();
        idle.setVolume?.(0);
        const t = idle.getCurrentTime?.() || 0;
        if (t > 0.15) idle.seekTo?.(0, true);
        idle.playVideo?.();
      } catch (error) {
        // Preloaded deck may still be buffering.
      }

      const promoteWhenPlaying = () => {
        if (
          cancelled ||
          promoted ||
          deckPlayerRefs[idleKey].current !== idle ||
          deckGenerationRef.current[idleKey] !== idleGeneration ||
          !isVerifiedIncoming(idleKey, idle, video.id)
        ) {
          return false;
        }
        promoted = true;
        if (fallback) {
          window.clearTimeout(fallback);
          fallback = null;
        }
        activeDeckRef.current = idleKey;
        setActiveDeck(idleKey);
        activeTrackStartedRef.current = {
          identity: occurrenceIdentity,
          videoId: video.id,
          startedAt: performance.now(),
        };
        resetActiveRecovery(video);
        activeRecoveryRef.current.lastTime = idle.getCurrentTime?.() || 0;
        activeRecoveryRef.current.lastAdvancedAt = performance.now();
        applyPlaybackVolume(idle);
        idle.unMute?.();
        idle.playVideo?.();
        destroyDeck(outgoingKey);
        setPlayerError(null);
        syncPlaybackClock(idle.getCurrentTime?.(), idle.getDuration?.());
        dispatch(playPause(true, { intent: false }));
        return true;
      };

      if (!promoteWhenPlaying()) {
        poll = window.setInterval(() => {
          if (promoteWhenPlaying() && poll) {
            window.clearInterval(poll);
            poll = null;
          }
        }, 60);
        fallback = window.setTimeout(() => {
          if (!promoted && !cancelled) {
            if (poll) window.clearInterval(poll);
            poll = null;
            hardSwitchOnDeck(outgoingKey, video, {
              recordCompletion: false,
            });
          }
        }, 15000);
      }

      return () => {
        cancelled = true;
        if (poll) window.clearInterval(poll);
        if (fallback) window.clearTimeout(fallback);
      };
    }

    stopFadeTimers();
    preloadedIdRef.current = null;
    preloadingRef.current = null;
    seekGuardRef.current = { seeking: false, until: 0, target: null, videoId: null };
    nearEndStreakRef.current = 0;
    setPlayerError(null);
    syncPlaybackClock(0, 0);
    setDeliveredVideoQuality("");
    dispatch(playPause(true, { intent: false }));
    const existing = getActivePlayer();
    const preferNative = nativeAvailable && supportedMediaProfile(videoVisible ? "video" : "audio") && fallbackOccurrenceRef.current !== occurrenceIdentity;
    if (existing?.loadVideoById && (existing.provider === "native" || !preferNative)) {
      setMediaAsset(null); setMediaQualities([]);
      existing.unMute?.();
      applyPlaybackVolume(existing);
      existing.loadVideoById(mediaLoadOptions(existing, video, 0));
      existing.playVideo?.();
      const nextId = getNextVideo()?.id;
      if (idle && idleId && idleId !== nextId) destroyDeck(idleKey);
      return;
    }
    destroyDeck("A");
    destroyDeck("B");
    activeDeckRef.current = "A";
    setActiveDeck("A");
    mountDeck("A", video.id, { title: video.title });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id, video?.queueEntryId, apiReady, playbackOwner, sourceRevision]);

  useEffect(() => () => {
    cancelFade();
    cancelCrossfade();
    clearActiveBufferTimers();
    destroyDeck("A");
    destroyDeck("B");
    try {
      pipWindowRef.current?.close?.();
    } catch (error) {
      // already closed
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    tickRef.current = () => {
      const activePlayer = getActivePlayer();
      if (!activePlayer?.getCurrentTime) return;
      const time = activePlayer.getCurrentTime();
      const dur = activePlayer.getDuration();
      const guard = seekGuardRef.current;
      const id = playerVideoId(activePlayer);
      const want = videoRef.current?.id;
      const progressIdentity = queueEntryIdentity(videoRef.current);
      const progressQueueEntryId = videoRef.current?.queueEntryId;
      const activeOccurrenceStarted = Boolean(
        progressIdentity
        && activeTrackStartedRef.current.identity === progressIdentity
        && activeTrackStartedRef.current.videoId === id
        && activeTrackStartedRef.current.startedAt,
      );
      if (id === want && activeOccurrenceStarted && Number.isFinite(time) && time >= 0
        && (progressIdentity !== savedProgressRef.current.identity || Math.abs(time - savedProgressRef.current.position) >= 5)
        && activePlayer.getPlayerState?.() !== MEDIA_PLAYER_STATES.CUED) {
        savedProgressRef.current = { identity: progressIdentity, position: time };
        dispatch(setPlaybackPosition({ id, queueEntryId: progressQueueEntryId, position: time }));
      }
      const pendingJamPlayback = pendingJamPlaybackRef.current;
      if (
        queueOccurrenceMatches(videoRef.current, {
          id: pendingJamPlayback?.videoId,
          queueEntryId: pendingJamPlayback?.queueEntryId,
        })
        && id === want
      ) {
        pendingJamPlaybackRef.current = null;
        userPausedRef.current = !pendingJamPlayback.isPlaying;
        if (pendingJamPlayback.isPlaying) {
          if (activePlayer.orderedTransport) activePlayer.playVideo();
          else resumePlayer(activePlayer);
        } else {
          cancelFade();
          activePlayer.pauseVideo?.();
        }
      }

      const pendingJamSeek = pendingJamSeekRef.current;
      if (
        queueOccurrenceMatches(videoRef.current, { id: pendingJamSeek?.videoId, queueEntryId: pendingJamSeek?.queueEntryId })
        && (!id || id === want)
        && safeMediaTime(dur) > 0
      ) {
        const target = Math.min(
          safeMediaTime(pendingJamSeek.currentTime),
          Math.max(0, safeMediaTime(dur) - 0.25),
        );
        pendingJamSeekRef.current = null;
        if (Math.abs(safeMediaTime(time) - target) > 2.5) {
          try {
            activePlayer.seekTo?.(target, true);
            markSeek(target);
          } catch {
            pendingJamSeekRef.current = pendingJamSeek;
          }
        }
      }

      if (
        want
        && (!id || id === want)
        && performance.now() - lastJamPlaybackReportRef.current >= 900
      ) {
        lastJamPlaybackReportRef.current = performance.now();
        window.dispatchEvent(new CustomEvent(JAM_PLAYBACK_STATE_EVENT, {
          detail: {
            videoId: want,
            queueEntryId: videoRef.current?.queueEntryId,
            currentTime: safeMediaTime(time),
            duration: safeMediaTime(dur),
            isPlaying: isPlayingRef.current,
          },
        }));
      }
      watchActiveProgress(
        activeDeckRef.current,
        activePlayer,
        deckGenerationRef.current[activeDeckRef.current],
      );
      if (
        activePlayer.getPlayerState?.() === MEDIA_PLAYER_STATES.BUFFERING
      ) {
        scheduleActiveBufferRecovery(
          activeDeckRef.current,
          activePlayer,
          deckGenerationRef.current[activeDeckRef.current],
        );
      }
      if (want && id && id !== want && !crossfadeInProgressRef.current && !isSeekGuarded()) {
        activePlayer.loadVideoById?.(mediaLoadOptions(activePlayer, videoRef.current, Math.max(0, guard.target || 0)));
        activePlayer.playVideo?.();
        markSeek(guard.target || 0);
        return;
      }
      const seekPending = guard.target != null && (guard.seeking || Math.abs(time - guard.target) > 1.25);
      if (seekPending && !guard.seeking && guard.target != null) {
        try {
          activePlayer.seekTo(guard.target, true);
        } catch (error) {
          // Player is still buffering the seek.
        }
      }
      const visibleTime = safeMediaTime(seekPending ? guard.target : time);
      const visibleDuration = safeMediaTime(dur);
      lastUiClockCommitRef.current = publishPlaybackTick({
        clock: playbackClock,
        position: visibleTime,
        duration: visibleDuration,
        now: performance.now(),
        lastUiCommitAt: lastUiClockCommitRef.current,
        uiIntervalMs: 450,
        commitPosition: setCurrentTime,
      });
      if (visibleDuration > 0 && visibleDuration !== durationRef.current) {
        durationRef.current = visibleDuration;
        setDuration(visibleDuration);
      }
      if (!guard.seeking && guard.target != null && Math.abs(time - guard.target) <= 1.25 && (!want || !id || id === want)) {
        guard.target = null;
      }

      if (isJamGuestRef.current) {
        nearEndStreakRef.current = 0;
        return;
      }

      const nextVideo = getNextVideo();
      if (!crossfadeInProgressRef.current && nextVideo && !isPreloadedFor(nextVideo.id)) {
        preloadNextRef.current(nextVideo);
      }
      if (isSeekGuarded() || !isPlaying || crossfadeInProgressRef.current || !dur) {
        nearEndStreakRef.current = 0;
        return;
      }
      const remaining = dur - time;
      // Fade the last seconds of the track down so it blends into the next one.
      const fadeWindow = Math.min(Number(fadeSeconds) || 0, dur / 3);
      const crossfadeWillRun = crossfadeSeconds > 0 && nextVideo && isPreloadedFor(nextVideo.id);
      if (
        !crossfadeWillRun
        && fadeEnabled !== false
        && !activePlayer.nativeRepeatOne
        && dur > 8
        && fadeWindow >= 0.5
        && want
        && endFadeOccurrenceRef.current !== queueEntryIdentity(videoRef.current)
        && remaining <= fadeWindow
        && remaining > 0.4
      ) {
        endFadeOccurrenceRef.current = queueEntryIdentity(videoRef.current);
        rampVolume(activePlayer, 1, 0, { durationMs: remaining * 1000 });
      }

      const requestedFadeSeconds = crossfadeSeconds;
      // YouTube's first iframe media segment is typically about five seconds.
      // Releasing the outgoing stream sooner leaves headroom for segment two.
      const crossfadeWindow = Math.min(
        requestedFadeSeconds,
        MAX_SAFE_YOUTUBE_CROSSFADE_SECONDS,
      );
      if (crossfadeWindow <= 0) {
        nearEndStreakRef.current = 0;
        return;
      }
      const transitionLeadSeconds = Math.min(
        requestedFadeSeconds,
        crossfadeWindow + 3,
      );
      if (remaining <= transitionLeadSeconds && remaining > 0.25) nearEndStreakRef.current += 1;
      else nearEndStreakRef.current = 0;
      if (!nextVideo) return;
      const ready = isPreloadedFor(nextVideo.id);
      if (ready && nearEndStreakRef.current >= 1) {
        startCrossfade(nextVideo, Math.min(crossfadeWindow, Math.max(remaining - 0.2, 0.8)));
      }
    };
  });

  const remainingAfterCurrent = () => {
    const list = Array.isArray(queueRef.current) ? queueRef.current : [];
    const index = queueTrackIndex(list, videoRef.current);
    if (index < 0) return 0;
    return Math.max(0, list.length - index - 1);
  };

  const extendQueue = async () => {
    if (manualEndRef.current || repeatRef.current) return [];
    const pending = autoExtendingRef.current;
    if (pending?.isCurrent?.()) return pending.promise;
    const isCurrent = capturePlaybackScope({ intent: false });
    if (!isCurrent()) return [];
    if (lastExtendEmptyRef.current && lastExtendScopeRef.current?.()
      && Date.now() - lastExtendAtRef.current < 15000) return [];
    pending?.controller?.abort();
    const request = { isCurrent, controller: new AbortController(), promise: null };
    autoExtendingRef.current = request;
    lastExtendScopeRef.current = isCurrent;
    lastExtendAtRef.current = Date.now();
    request.promise = (async () => {
      try {
        const current = videoRef.current;
        const list = Array.isArray(queueRef.current) ? queueRef.current : [];
        if (!current?.id) return [];

        const origin = (
          playbackContext?.type === "radio" && playbackContext?.id
            ? list.find((item) => item?.id === playbackContext.id)
            : null
        ) || list[0] || current;
        const originArtist = String(
          origin?.radioSeedArtist
          || radioArtistIdentity(origin)
          || current?.radioSeedArtist
          || radioArtistIdentity(current)
          || "",
        ).trim();
        const originSeed = String(
          origin?.seedQuery
          || playbackContext?.name
          || origin?.genre
          || current?.seedQuery
          || current?.genre
          || "",
        ).trim();
        const originGenre = String(origin?.genre || current?.genre || "").trim();
        const seeds = buildRadioDiscoveryQueries(current, {
          originTrack: origin,
          contextName: playbackContext?.name || originSeed,
          limit: 4,
        });
        if (!seeds.length) return [];

        const currentIndex = queueTrackIndex(list, current);
        const upcoming = currentIndex >= 0 ? list.slice(currentIndex + 1) : [];
        const excludedArtists = collectRadioArtistExclusions({
          history: playbackHistory,
          current,
          upcoming,
          historyLimit: 6,
          upcomingLimit: 8,
        });
        const existingIds = new Set(list.map((item) => item?.id).filter(Boolean));

        // YouTube's own Mix gives similar songs by related artists, the way
        // Spotify continues a playlist. Keyword searches stay as a fallback;
        // on their own they mostly return other uploads of the seed song.
        const radioSeeds = [current, origin].filter((track, index, all) => (
          /^[A-Za-z0-9_-]{11}$/.test(String(track?.id || "")) && all.findIndex((other) => other?.id === track.id) === index
        ));
        const radioSearches = radioSeeds.map((track) => requestJson(`/api/youtube-radio?${new URLSearchParams({
          id: track.id,
          q: `${radioArtistIdentity(track) || track.channel || ""} ${track.title || ""}`.trim().slice(0, 100),
        })}`, {
          signal: request.controller.signal,
          fallbackTitle: "Queue search is temporarily unavailable",
          fallbackMessage: "We couldn’t find more tracks right now.",
        }).catch(() => null));

        const searches = await Promise.all([...radioSearches, ...seeds.map((seed) => {
            const params = new URLSearchParams({ type: "video", q: seed });
            if (originArtist) params.set("seedArtist", originArtist);
            return requestJson(buildYoutubeSearchUrl(params, "radio"), {
              signal: request.controller.signal,
              fallbackTitle: "Queue search is temporarily unavailable",
              fallbackMessage: "We couldn’t find more tracks right now.",
            }).catch(() => null);
          })]);

        const pool = [];
        const seenCandidates = new Set();
        for (const data of searches) {
          for (const item of Array.isArray(data?.results) ? data.results : []) {
            if (!item?.id || existingIds.has(item.id) || seenCandidates.has(item.id)) continue;
            seenCandidates.add(item.id);
            pool.push({
              ...item,
              seedQuery: originSeed || item.seedQuery || current?.seedQuery || item.channel,
              genre: originGenre || item.genre || "",
            });
          }
        }

        const nextTracks = diversifyRadioTracks(pool.filter((track) => isTrackAllowed(track, store.getState().settings.explicitContent)), {
          seedArtist: originArtist,
          excludeArtists: excludedArtists,
          excludeTracks: list,
          limit: 16,
          maxPerArtist: 1,
          maxSeedArtist: 0,
          artistGap: 4,
        });

        if (!isCurrent() || request.controller.signal.aborted) return [];
        const previous = new Set(store.getState().player.youtubeQueue.map(queueEntryIdentity));
        if (nextTracks.length > 0) dispatch(appendToQueue(nextTracks));
        if (!isCurrent()) return [];
        // Only normalized occurrences accepted by the reducer may be selected.
        const accepted = store.getState().player.youtubeQueue.filter(track => !previous.has(queueEntryIdentity(track)));
        lastExtendEmptyRef.current = accepted.length === 0;
        return accepted;
      } catch {
        if (isCurrent()) lastExtendEmptyRef.current = true;
        return [];
      } finally {
        if (autoExtendingRef.current === request) autoExtendingRef.current = null;
      }
    })();
    return request.promise;
  };
  extendQueueRef.current = extendQueue;

  const replayCurrent = () => {
    markExpectPlaying();
    seekOnCurrentTrack(0);
    const player = getActivePlayer();
    if (player?.orderedTransport) player.playVideo();
    else resumePlayer(player);
    dispatch(playPause(true));
  };

  // Resolves true when playback moved on, false when nothing else can play.
  // avoidId keeps a failed track from being replayed into an error loop.
  const playNextOrContinue = async (completed = false, { avoidId = null } = {}) => {
    if (isJamGuestRef.current) {
      dispatch(playPause(false));
      return;
    }
    if (!capturePlaybackScope({ intent: false })()) return false;
    const current = videoRef.current;
    if (status === "authenticated" && current?.id) {
      recordPlayEvent(current.id, completed ? "completed" : "skipped");
    }
    if (completed && !avoidId && current?.id && repeatModeRef.current === "one") {
      replayCurrent();
      return true;
    }
    markExpectPlaying();
    dispatch(playPause(true));
    const isCurrent = capturePlaybackScope();
    const selected = store.getState().player;
    const immediate = nextQueueTrack(selected.youtubeQueue, selected.youtubeVideo, repeatRef.current, { avoidId });
    if (immediate) {
      const decision = queueAdvanceDecision(current, immediate, { avoidId });
      if (decision === "blocked") return false;
      if (decision === "replay") {
        replayCurrent();
        return true;
      }
      dispatch(setYoutubeVideo(immediate));
      return true;
    }
    if (manualEndRef.current) {
      userPausedRef.current = true;
      trackChangeUntilRef.current = 0;
      getActivePlayer()?.pauseVideo?.();
      dispatch(playPause(false));
      return false;
    }
    await extendQueueRef.current();
    if (!isCurrent()) return false;
    const latest = store.getState().player;
    const next = nextQueueTrack(latest.youtubeQueue, latest.youtubeVideo, repeatRef.current, { avoidId });
    if (next && next.id !== avoidId) {
      dispatch(setYoutubeVideo(next));
      return true;
    }
    userPausedRef.current = true;
    trackChangeUntilRef.current = 0;
    getActivePlayer()?.pauseVideo?.();
    dispatch(playPause(false));
    return false;
  };
  playNextOrContinueRef.current = playNextOrContinue;

  const handleNextRef = useRef(() => {});
  const handlePlayPauseRef = useRef(() => {});
  const handlePrevRef = useRef(() => {});

  useEffect(() => {
    if (!video?.id || isJamGuest || repeat || queueManualEnd) return;
    if (remainingAfterCurrent() > 2) return;
    void extendQueueRef.current();
  }, [isJamGuest, video?.id, video?.queueEntryId, safeQueue.length, repeat, queueManualEnd, playbackOwner, playbackContext, privateSession]);

  const searchForQueueTracks = async () => {
    const query = addQuery.trim();
    if (!query || addSearching) return;
    setAddSearching(true);
    setAddSearchError("");
    try {
      const data = await requestJson(
        buildYoutubeSearchUrl({ type: "video", q: query }, "queue"),
        {
          fallbackTitle: "Queue search is temporarily unavailable",
          fallbackMessage: "We couldn’t search for tracks. Please try again.",
        },
      );
      const results = Array.isArray(data?.results) ? data.results : [];
      setAddResults(results.filter((item) => item?.id).slice(0, 6).map((item) => decodeTrackFields(item)));
    } catch (error) {
      setAddResults([]);
      setAddSearchError("We couldn’t search for tracks. Please try again.");
    } finally {
      setAddSearching(false);
    }
  };

  const handleAddSearch = (event) => {
    event.preventDefault();
    void searchForQueueTracks();
  };

  const handleAddTrack = (track) => {
    if (jamLocked) return;
    if (jam?.status === "connected") jam.enqueue(track);
    else dispatch(addToQueue(track));
    setAddResults((current) => current.filter((item) => item.id !== track.id));
  };

  useEffect(() => {
    const ms = mediaTheater || pipWindow || pipFloat ? 120 : 500;
    const interval = window.setInterval(() => tickRef.current(), ms);
    return () => window.clearInterval(interval);
  }, [mediaTheater, pipWindow, pipFloat]);

  useEffect(() => {
    const queueRemotePlayback = (event) => {
      const detail = event.detail;
      if (!detail?.videoId || typeof detail.isPlaying !== "boolean") return;
      pendingJamPlaybackRef.current = {
        videoId: detail.videoId,
        queueEntryId: detail.queueEntryId,
        isPlaying: detail.isPlaying,
      };
      tickRef.current();
    };
    const queueRemoteSeek = (event) => {
      const detail = event.detail;
      const time = Number(detail?.currentTime);
      if (!detail?.videoId || !Number.isFinite(time) || time < 0) return;
      pendingJamSeekRef.current = {
        videoId: detail.videoId,
        queueEntryId: detail.queueEntryId,
        currentTime: time,
      };
      tickRef.current();
    };
    window.addEventListener(JAM_REMOTE_PLAYBACK_EVENT, queueRemotePlayback);
    window.addEventListener(JAM_REMOTE_SEEK_EVENT, queueRemoteSeek);
    return () => {
      window.removeEventListener(JAM_REMOTE_PLAYBACK_EVENT, queueRemotePlayback);
      window.removeEventListener(JAM_REMOTE_SEEK_EVENT, queueRemoteSeek);
    };
  }, []);

  useEffect(() => {
    getActivePlayer()?.setRepeatOne?.(!isJamGuest && repeatMode === "one");
    if (getActivePlayer()?.nativeRepeatOne && endFadeOccurrenceRef.current) {
      cancelFade();
      applyPlaybackVolume(getActivePlayer());
      endFadeOccurrenceRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repeatMode, isJamGuest]);

  useEffect(() => {
    configureAndroidQueue(getActivePlayer());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeQueue, repeatMode, queueManualEnd, playbackOwner, jam?.code, privateSession]);

  useEffect(() => {
    const player = getActivePlayer();
    player?.configureAudio?.(audioSettingsRef.current);
    applyPlaybackVolume(player);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackVolume, masterVolume, eqPreset, eqBands, normalization, normalizeLoudness, monoAudio]);

  useEffect(() => {
    applyYouTubeCaptions(getActivePlayer(), captionsEnabled && !karaokeHasLines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captionsEnabled, karaokeHasLines]);

  useEffect(() => {
    const onTheater = (event) => setMediaTheater(event.detail?.active === true);
    window.addEventListener("heykasa:media-theater", onTheater);
    return () => window.removeEventListener("heykasa:media-theater", onTheater);
  }, []);

  useEffect(() => {
    if (!videoId || !apiReady || transitionMode === "off" || dataSaver) return;
    const timer = window.setTimeout(
      () => preloadNextRef.current(getNextVideo()),
      PRELOAD_START_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [videoId, video?.queueEntryId, queue, apiReady, transitionMode, dataSaver]);

  useEffect(() => {
    if (crossfadeInProgressRef.current || isSeekGuarded()) return;
    const player = getActivePlayer();
    if (!player?.getPlayerState) return;
    if (player.orderedTransport) {
      // Read the store now: a native command can arrive between the render
      // scheduling this effect and its execution.
      const wanted = store.getState().player.isPlaying === true;
      userPausedRef.current = !wanted;
      isPlayingRef.current = wanted;
      if (wanted === player.nativePlayIntent) return;
      if (wanted) resumePlayer(player, { explicitUserAction: true });
      else player.pauseVideo();
      return;
    }
    if (isPlaying) {
      userPausedRef.current = false;
      resumePlayer(player);
      return;
    }
    if (userPausedRef.current && !fadeTimerRef.current) {
      player.pauseVideo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  useEffect(() => {
    const canRestoreVolume = () => (
      (typeof document === "undefined" || document.visibilityState === "visible")
      && !crossfadeInProgressRef.current
      && !fadeTimerRef.current
    );
    const scheduleVolumeRestore = () => {
      volumeRestoreRef.current.clear();
      volumeRestoreRef.current = armVolumeRestore({
        apply: () => {
          if (!canRestoreVolume()) return;
          applyPlaybackVolume(getActivePlayer());
        },
        shouldApply: canRestoreVolume,
      });
    };
    const resumeAfterBackground = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        if (!userPausedRef.current && (isPlayingRef.current || pageHiddenWhilePlayingRef.current)) {
          pageHiddenWhilePlayingRef.current = true;
        }
        volumeRestoreRef.current.clear();
        return;
      }
      const shouldResume = pageHiddenWhilePlayingRef.current && !userPausedRef.current;
      pageHiddenWhilePlayingRef.current = false;
      // Arm before resume because the iframe can asynchronously snap its own
      // volume back to 100 while processing visibility/unmute transitions.
      scheduleVolumeRestore();
      if (shouldResume && !getActivePlayer()?.orderedTransport) {
        resumePlayer(getActivePlayer());
        dispatch(playPause(true, { intent: false }));
      }
    };
    const markHidden = () => {
      if (!userPausedRef.current && isPlayingRef.current) {
        pageHiddenWhilePlayingRef.current = true;
      }
    };
    document.addEventListener("visibilitychange", resumeAfterBackground);
    window.addEventListener("focus", resumeAfterBackground);
    window.addEventListener("pageshow", resumeAfterBackground);
    window.addEventListener("pagehide", markHidden);
    document.addEventListener("freeze", markHidden);
    document.addEventListener("resume", resumeAfterBackground);
    return () => {
      volumeRestoreRef.current.clear();
      document.removeEventListener("visibilitychange", resumeAfterBackground);
      window.removeEventListener("focus", resumeAfterBackground);
      window.removeEventListener("pageshow", resumeAfterBackground);
      window.removeEventListener("pagehide", markHidden);
      document.removeEventListener("freeze", markHidden);
      document.removeEventListener("resume", resumeAfterBackground);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  // Fade a newly-started track in from silence (song B after song A ends, or a manual pick).
  useEffect(() => {
    endFadeOccurrenceRef.current = null;
    if (fadeEnabled === false || !video?.id) return undefined;
    if (crossfadeArrivalRef.current && crossfadeArrivalRef.current === queueEntryIdentity(video)) {
      crossfadeArrivalRef.current = null;
      return undefined;
    }
    applyPlaybackVolume(getActivePlayer(), 0);
    let cancelled = false;
    let attempts = 0;
    const tryFadeIn = () => {
      fadeInTimerRef.current = null;
      if (cancelled) return;
      const player = getActivePlayer();
      const ready = player?.getPlayerState?.() === MEDIA_PLAYER_STATES.PLAYING
        && playerVideoId(player) === video.id;
      if (ready) {
        rampVolume(player, 0, 1);
        return;
      }
      attempts += 1;
      if (attempts < 50) fadeInTimerRef.current = window.setTimeout(tryFadeIn, 150);
    };
    tryFadeIn();
    return () => {
      cancelled = true;
      if (fadeInTimerRef.current) window.clearTimeout(fadeInTimerRef.current);
      fadeInTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id, video?.queueEntryId]);

  const seekOnCurrentTrack = (nextTime, { dragging = false } = {}) => {
    if (isJamGuestRef.current) return;
    cancelFade();
    endFadeOccurrenceRef.current = null;
    const player = getActivePlayer();
    const dur = player?.getDuration?.() || 0;
    const raw = Math.max(0, Number(nextTime) || 0);
    const time = dur > 1 ? Math.min(raw, dur - 0.25) : raw;
    hushIdleDeck();
    preloadedIdRef.current = null;
    const requestedFadeSeconds = Number(crossfadeSeconds) || 0;
    markSeek(time, dragging);
    syncPlaybackClock(time, dur);
    const want = videoRef.current?.id;
    try {
      const loadedId = playerVideoId(player);
      if (want && loadedId && loadedId !== want) {
        player.loadVideoById?.(mediaLoadOptions(player, videoRef.current, time));
      } else {
        player?.seekTo?.(time, true);
      }
      if (isPlayingRef.current && !player?.orderedTransport) {
        player?.unMute?.();
        applyPlaybackVolume(player);
        player?.playVideo?.();
      }
    } catch (error) {
      // Player may still be loading the current video.
    }
  };

  const handlePlayPause = () => {
    if (isJamGuestRef.current) return;
    abortCrossfade();
    cancelFade();
    const player = getActivePlayer();

    if (store.getState().player.isPlaying) {
      userPausedRef.current = true;
      isPlayingRef.current = false;
      pageHiddenWhilePlayingRef.current = false;
      dispatch(playPause(false));
      player?.pauseVideo?.();
      return;
    }

    userPausedRef.current = false;
    isPlayingRef.current = true;
    dispatch(playPause(true));
    if (!player?.playVideo) return;
    player.unMute?.();
    applyPlaybackVolume(player);
    player.playVideo();
  };
  handlePlayPauseRef.current = handlePlayPause;

  useEffect(() => {
    const toggle = () => handlePlayPauseRef.current();
    window.addEventListener(DESKTOP_PLAY_PAUSE_EVENT, toggle);
    return () => window.removeEventListener(DESKTOP_PLAY_PAUSE_EVENT, toggle);
  }, []);

  const handleRetryPlayback = async () => {
    const current = videoRef.current;
    if (!current?.id) return;
    if (playerError?.kind === "queue") {
      const player = getActivePlayer();
      if (!player?.androidNative) return;
      const resumeAt = Math.max(0, player.getCurrentTime?.() || playbackClock.read().position || 0);
      setPlayerError(null);
      markExpectPlaying();
      dispatch(playPause(true));
      // Retry must resolve a fresh source even at 0 seconds; selecting the
      // failed native occurrence would reuse its stale asset instead.
      player.loadVideoById({ ...mediaLoadOptions(player, current, resumeAt), occurrenceId: null });
      return;
    }
    if (playerError?.kind === "transport") {
      const player = getActivePlayer();
      if (!player?.orderedTransport) return;
      const identity = queueEntryIdentity(current);
      if (playerError.needsSource) {
        setPlayerError(null);
        player.reloadTransportSource({ autoplay: store.getState().player.isPlaying });
      } else {
        try { await player.reconnectControls(); }
        catch (error) {
          if (getActivePlayer() !== player || queueEntryIdentity(videoRef.current) !== identity) return;
          setPlayerError({ kind: "transport", canRetry: true, needsSource: error?.needsSource === true,
            message: error?.needsSource ? "The Android playback session ended. Reload the track to restore controls." : "Playback controls could not reconnect. Retry to restore controls." });
        }
      }
      return;
    }
    abortCrossfade();
    setPlayerError(null);
    markExpectPlaying();
    dispatch(playPause(true));
    if (iframeApiFailed) {
      setIframeApiFailed(false);
      setIframeApiAttempt((value) => value + 1);
      return;
    }
    const player = getActivePlayer();
    if (!player?.playVideo) {
      if (apiReady) mountDeck(activeDeckRef.current, current.id, { title: current.title });
      return;
    }
    const resumeAt = Math.max(0, player.getCurrentTime?.() || playbackClock.read().position || 0);
    if (playerVideoId(player) !== current.id) {
      player.loadVideoById?.(mediaLoadOptions(player, current, resumeAt));
    }
    player.unMute?.();
    applyPlaybackVolume(player);
    player.playVideo();
  };

  // Ramp the outgoing track down before a manual skip, then restore the level if the queue had nowhere to go.
  const fadeOutThenSkip = (run) => {
    const player = getActivePlayer();
    const seconds = Math.min(Number(fadeSeconds) || 0, MAX_SKIP_FADE_SECONDS);
    if (fadeEnabled === false || !player || !isPlaying || seconds < 0.05) {
      run();
      return;
    }
    const fromIdentity = queueEntryIdentity(videoRef.current);
    rampVolume(player, 1, 0, {
      durationMs: seconds * 1000,
      onDone: () => {
        if (queueEntryIdentity(videoRef.current) !== fromIdentity || userPausedRef.current) return;
        run();
        window.setTimeout(() => {
          if (queueEntryIdentity(videoRef.current) === fromIdentity && !fadeTimerRef.current) {
            applyPlaybackVolume(getActivePlayer(), 1);
          }
        }, 250);
      },
    });
  };

  const handleNext = ({ completed = false } = {}) => {
    if (isJamGuestRef.current) {
      jamRef.current?.requestAuxSkip?.();
      return;
    }
    // A finished track has already faded out via the near-end ramp.
    if (completed) {
      void playNextOrContinue(completed);
      return;
    }
    fadeOutThenSkip(() => {
      void playNextOrContinue(completed);
    });
  };
  handleNextRef.current = handleNext;

  useEffect(() => {
    const skip = () => handleNextRef.current();
    window.addEventListener(JAM_AUX_SKIP_EVENT, skip);
    window.addEventListener(DESKTOP_SKIP_EVENT, skip);
    return () => {
      window.removeEventListener(JAM_AUX_SKIP_EVENT, skip);
      window.removeEventListener(DESKTOP_SKIP_EVENT, skip);
    };
  }, []);

  const handleSkipPlaybackFailure = () => {
    if (isJamGuestRef.current) {
      jamRef.current?.requestAuxSkip?.();
      return;
    }
    setPlayerError(null);
    void playNextOrContinue();
  };

  const handlePrev = () => {
    if (isJamGuestRef.current) return;
    if (playbackClock.read().position > 3 || !playbackHistory.length) {
      seekOnCurrentTrack(0);
      return;
    }
    fadeOutThenSkip(() => {
      if (status === "authenticated" && videoRef.current?.id) {
        recordPlayEvent(videoRef.current.id, "skipped");
      }
      markExpectPlaying();
      dispatch(playPause(true));
      dispatch(playPreviousFromHistory());
    });
  };

  handlePrevRef.current = handlePrev;

  useEffect(() => {
    const prev = () => handlePrevRef.current();
    window.addEventListener(DESKTOP_PREV_EVENT, prev);
    return () => window.removeEventListener(DESKTOP_PREV_EVENT, prev);
  }, []);

  const closePictureInPicture = () => {
    try {
      pipWindowRef.current?.close?.();
    } catch (error) {
      // Window may already be closed.
    }
    pipWindowRef.current = null;
    pipMountRef.current = null;
    setPipWindow(null);
    setPipFloat(false);
  };

  const openDocumentPip = async () => {
    if (!window.documentPictureInPicture?.requestWindow) return false;
    try {
      const pip = await window.documentPictureInPicture.requestWindow({ width: 420, height: 520 });
      const { PIP_DOCUMENT_STYLES } = await import("@/components/MusicPlayer/PictureInPictureWindow");
      const style = pip.document.createElement("style");
      style.textContent = PIP_DOCUMENT_STYLES;
      pip.document.head.appendChild(style);
      const mount = pip.document.createElement("div");
      mount.id = "HayKasa-pip";
      mount.style.height = "100%";
      pip.document.body.appendChild(mount);
      pip.addEventListener("pagehide", () => {
        pipWindowRef.current = null;
        pipMountRef.current = null;
        setPipWindow(null);
      });
      pipWindowRef.current = pip;
      pipMountRef.current = mount;
      setPipWindow(pip);
      return true;
    } catch (error) {
      return false;
    }
  };

  const togglePictureInPicture = async () => {
    if (pictureInPicture === false || (!dataSaver && !audioOnly)) return;
    if (pipWindowRef.current || pipFloat) {
      closePictureInPicture();
      return;
    }
    abortCrossfade();
    const opened = await openDocumentPip();
    if (!opened) setPipFloat(true);
  };

  const playQueueItem = (item) => {
    if (!item?.id || isJamGuestRef.current) return;
    if (status === "authenticated" && video?.id) recordPlayEvent(video.id, "skipped");
    abortCrossfade();
    markExpectPlaying();
    dispatch(playPause(true));
    dispatch(setYoutubeVideo(item));
  };

  const toggleLyrics = () => {
    if (syncedLyrics === false) return;
    requestMediaPresentation("lyrics");
  };

  const seekBy = (amount) => {
    const base = seekGuardRef.current.target ?? playbackClock.read().position;
    seekOnCurrentTrack(Math.max(0, base + amount));
  };

  const handleSeek = (event) => {
    seekOnCurrentTrack(Number(event.target.value), { dragging: seekGuardRef.current.seeking });
  };

  const endSeekDrag = (event) => {
    seekOnCurrentTrack(Number(event.currentTarget.value));
    seekGuardRef.current.seeking = false;
    seekGuardRef.current.until = performance.now() + SEEK_GUARD_MS;
  };

  const toggleShortcutMute = () => {
    const current = Number(masterVolume) || 0;
    if (current > 0) {
      lastShortcutVolumeRef.current = current;
      dispatch(updateSetting({ key: "masterVolume", value: 0 }));
      return;
    }
    dispatch(updateSetting({
      key: "masterVolume",
      value: lastShortcutVolumeRef.current > 0 ? lastShortcutVolumeRef.current : 1,
    }));
  };

  useKeyboardShortcuts({
    enabled: Boolean(video),
    onTogglePlay: handlePlayPause,
    onPrevious: handlePrev,
    onNext: handleNext,
    onSeekRelative: seekBy,
    onToggleMute: letterShortcutsEnabled ? toggleShortcutMute : undefined,
    seekStep: 5,
  });

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (!video) return;
      const target = event.target;
      if (isEditableKeyboardTarget(target) || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === "Escape") return;

      if (!letterShortcutsEnabled) return;

      if (event.key === "f" || event.key === "F" || event.key === "v" || event.key === "V") {
        if (mediaTheater || document.querySelector("[data-testid=\"kasa-media-overlay\"]")) return;
        if (!dataSaver && !audioOnly) requestMediaPresentation("expand");
      } else if (event.key === "j" || event.key === "J") {
        seekBy(-10);
      } else if (event.key === "l" || event.key === "L") {
        seekBy(10);
      } else if (event.shiftKey && (event.key === "N" || event.key === "n")) {
        handleNext();
      } else if (event.key === "t" || event.key === "T") {
        toggleLyrics();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });

  useEffect(() => {
    if (!("mediaSession" in navigator) || !video) return undefined;
    publishMediaMetadata(navigator.mediaSession, {
      title: video.title || "HayKasa",
      artist: video.channel || "",
      artwork: video.thumbnail
        ? [{ src: video.thumbnail, sizes: "480x360", type: "image/jpeg" }]
        : [],
    }, window.MediaMetadata);
    publishMediaPlaybackState(navigator.mediaSession, isPlaying);
    const setAction = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };
    setAction("play", () => {
      if (isJamGuestRef.current) return;
      userPausedRef.current = false;
      dispatch(playPause(true));
      resumePlayer(getActivePlayer(), { explicitUserAction: true });
    });
    setAction("pause", () => {
      if (isJamGuestRef.current) return;
      // A notification/headset Pause is explicit user intent even when hidden.
      userPausedRef.current = true;
      pageHiddenWhilePlayingRef.current = false;
      clearActiveBufferTimers();
      publishMediaPlaybackState(navigator.mediaSession, false);
      dispatch(playPause(false));
      getActivePlayer()?.pauseVideo?.();
    });
    setAction("stop", () => {
      if (isJamGuestRef.current) return;
      userPausedRef.current = true;
      pageHiddenWhilePlayingRef.current = false;
      dispatch(playPause(false));
      getActivePlayer()?.pauseVideo?.();
      seekOnCurrentTrack(0);
    });
    setAction("previoustrack", handlePrev);
    setAction("nexttrack", handleNext);
    setAction("seekbackward", (details) => seekBy(-(details?.seekOffset || 10)));
    setAction("seekforward", (details) => seekBy(details?.seekOffset || 10));
    setAction("seekto", (details) => {
      if (Number.isFinite(details?.seekTime)) seekOnCurrentTrack(details.seekTime);
    });
    return () => {
      ["play", "pause", "stop", "previoustrack", "nexttrack", "seekbackward", "seekforward", "seekto"]
        .forEach((action) => setAction(action, null));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, isPlaying]);

  const mediaPosition = Math.max(0, Math.floor(Number(currentTime) || 0));
  useEffect(() => {
    if (!("mediaSession" in navigator) || !video || !(duration > 0)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: 1,
        position: Math.min(mediaPosition, duration),
      });
    } catch {
      // setPositionState is unsupported here.
    }
  }, [duration, mediaPosition, video]);

  if (!video?.id) return null;

  const outgoingOpacity = 1 - fadeProgress;
  const incomingOpacity = fadeProgress;

  const openVideoPresentation = () => {
    if (dataSaver || audioOnly) return;
    closePictureInPicture();
    requestMediaPresentation("expand");
  };

  const toggleShuffle = () => {
    if (isJamGuest) return;
    dispatch(setQueueShuffle(!shuffle));
  };
  const currentQueueIndex = queueTrackIndex(safeQueue, video);
  const upcoming = currentQueueIndex === -1 ? safeQueue : safeQueue.slice(currentQueueIndex + 1);
  const queueControls = {
    track: video, queue: safeQueue, disabled: jamLocked, onSelect: playQueueItem,
    canUndoQueue: Boolean(queueUndo),
    onQueueEdit: (edit) => {
      if (jamLocked) return;
      if (edit.kind === "clear") { manualEndRef.current = true; setRepeat(false); }
      dispatch(editQueue({ ...edit, now: Date.now() }));
    },
    onQueueUndo: () => { if (!jamLocked) dispatch(undoQueueEdit({ now: Date.now() })); },
    onSaveQueue: status === "authenticated" ? async (name) => {
      const result = await createPlaylist(name, { songs: safeQueue.map((track) => track.id) });
      if (!result?.success) throw new Error(result?.message || "Playlist could not be saved.");
      window.dispatchEvent(new Event("heykasa:playlists-changed"));
    } : undefined,
  };
  return (
    <div
      data-testid="youtube-player"
      data-provider-quality={deliveredVideoQuality || undefined}
      className="yt-player--docked relative w-full"
      onClick={(event) => event.stopPropagation()}
    >
      <div
        data-testid="youtube-decks"
        style={!videoVisible ? hiddenYoutubeViewportStyle() : undefined}
        data-hidden-provider-width={!videoVisible ? HIDDEN_YOUTUBE_VIEWPORT.width : undefined}
        data-hidden-provider-height={!videoVisible ? HIDDEN_YOUTUBE_VIEWPORT.height : undefined}
        className={pipFloat && videoVisible
          ? "yt-crop yt-pip-float yt-video-floating bg-black"
          : videoVisible
            ? "yt-crop yt-dock-preview bg-black"
            : "yt-crop yt-audio-stage"}
      >
        {["A", "B"].map((key) => (
          <div
            key={key}
            data-active-deck={key === activeDeck ? "true" : "false"}
            className="absolute inset-0 h-full w-full"
            style={{ opacity: key === activeDeck ? outgoingOpacity : incomingOpacity }}
          >
            <div
              ref={deckHostRefs[key]}
              className="yt-crop-frame h-full w-full"
            />
          </div>
        ))}
        <div className="yt-chrome-mask" aria-hidden="true" />
        {karaokeSurface && captionsEnabled ? (
          <ClockedCaptionKaraoke clock={playbackClock} enabled={karaokeSurface && captionsEnabled} lines={karaokeLines} />
        ) : null}
        {videoVisible && !pipFloat && !playerError && (
          <button
            type="button"
            data-testid="video-tap-target"
            aria-label="Expand video"
            className="absolute inset-0 z-[16] border-0 bg-transparent"
            onClick={(event) => {
              event.stopPropagation();
              openVideoPresentation();
            }}
          />
        )}
        {pipFloat && videoVisible && (
          <div className="absolute inset-x-0 top-0 z-30 flex justify-end bg-gradient-to-b from-black/80 to-transparent">
            <button type="button" aria-label="Expand floating video" title="Expand video" onClick={openVideoPresentation} className="grid h-12 w-12 place-items-center text-white hover:bg-white/20"><FiMaximize2 size="1em" /></button>
            <button type="button" aria-label="Close floating video" title="Close floating video" onClick={closePictureInPicture} className="grid h-12 w-12 place-items-center text-white hover:bg-white/20"><FiX size="1em" /></button>
          </div>
        )}
        {playerError && pipFloat && (
          <div
            className="absolute inset-0 z-10 grid place-content-center bg-black/90 p-3 text-center"
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
          >
            <p className="text-xs font-medium text-white">{playerError.message}</p>
            {playerError.detail && <p className="mt-1 text-xs text-gray-300">{playerError.detail}</p>}
          {sourceAudioReason && <p className="mt-1 text-xs text-gray-300">{sourceAudioFallbackMessage(sourceAudioReason)}</p>}
            {playerError.kind === "autoplay" && (
              <p className="mt-1 text-[11px] text-gray-300">You may need to allow autoplay in your browser settings.</p>
            )}
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {playerError.canRetry !== false && <button type="button" onClick={handleRetryPlayback} className="min-h-12 rounded-md bg-[#096192] px-3 text-xs font-semibold text-white hover:bg-[#1171ba]">Retry</button>}
              <Link href={`/search/${encodeURIComponent(`${video.title || ""} ${video.channel || ""}`.trim().slice(0, 100))}`} className="inline-flex min-h-12 items-center rounded-md bg-white/10 px-3 text-xs font-semibold text-white">Search other versions</Link>
              <button type="button" onClick={handleSkipPlaybackFailure} disabled={jamLocked} className="min-h-12 rounded-md bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40">Skip</button>
              <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center rounded-md bg-white/10 px-3 text-xs font-semibold text-white underline underline-offset-2 hover:bg-white/20">Open YouTube</a>
            </div>
          </div>
        )}
      </div>
      {playerError && (
        <div
          data-testid="playback-feedback"
          className="yt-dock-feedback absolute z-20 border-t border-white/10 bg-[var(--navy-surface)] px-4 py-3 text-left"
          role="alert"
          aria-live="assertive"
          aria-atomic="true"
        >
          <div className="flex items-start gap-3">
            <details className="min-w-0 flex-1">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                <span className="text-sm font-medium text-white">{playerError.message}</span>
                <span className="shrink-0 text-xs text-[var(--text)] underline underline-offset-2">Details</span>
              </summary>
              {playerError.detail && <p className="mt-2 text-xs text-gray-300">{playerError.detail}</p>}
              {sourceAudioReason && <p className="mt-2 text-xs text-gray-300">{sourceAudioFallbackMessage(sourceAudioReason)}</p>}
              {playerError.kind === "autoplay" && (
                <p className="mt-2 text-xs text-gray-300">You may need to allow autoplay in your browser settings.</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href={`/search/${encodeURIComponent(`${video.title || ""} ${video.channel || ""}`.trim().slice(0, 100))}`} className="inline-flex min-h-12 items-center rounded-md bg-white/10 px-3 text-xs font-semibold text-white">Search other versions</Link>
                <button type="button" onClick={handleSkipPlaybackFailure} disabled={jamLocked} className="min-h-12 rounded-md bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40">Skip</button>
                <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center rounded-md bg-white/10 px-3 text-xs font-semibold text-white underline underline-offset-2 hover:bg-white/20">Open YouTube</a>
              </div>
            </details>
            {playerError.canRetry !== false && <button type="button" onClick={handleRetryPlayback} className="min-h-12 shrink-0 rounded-md bg-[#096192] px-3 text-xs font-semibold text-white hover:bg-[#1171ba]">Retry</button>}
          </div>
        </div>
      )}
      {!playerError && androidUpdateRequired && (
        <div data-testid="android-player-update" role="status" aria-live="polite"
          className="yt-dock-feedback absolute z-20 border-t border-white/10 bg-[var(--navy-surface)] px-4 py-3 text-left">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 text-sm leading-6 text-[var(--text)]">
              Update HayKasa for Android for the latest playback fixes. Check settings for available updates.
            </p>
            <Link href="/settings#android-app-heading"
              className="btn-primary min-h-12 max-w-full shrink-0 whitespace-normal px-4 text-center text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
              Check app updates
            </Link>
          </div>
        </div>
      )}
      <PlayerDock
        track={video} playing={isPlaying} position={currentTime} duration={duration}
        disabled={isJamGuest} nextDisabled={jamLocked} shuffle={shuffle} repeat={repeat} repeatOne={repeatMode === "one"}
        onShuffle={toggleShuffle} onRepeat={() => setRepeatMode((value) => value === "off" ? "queue" : value === "queue" ? "one" : "off")}
        onPlayPause={handlePlayPause} onPrevious={handlePrev} onNext={() => handleNext()}
        onSeek={seekOnCurrentTrack} favourite={<FavouriteTrackButton track={video} className="!h-12 !w-12" />}
        qualityControl={<PlaybackQualityControl provider={getActivePlayer()?.provider} asset={mediaAsset} qualities={mediaQualities} selection={qualitySelection} disabled={isJamGuest} onChange={(selection) => {
          const player = getActivePlayer();
          if (!player || isJamGuest) return;
          setQualitySelection(selection);
          sourceSwitchRef.current = { occurrence: queueEntryIdentity(video), position: player.getCurrentTime(), forceIframe: false };
          fallbackOccurrenceRef.current = null;
          setSourceRevision((value) => value + 1);
        }} />}
        volume={<PlayerVolume />} queue={safeQueue} onSelect={playQueueItem}
        onQueueEdit={queueControls.onQueueEdit} onQueueUndo={queueControls.onQueueUndo}
        canUndoQueue={queueControls.canUndoQueue} onSaveQueue={queueControls.onSaveQueue}
        trackActions={<AddToPlaylistButton track={video} className="!h-12 !w-12" />}
        queueSearch={<div className="mb-4 border-b border-white/10 pb-4">
          <form onSubmit={handleAddSearch} className="flex gap-2">
            <input aria-label="Find songs to add" value={addQuery} onChange={(event) => setAddQuery(event.target.value)} placeholder="Find a song" className="h-12 min-w-0 flex-1 rounded border border-white/20 bg-transparent px-3 text-sm" />
            <button type="submit" aria-label="Search queue additions" disabled={addSearching || jamLocked} className="grid h-12 w-12 place-items-center rounded bg-white/10 disabled:opacity-40"><FiSearch size="1em" /></button>
          </form>
          {addSearchError && <p role="alert" className="mt-2 text-sm text-red-300">{addSearchError}</p>}
          {addResults.map((item) => <div key={item.id} className="mt-2 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
            <button type="button" aria-label={`Add ${item.title} to queue`} onClick={() => handleAddTrack(item)} disabled={jamLocked} className="grid h-12 w-12 place-items-center rounded hover:bg-white/10"><FiPlus size="1em" /></button>
          </div>)}
        </div>}
        onPip={togglePictureInPicture} pipActive={Boolean(pipWindow || pipFloat)}
        pipLabel={videoVisible ? "Floating player unavailable while video is visible" : typeof window !== "undefined" && window.documentPictureInPicture?.requestWindow ? "Floating player controls" : "Floating player"}
        pipDisabled={pictureInPicture === false || videoVisible}
        videoAvailable={videoVisible}
        playbackClock={playbackClock}
        onLyrics={syncedLyrics !== false ? toggleLyrics : undefined}
      />
      {pipFloat && !videoVisible && <FloatingPlayer track={video} playing={isPlaying} disabled={isJamGuest} onPlayPause={handlePlayPause} onNext={() => handleNext()} onClose={closePictureInPicture} />}
      {pipWindow && pipMountRef.current && (
        <ClockedPictureInPictureWindow
          clock={playbackClock}
          container={pipMountRef.current}
          video={video}
          isPlaying={isPlaying}
          lines={lyricsQuery.lines}
          queue={upcoming}
          onPlayPause={handlePlayPause}
          onSeekBy={seekBy}
          onNext={() => handleNext()}
          onSelect={playQueueItem}
          onClose={closePictureInPicture}
        />
      )}
    </div>
  );
}

export default React.memo(YouTubePlayer);
