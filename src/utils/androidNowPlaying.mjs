// When the Android media card needs a new report from the page.
// The player saves its position only when it has moved 5 s, so a quiet spell
// shorter than that is normal playback, and a position between saves is stale.
export const STALL_MS = 8000;
export const DRIFT_MS = 2500;

/**
 * sent: the last report ({ positionMs, playing, buffering, at }).
 * moved: the saved position just changed to positionMs; otherwise this is a timer tick.
 * Returns "ready", "buffering" or null (nothing to send).
 */
export function nowPlayingUpdate({ sent, positionMs, moved, sinceMoveMs, now }) {
  if (moved) {
    if (sent.buffering) return "ready";
    const expected = sent.positionMs + (sent.playing ? now - sent.at : 0);
    return Math.abs(positionMs - expected) > DRIFT_MS ? "ready" : null; // a seek
  }
  return sent.playing && !sent.buffering && sinceMoveMs > STALL_MS ? "buffering" : null;
}
