import { queueEntryIdentity } from "./playerQueue.mjs";

export const MAX_SAME_ID_RETRIES = 2;
export const MAX_ALTERNATE_ATTEMPTS = 3;

/**
 * @typedef {"retrySame" | "tryAlternate" | "fatalUI"} PlaybackFailureAction
 */

export function youtubeRecoveryScope(track) {
  const videoId = typeof track?.id === "string" ? track.id.trim() : "";
  const identity = queueEntryIdentity(track);
  return {
    identity: identity ? String(identity) : null,
    videoId: videoId || null,
  };
}

export function youtubeRecoveryScopeMatches(scope, track) {
  const next = youtubeRecoveryScope(track);
  return Boolean(
    scope?.identity
    && scope?.videoId
    && scope.identity === next.identity
    && scope.videoId === next.videoId
  );
}

export function sourceAudioFallbackMessage(reason) {
  switch (reason) {
    case "authentication_required":
      return "Source audio requires a signed-in account when available. YouTube playback has its own restrictions.";
    case "service_disabled":
      return "Source audio is currently disabled, so this track depends on YouTube playback.";
    case "source_network_restricted":
      return "The music source could not be reached. Try again later.";
    case "source_access_restricted":
    case "source_http_forbidden":
      return "The audio provider blocked this request. Open the track on YouTube. Signing in to HeyKasa does not remove the provider's restriction.";
    default:
      return "Source audio is currently unavailable, so this track depends on YouTube playback.";
  }
}

/**
 * Map a YouTube IFrame error code (or synthetic stall token) to user copy and
 * whether a same-id manual retry is useful. youtubeLinkLabel names the player's
 * YouTube link ("" hides it; absent means "Open YouTube").
 */
export function youtubePlaybackError(value) {
  const code = Number(value);
  if (code === 101 || code === 150) {
    return {
      code,
      canRetry: false,
      message: "This video can't play inside HeyKasa.",
      detail: "Its owner only allows it on YouTube. Play it there, or skip to the next song.",
      youtubeLinkLabel: "Play on YouTube",
    };
  }
  if (code === 100) {
    // Removed or private: YouTube has nothing to show either, so no link.
    return { code, canRetry: false, message: "This video was removed or made private.", detail: "Skip to the next song, or search for another version.", youtubeLinkLabel: "" };
  }
  if (code === 153) {
    return { code, canRetry: true, message: "YouTube could not verify this player.", detail: "Try opening HeyKasa in your browser, or open the video on YouTube." };
  }
  return {
    code,
    canRetry: true,
    message: code === 2 ? "YouTube could not load this video."
      : code === 5 ? "This video could not play in your browser." : "YouTube playback failed.",
    detail: "If YouTube asks you to sign in or confirm you are not a bot, open the video on YouTube. Signing in to HeyKasa does not sign you in to YouTube.",
  };
}

/**
 * Decide the next automatic recovery step for a playback failure.
 * Caps same-id retries and alternate uploads, then pauses the selected queue
 * occurrence. A failure must never restart its budget by advancing the queue.
 *
 * @param {{
 *   code?: number | string | null,
 *   kind?: string | null,
 *   sameIdAttempts?: number,
 *   alternateAttempts?: number,
 * }} input
 */
export function youtubePlaybackFailurePolicy(input = {}) {
  const kind = input.kind || "playback";
  if (kind === "autoplay") {
    return {
      action: /** @type {PlaybackFailureAction} */ ("fatalUI"),
      error: {
        kind: "autoplay",
        canRetry: true,
        message: "Your browser blocked autoplay. Select Retry to start playback.",
        detail: "",
      },
    };
  }

  const sameIdAttempts = Math.max(0, Number(input.sameIdAttempts) || 0);
  const alternateAttempts = Math.max(0, Number(input.alternateAttempts) || 0);
  const raw = input.code;
  const isStall = raw === "stall";
  const isStartupTimeout = raw === "startup_timeout";
  const base = isStall || isStartupTimeout
    ? {
        code: raw,
        canRetry: true,
        message: isStartupTimeout ? "This track did not start playing." : "This video stopped buffering.",
        detail: "Retry playback, or search for another version of this song.",
      }
    : youtubePlaybackError(raw);
  const error = { kind: "playback", ...base };

  // Unavailable/private videos, owner embed blocks and missing player
  // verification need a user choice. Automatically replacing uploads or
  // advancing a radio queue can hide the restriction and consume the queue.
  if (isStartupTimeout || [100, 101, 150, 153].includes(Number(raw))) {
    return { action: /** @type {PlaybackFailureAction} */ ("fatalUI"), error };
  }

  // Stalls were already reloaded twice by buffer recovery before reaching
  // this policy. Other transient failures retain bounded upload recovery.
  const retryable = !isStall && base.canRetry !== false;
  if (retryable && sameIdAttempts < MAX_SAME_ID_RETRIES) {
    return { action: /** @type {PlaybackFailureAction} */ ("retrySame"), error };
  }
  if (alternateAttempts < MAX_ALTERNATE_ATTEMPTS) {
    return { action: /** @type {PlaybackFailureAction} */ ("tryAlternate"), error };
  }
  return { action: /** @type {PlaybackFailureAction} */ ("fatalUI"), error };
}

export function alternateSearchQuery(track) {
  const title = String(track?.title || "").trim();
  const channel = String(track?.channel || track?.author || "").trim();
  return [title, channel].filter(Boolean).join(" ").slice(0, 100) || "music";
}
