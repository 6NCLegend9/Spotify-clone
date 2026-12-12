// Pure helpers for the catalog import (no files, network or database), tested in scripts/check-catalog.mjs.

export const MAX_ALTERNATES = 10;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** MBIDs out of "{a,b}", "a,b" or a single value. */
export const uuidList = (value) => String(value || "").match(UUID) || [];

/** One CSV record as PostgreSQL COPY writes it: commas, "quoted" fields, "" for a quote. */
export function parseCsvRecord(text) {
  if (!text.includes('"')) return text.split(",");
  const fields = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      fields.push(field);
      field = "";
    } else field += char;
  }
  fields.push(field);
  return fields;
}

const oddQuotes = (text) => {
  let count = 0;
  for (let i = text.indexOf('"'); i !== -1; i = text.indexOf('"', i + 1)) count += 1;
  return count % 2 === 1;
};

/** Feed CSV lines one by one; returns an object keyed by the header row once a record is complete, else null. Without a fallback header the first row is always the header. */
export function csvReader(fallbackHeader) {
  let header = null;
  let pending = "";
  return (line) => {
    pending = pending ? `${pending}\n${line}` : line;
    if (oddQuotes(pending)) return null; // a quoted field runs on to the next line
    const record = pending ? parseCsvRecord(pending) : null;
    pending = "";
    if (!record) return null;
    if (!header) {
      // A header row names columns; a data row starts with an ID or MBID.
      const named = !fallbackHeader || record.every((name) => /^[a-z_]+$/.test(name));
      header = named ? record : fallbackHeader;
      if (named) return null;
    }
    return Object.fromEntries(header.map((name, index) => [name, record[index] ?? ""]));
  };
}

/** CSV records from lines (sync or async iterable), as objects keyed by the header row. */
export async function* csvObjects(lines, fallbackHeader) {
  const read = csvReader(fallbackHeader);
  for await (const line of lines) {
    const row = read(line);
    if (row) yield row;
  }
}

/** Lower is better: free streaming before paid-only, links tagged "video" first. */
export const videoRank = ({ free, video }) => (free ? 0 : 2) + (video ? 0 : 1);

/**
 * Gives every song its own videos: the most popular song keeps a contested video.
 * groups: [{ popularity, listens, videos: Map(videoId -> rank) }]
 * Returns the groups that still have a video, most popular first, with id and alternates.
 */
export function assignVideos(groups) {
  const taken = new Set();
  const result = [];
  const ordered = [...groups].sort((a, b) => b.popularity - a.popularity || b.listens - a.listens);
  for (const group of ordered) {
    const videos = [...group.videos]
      .filter(([id]) => !taken.has(id))
      .sort((a, b) => a[1] - b[1])
      .slice(0, 1 + MAX_ALTERNATES)
      .map(([id]) => id);
    if (!videos.length) continue;
    for (const id of videos) taken.add(id);
    result.push({ ...group, id: videos[0], alternates: videos.slice(1) });
  }
  return result;
}

export function listSlug(name) {
  return String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
}

// Up to size songs (already most popular first), at most perArtist by the same lead artist.
function pick(songs, keep, size, perArtist = 3) {
  const counts = new Map();
  const ids = [];
  for (const song of songs) {
    if (ids.length >= size) break;
    if (!keep(song)) continue;
    const artist = song.artists?.[0]?.mbid || song.artists?.[0]?.name || "";
    if ((counts.get(artist) || 0) >= perArtist) continue;
    counts.set(artist, (counts.get(artist) || 0) + 1);
    ids.push(song._id);
  }
  return ids;
}

// The genres the search page's Browse tiles open (src/components/Search/BrowseAll.jsx), as MusicBrainz names them.
export const BROWSE_GENRES = ["hip hop", "r&b", "pop", "electronic", "rock", "jazz", "country", "latin", "k-pop", "afrobeats", "amapiano", "chillout", "dance", "ambient"];

/** The nightly lists: top songs, top genres plus the Browse genres, decades and new releases. songs must be most popular first. */
export function buildLists(songs, { year = new Date().getUTCFullYear(), size = 200, genreLists = 30 } = {}) {
  const lists = [{ _id: "top", title: "Top songs", kind: "top", songs: pick(songs, () => true, size) }];

  const genreCounts = new Map();
  for (const song of songs) for (const genre of song.genres || []) genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
  const genres = [...genreCounts].sort((a, b) => b[1] - a[1]).map(([genre]) => genre);
  const usedSlugs = new Set();
  for (const genre of genres) {
    if (usedSlugs.size >= genreLists && !BROWSE_GENRES.includes(genre)) continue;
    const slug = listSlug(genre);
    if (!slug || usedSlugs.has(slug)) continue;
    usedSlugs.add(slug);
    const title = genre.replace(/(^|[\s/&-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase()); // "hip hop" -> "Hip Hop"
    lists.push({ _id: `genre:${slug}`, title, kind: "genre", songs: pick(songs, (song) => song.genres?.includes(genre), size) });
  }

  for (let decade = 1950; decade <= year; decade += 10) {
    lists.push({
      _id: `decade:${decade}s`,
      title: `${decade}s`,
      kind: "decade",
      songs: pick(songs, (song) => song.album?.year >= decade && song.album.year < decade + 10, size),
    });
  }
  lists.push({ _id: "new", title: "New releases", kind: "new", songs: pick(songs, (song) => song.album?.year >= year - 1, size) });
  return lists.filter((list) => list.songs.length);
}

/** Words of a text: lower-case letters and digits, accents removed. */
export const words = (text) => String(text || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** Share (0 to 1) of the query's words that the candidate contains. */
export function wordMatch(query, candidate) {
  const wanted = [...new Set(words(query))];
  if (!wanted.length) return 0;
  const present = new Set(words(candidate));
  return wanted.filter((word) => present.has(word)).length / wanted.length;
}

/** YouTube videos in a MusicBrainz recording lookup (inc=url-rels), best link first, ended links skipped. */
export function recordingVideos(relations, youtubeVideoId) {
  const videos = new Map();
  for (const relation of relations || []) {
    if (relation?.ended || (relation?.type !== "free streaming" && relation?.type !== "streaming")) continue;
    const id = youtubeVideoId(relation.url?.resource);
    if (!id) continue;
    const rank = videoRank({ free: relation.type === "free streaming", video: (relation.attributes || []).includes("video") });
    videos.set(id, Math.min(rank, videos.get(id) ?? rank));
  }
  return [...videos].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/** Songs that came from the YouTube API and must be refreshed or removed (YouTube policy III.E.4: 30 days). */
export const refreshBefore = (now = Date.now()) => new Date(now - 25 * 86_400_000);

/** Seconds of an ISO 8601 duration as YouTube gives it ("PT1H2M3S"), 0 when unknown. */
export function isoSeconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value || ""));
  if (!match) return 0;
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] = match.map((part) => Number(part) || 0);
  return days * 86_400 + hours * 3600 + minutes * 60 + seconds;
}

const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Camelot codes by pitch class, [minor, major]: each step of a fifth is one hour; C major 8B, A minor 8A.
const CAMELOT = Array.from({ length: 12 }, (_, pitch) => [`${((7 * pitch + 4) % 12) + 1}A`, `${((7 * pitch + 7) % 12) + 1}B`]);

/** AcousticBrainz key ("F#", "Db", "a") and scale ("minor", "major") -> Camelot code ("11A", "3B"), "" when unknown. */
export function camelotKey(key, scale) {
  const match = /^([A-Ga-g])([#♯b♭]?)$/.exec(String(key || "").trim());
  const mode = ["minor", "major"].indexOf(String(scale || "").trim().toLowerCase());
  if (!match || mode === -1) return "";
  const pitch = PITCH[match[1].toUpperCase()] + (match[2] === "#" || match[2] === "♯" ? 1 : match[2] ? -1 : 0);
  return CAMELOT[(pitch + 12) % 12][mode];
}

/** Median of a recording's AcousticBrainz BPMs to one decimal, values outside 40–250 left out; undefined when none is left. */
export function medianBpm(values) {
  const sorted = values.filter((bpm) => bpm >= 40 && bpm <= 250).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const middle = sorted.length >> 1;
  return Math.round((sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2) * 10) / 10;
}

/** The most common value, ties going to the first seen; undefined for none. */
export function mostCommon(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  let best;
  for (const [value, count] of counts) if (best === undefined || count > counts.get(best)) best = value;
  return best;
}
