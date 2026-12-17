// Keep the IPC payload in whole seconds, within the desktop player's range.
const seconds = (value) => Number.isFinite(value) ? Math.min(86400, Math.max(0, Math.floor(value))) : 0;

// The cover (a local one is a data: image of about 10 KB) goes only in the first report after the
// track or its cover changes; the desktop keeps the last cover when a report leaves it out.
// `memory` must outlive one call (a ref in the caller), because every pause or skip starts a new one.
// A new track always sends its cover, "" included, so the old cover cannot stay on the next song.
export function reportDesktopProgress(api, track, clock, memory = {}) {
  const { artwork = "", ...rest } = track;
  const key = JSON.stringify([track.hasTrack === true, track.title || "", track.artist || ""]);
  let sendArtwork = memory.key !== key || memory.artwork !== artwork;
  memory.key = key;
  memory.artwork = artwork;
  let lastPosition;
  let lastDuration;
  function send() {
    const snapshot = track.hasTrack ? clock.read() : {};
    const position = seconds(snapshot.position);
    const duration = seconds(snapshot.duration);
    if (position === lastPosition && duration === lastDuration) return;
    lastPosition = position;
    lastDuration = duration;
    const report = { ...rest, position, duration };
    if (sendArtwork) report.artwork = artwork;
    sendArtwork = false;
    void api.report(report);
  }

  send();
  if (!track.hasTrack) return undefined;
  // A paused clock still changes on seek and when the media duration becomes known.
  if (!track.playing) return clock.subscribe(send);
  const timer = setInterval(send, 1000);
  return () => clearInterval(timer);
}
