// Pure helpers for HeyKasa's own song catalog (no database access, unit-tested).

export const SONG_SEARCH_INDEX = "catalog_songs";
export const ARTIST_SEARCH_INDEX = "catalog_artists";

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isMbid = (value) => MBID.test(String(value || ""));

/** Catalog song -> the track shape the pages already use (same as /api/youtube-videos). */
export function catalogTrack(song, id = song?._id) {
  const artists = (song?.artists || []).map((artist) => ({ name: artist.name, channelId: artist.mbid || "" }));
  return {
    id,
    title: song?.title || "",
    channel: artists.map((artist) => artist.name).join(", "),
    channelId: artists[0]?.channelId || "",
    artists,
    description: song?.album?.title || "",
    publishedAt: song?.album?.year ? String(song.album.year) : "",
    // Built from the ID when shown; nothing from YouTube is stored.
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    duration: Number(song?.durationSec) || 0,
  };
}

/** Lower-cased, trimmed, single-spaced: one request per user and song text. */
export function requestQueryKey(query) {
  return String(query || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

// Popular songs rank higher among equally good matches: relevance x (1 + ln(1 + popularity)).
const popularityScore = {
  function: {
    multiply: [
      { score: "relevance" },
      { add: [{ constant: 1 }, { log1p: { path: { value: "popularity", undefined: 0 } } }] },
    ],
  },
};

/** Atlas Search pipeline for songs (title or artist), typo-tolerant, playable songs only. */
export function songSearchPipeline(query, limit = 20) {
  const text = String(query || "").trim().slice(0, 100);
  return [
    {
      $search: {
        index: SONG_SEARCH_INDEX,
        compound: {
          should: [
            { text: { query: text, path: ["title", "artists.name"], fuzzy: { maxEdits: 1, prefixLength: 1 } } },
            { autocomplete: { query: text, path: "title", score: { boost: { value: 2 } } } },
            { autocomplete: { query: text, path: "artists.name" } },
          ],
          minimumShouldMatch: 1,
          mustNot: [{ equals: { path: "broken", value: true } }],
        },
        score: popularityScore,
      },
    },
    { $limit: Math.max(1, Math.min(50, limit)) },
    { $project: { title: 1, artists: 1, album: 1, durationSec: 1 } },
  ];
}

/** Atlas Search pipeline for artists (name or alias). */
export function artistSearchPipeline(query, limit = 8) {
  const text = String(query || "").trim().slice(0, 100);
  return [
    {
      $search: {
        index: ARTIST_SEARCH_INDEX,
        compound: {
          should: [
            { text: { query: text, path: ["name", "aliases"], fuzzy: { maxEdits: 1, prefixLength: 1 } } },
            { autocomplete: { query: text, path: "name", score: { boost: { value: 2 } } } },
          ],
          minimumShouldMatch: 1,
        },
        score: popularityScore,
      },
    },
    { $limit: Math.max(1, Math.min(20, limit)) },
    { $project: { name: 1, youtubeChannelId: 1 } },
  ];
}
