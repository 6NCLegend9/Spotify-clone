// Keep the IPC payload in whole seconds, within the desktop player's range.
const seconds = (value) => Number.isFinite(value) ? Math.min(86400, Math.max(0, Math.floor(value))) : 0;

export function reportDesktopProgress(api, track, clock) {
  let lastPosition;
  let lastDuration;
  function send() {
    const snapshot = track.hasTrack ? clock.read() : {};
    const position = seconds(snapshot.position);
    const duration = seconds(snapshot.duration);
    if (position === lastPosition && duration === lastDuration) return;
    lastPosition = position;
    lastDuration = duration;
    void api.report({ ...track, position, duration });
  }

  send();
  if (!track.hasTrack) return undefined;
  // A paused clock still changes on seek and when the media duration becomes known.
  if (!track.playing) return clock.subscribe(send);
  const timer = setInterval(send, 1000);
  return () => clearInterval(timer);
}
