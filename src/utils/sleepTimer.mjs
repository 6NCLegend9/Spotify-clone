// Sleep timer shared by every player surface. It lives in memory for this tab
// (like Spotify, it doesn't survive a reload) and is checked against the wall
// clock, so throttled timers in a background tab or Android WebView still stop
// playback as soon as they next run.

export const SLEEP_TIMER_MINUTES = Object.freeze([5, 15, 30, 45, 60, 90]);

let state = Object.freeze({ endsAt: 0, endOfTrack: false });
const listeners = new Set();

function emit(next) {
  state = Object.freeze(next);
  for (const listener of listeners) listener(state);
}

export function sleepTimerState() { return state; }

export function subscribeSleepTimer(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setSleepTimerMinutes(minutes, now = Date.now()) {
  if (!SLEEP_TIMER_MINUTES.includes(minutes)) throw new RangeError("Unsupported sleep timer length");
  emit({ endsAt: now + minutes * 60_000, endOfTrack: false });
}

export function setSleepTimerEndOfTrack() { emit({ endsAt: 0, endOfTrack: true }); }

export function clearSleepTimer() {
  if (state.endsAt || state.endOfTrack) emit({ endsAt: 0, endOfTrack: false });
}

// True once, when a minutes timer has run out; the caller pauses playback.
export function takeExpiredSleepTimer(now = Date.now()) {
  if (!state.endsAt || now < state.endsAt) return false;
  clearSleepTimer();
  return true;
}

// True once, at the real end of a track when "end of this song" was chosen.
export function takeEndOfTrackSleepTimer() {
  if (!state.endOfTrack) return false;
  clearSleepTimer();
  return true;
}

export function sleepTimerLabel(current = state, now = Date.now()) {
  if (current.endOfTrack) return "Sleep timer: stops after this song";
  if (!current.endsAt) return "Sleep timer";
  const minutes = Math.max(1, Math.ceil((current.endsAt - now) / 60_000));
  return `Sleep timer: ${minutes} min left`;
}
