// Yearly listening totals for "Your Year". Built only from opt-in listening
// insights, so it shares their on/off switch and is cleared with them.
export const MAX_YEAR_TRACKS = 200;
const KEEP_YEARS = 2;

const year = (time) => new Date(time).getUTCFullYear();

// Adds one listening observation to the saved yearly totals and returns the new totals.
export function addToYearStats(stats, observation) {
  const seconds = Math.max(0, Math.floor(Number(observation?.listenedSeconds) || 0));
  if (!observation?.id || !Number.isFinite(observation.endedAt)) return Array.isArray(stats) ? stats : [];
  const key = year(observation.endedAt);
  const years = (Array.isArray(stats) ? stats : []).filter((entry) => Number.isInteger(entry?.year));
  const current = years.find((entry) => entry.year === key)
    || { year: key, seconds: 0, plays: 0, months: Array(12).fill(0), tracks: [] };
  const tracks = (current.tracks || []).map((track) => ({ ...track }));
  const track = tracks.find((entry) => entry.id === observation.id);
  if (track) { track.plays += 1; track.seconds += seconds; } else tracks.push({ id: observation.id, plays: 1, seconds });
  const months = Array.from({ length: 12 }, (_, index) => Number(current.months?.[index]) || 0);
  months[new Date(observation.endedAt).getUTCMonth()] += seconds;
  const updated = {
    year: key,
    seconds: (Number(current.seconds) || 0) + seconds,
    plays: (Number(current.plays) || 0) + 1,
    months,
    // shortcut: keeps the 200 most-listened songs, so a song first played late in a busy year can drop off; raise MAX_YEAR_TRACKS if that matters.
    tracks: tracks.sort((first, second) => second.seconds - first.seconds || second.plays - first.plays).slice(0, MAX_YEAR_TRACKS),
  };
  return [updated, ...years.filter((entry) => entry.year !== key)]
    .sort((first, second) => second.year - first.year).slice(0, KEEP_YEARS);
}

export function yearSummary(stats, wanted) {
  const entry = (Array.isArray(stats) ? stats : []).find((item) => item?.year === wanted);
  const months = Array.from({ length: 12 }, (_, index) => Number(entry?.months?.[index]) || 0);
  const busiest = months.some(Boolean) ? months.indexOf(Math.max(...months)) : null;
  return {
    year: wanted,
    minutes: Math.floor((Number(entry?.seconds) || 0) / 60),
    plays: Number(entry?.plays) || 0,
    songs: entry?.tracks?.length || 0,
    busiestMonth: busiest,
    months: months.map((seconds) => Math.floor(seconds / 60)),
    topTracks: (entry?.tracks || []).slice(0, 50).map(({ id, plays, seconds }) => ({ id, plays, minutes: Math.floor(seconds / 60) })),
  };
}

// Top artists from hydrated top tracks, weighted by minutes listened.
export function topArtists(topTracks, metadata, limit = 5) {
  const byId = new Map((metadata || []).map((track) => [track.id, track]));
  const artists = new Map();
  for (const entry of topTracks || []) {
    // Catalog tracks join every credit in channel ("Rihanna, Drake"); minutes go to the first credited artist.
    const track = byId.get(entry.id);
    const name = String(track?.artists?.[0]?.name || track?.channel || "").trim();
    if (!name) continue;
    const artist = artists.get(name) || { name, minutes: 0, plays: 0 };
    artist.minutes += entry.minutes; artist.plays += entry.plays;
    artists.set(name, artist);
  }
  return [...artists.values()].sort((first, second) => second.minutes - first.minutes || second.plays - first.plays).slice(0, limit);
}
