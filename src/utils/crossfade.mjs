// YouTube's first iframe media segment is about five seconds, so overlapping
// two decks for longer risks a stall on the incoming song.
export const MAX_CROSSFADE_SECONDS = 6;
export const DEFAULT_CROSSFADE_SECONDS = 4;

export function normalizeCrossfadeSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round(Math.min(seconds, MAX_CROSSFADE_SECONDS) * 2) / 2;
}

// Equal-power curves keep the combined loudness steady through the overlap.
export function crossfadeGains(progress) {
  const p = Math.min(1, Math.max(0, Number(progress) || 0));
  return { outgoing: Math.cos((p * Math.PI) / 2), incoming: Math.sin((p * Math.PI) / 2) };
}

// Two YouTube players can only sound at once where the browser allows
// unmuted background media: desktop browsers and the Windows app. Phones,
// data saver and the native Android engine keep the plain fade.
export function canOverlapPlayback({ coarsePointer = false, finePointer = true, dataSaver = false, nativeProvider = false } = {}) {
  if (dataSaver || nativeProvider) return false;
  return !(coarsePointer && !finePointer);
}

export function effectiveCrossfadeSeconds(setting, environment) {
  return canOverlapPlayback(environment) ? normalizeCrossfadeSeconds(setting) : 0;
}
