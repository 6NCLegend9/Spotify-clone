// Pure helpers for HeyKasa's own song catalog (no database access, unit-tested).

export const SONG_SEARCH_INDEX = "catalog_songs";
export const ARTIST_SEARCH_INDEX = "catalog_artists";

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isMbid = (value) => MBID.test(String(value || ""));

export const videoThumbnail = (id) => (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : "");

// The suffixes the player's queue radio adds to its searches (buildRadioDiscoveryQueries).
export const RADIO_QUERY_SUFFIX = /\b(?:similar songs|radio mix|similar music|similar artists(?: songs)?)\s*$/i;

export const stripRadioSuffix = (query) => String(query || "").replace(RADIO_QUERY_SUFFIX, "").trim();

export const escapeRegex = (text) => String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Catalog songs, artists ({id, name, thumbnail}) or lists ({id, title, thumbnail}) -> /api/youtube-search results. */
export function catalogSearchResults(items, type, query) {
  return (items || []).map((item) => ({
    ...(type === "channel"
      ? { id: item.id, title: item.name, channel: item.name, channelId: item.id, description: "", publishedAt: "", thumbnail: item.thumbnail }
      : type === "playlist"
        ? { id: item.id, title: item.title, channel: "", channelId: "", description: "", publishedAt: "", thumbnail: item.thumbnail }
        : item),
    type,
    seedQuery: query,
    genre: query,
  }));
}

/** The song's first video YouTube has not confirmed unplayable. */
export function playableId(song) {
  const dead = song?.dead || [];
  return [song?._id, ...(song?.alternates || [])].find((id) => id && !dead.includes(id)) || song?._id;
}

/** Catalog song -> the track shape the pages already use (same as /api/youtube-videos). */
export function catalogTrack(song, id = playableId(song)) {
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
    thumbnail: videoThumbnail(id),
    duration: Number(song?.durationSec) || 0,
    ...(song?.bpm ? { bpm: song.bpm } : {}),
    ...(song?.key ? { key: song.key } : {}),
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
// The search page's length filter for songs: under 4 minutes, or 4 minutes and longer.
const DURATION_RANGES = { short: { lt: 240 }, medium: { gte: 240 } };

/** Atlas Search pipeline for songs (title or artist), typo-tolerant, playable songs only. order "date": newest of the best 200 matches. */
export function songSearchPipeline(query, limit = 20, { duration = "any", order = "relevance" } = {}) {
  const text = String(query || "").trim().slice(0, 100);
  const size = Math.max(1, Math.min(50, limit));
  const range = DURATION_RANGES[duration];
  // A new song has no listener history. Reward complete matches across artist and
  // title so popular partial matches don't crowd it out. Bound the extra clauses.
  const terms = [...new Set(text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)))];
  const completeMatch = terms.length >= 2 && terms.length <= 10 ? [{
    compound: {
      must: terms.map((query) => ({ text: { query, path: ["title", "artists.name"], matchCriteria: "all" } })),
      score: { constant: { value: 450 } },
    },
  }] : [];
  return [
    {
      $search: {
        index: SONG_SEARCH_INDEX,
        compound: {
          should: [
            { text: { query: text, path: ["title", "artists.name"], fuzzy: { maxEdits: 1, prefixLength: 1 } } },
            { autocomplete: { query: text, path: "title", score: { boost: { value: 2 } } } },
            { autocomplete: { query: text, path: "artists.name" } },
            ...completeMatch,
          ],
          minimumShouldMatch: 1,
          ...(range ? { filter: [{ range: { path: "durationSec", ...range } }] } : {}),
          mustNot: [{ equals: { path: "broken", value: true } }],
          score: popularityScore, // Atlas takes score on the operator, not on the stage
        },
      },
    },
    ...(order === "date" ? [{ $limit: 200 }, { $sort: { "album.year": -1 } }] : []),
    { $limit: size },
    { $project: { title: 1, artists: 1, album: 1, durationSec: 1, bpm: 1, key: 1, alternates: 1, dead: 1 } },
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
          score: popularityScore,
        },
      },
    },
    { $limit: Math.max(1, Math.min(20, limit)) },
    { $project: { name: 1, youtubeChannelId: 1 } },
  ];
}

/** fn over items with at most `limit` calls running at once; results in the order of items. */
export async function mapLimited(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
