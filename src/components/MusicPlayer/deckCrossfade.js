// Dual-deck crossfade engine for YouTubePlayer: preload the next song on the
// idle deck, ramp both decks, and hand playback over. Built every render from
// the player's refs and helpers, so it sees exactly what inline closures did.
import { playPause, setYoutubeVideo } from "@/redux/features/playerSlice";
import { queueEntryIdentity } from "@/utils/playerQueue.mjs";
import { youtubeThumb } from "@/utils/imageOptimize";
import { isTrackAllowed } from "@/utils/explicitContent.mjs";
import { transitionGains } from "@/utils/transitions.mjs";
import { MEDIA_PLAYER_STATES } from "./media/mediaPlayerStates.mjs";

export function createDeckCrossfade({
  INCOMING_STALL_MS,
  activeDeckRef,
  activeRecoveryRef,
  activeTrackStartedRef,
  apiReady,
  applyPlaybackVolume,
  clearPreloadTimers,
  crossfadeArrivalRef,
  crossfadeInProgressRef,
  crossfadeTimerRef,
  dataSaver,
  deckGenerationRef,
  deckPlayerRefs,
  dispatch,
  failSafeRef,
  getActivePlayer,
  handledOccurrenceRef,
  isActivePlaybackHealthy,
  isPlayingRef,
  isPreloadedFor,
  isVerifiedIncoming,
  markPreloaded,
  mediaLoadOptions,
  mountDeck,
  noteIncomingProgress,
  otherDeck,
  pendingNextRef,
  playerVideoId,
  preloadPollTimerRef,
  preloadRetryAtRef,
  preloadedIdRef,
  preloadingRef,
  recordPlayEvent,
  resetActiveRecovery,
  setActiveDeck,
  setFadeProgress,
  status,
  stopFadeTimers,
  store,
  syncPlaybackClock,
  transitionFor,
  videoRef,
  waitForPlayRef,
}) {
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

  // `style` is a resolved transition style ("fade" | "rise" | "blend"); anything else plays as fade.
  const runCrossfadeRamp = (outgoingKey, incomingKey, nextVideo, durationSeconds, style) => {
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
      const gains = transitionGains(style, progress);
      applyPlaybackVolume(outgoingPlayer, gains.outgoing);
      applyPlaybackVolume(incomingPlayer, gains.incoming);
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

  const startCrossfade = (nextVideo, durationSeconds, style) => {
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
      runCrossfadeRamp(outgoingKey, incomingKey, nextVideo, rampSeconds, style);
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
    // No transition for this pair (crossfade off with no per-pair override, or a phone): nothing to preload.
    if (!nextVideo?.id || !apiReady || !(transitionFor(nextVideo).seconds > 0) || dataSaver || getActivePlayer()?.provider === "native") return;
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

  return { completeCrossfade, runCrossfadeRamp, startCrossfade, preloadNext };
}
