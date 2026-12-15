// HeyKasa's own song catalog: every read the website makes when CATALOG_SOURCE=database.
import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import CatalogArtist from "@/models/CatalogArtist";
import CatalogList from "@/models/CatalogList";
import { diversifyRadioTracks } from "@/utils/radioSeed.mjs";
import { mixFriendlyOrder } from "@/utils/transitions.mjs";
import { cleanTitle } from "@/utils/text";
import {
  artistSearchPipeline, catalogTrack, escapeRegex, isMbid, mapLimited, songSearchPipeline, videoThumbnail,
} from "@/utils/catalogShape.mjs";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SONG_FIELDS = { title: 1, artists: 1, album: 1, durationSec: 1, bpm: 1, key: 1, genres: 1, alternates: 1, dead: 1 };

export const catalogEnabled = () => (process.env.CATALOG_SOURCE || "").trim() === "database";

/** Video ID -> its catalog song, for IDs that are a song's main video or one of its alternates. */
async function songsByVideoId(ids, filter = {}) {
  const songs = await CatalogSong.find(
    { $or: [{ _id: { $in: ids } }, { alternates: { $in: ids } }], ...filter },
    SONG_FIELDS,
  ).lean();
  const byId = new Map();
  for (const song of songs) {
    byId.set(song._id, song);
    for (const alternate of song.alternates || []) if (!byId.has(alternate)) byId.set(alternate, song);
  }
  return byId;
}

/** Songs by video ID, in the order asked. An ID that is now an alternate of a song still resolves. */
export async function getSongs(ids) {
  const wanted = [...new Set((ids || []).map(String).filter((id) => VIDEO_ID.test(id)))].slice(0, 200);
  if (!wanted.length) return [];
  await dbConnect();
  const byId = await songsByVideoId(wanted);
  return wanted.filter((id) => byId.has(id)).map((id) => catalogTrack(byId.get(id), id));
}

/** Songs for search; duration ("short", "medium", "long") and order ("date") are the search page's filters. */
export async function searchCatalog(query, { limit = 20, duration, order } = {}) {
  if (String(query || "").trim().length < 1) return { tracks: [] };
  await dbConnect();
  const songs = await CatalogSong.aggregate(songSearchPipeline(query, limit, { duration, order }));
  return { tracks: songs.map((song) => catalogTrack(song)) };
}

/** Artists for search, each pictured by its most popular playable song. */
export async function searchArtists(query) {
  if (!String(query || "").trim()) return [];
  await dbConnect();
  const artists = await CatalogArtist.aggregate([
    ...artistSearchPipeline(query, 12),
    // Equality on artists.mbid then popularity order: one index read per artist.
    { $lookup: {
      from: "catalogSongs", localField: "_id", foreignField: "artists.mbid", as: "top",
      pipeline: [{ $match: { broken: { $ne: true } } }, { $sort: { popularity: -1 } }, { $limit: 1 }, { $project: { _id: 1 } }],
    } },
  ]);
  return artists.map((artist) => ({ id: artist._id, name: artist.name, thumbnail: videoThumbnail(artist.top?.[0]?._id) }));
}

/** Nightly lists whose title contains the query, pictured by their first song. */
export async function searchLists(query) {
  const text = String(query || "").trim();
  if (!text) return [];
  await dbConnect();
  const lists = await CatalogList.find({ title: { $regex: escapeRegex(text), $options: "i" } }, { title: 1, songs: { $slice: 1 } })
    .limit(60)
    .lean();
  // "rock" must find the Rock list before Indie Rock: exact titles, then titles starting with the query.
  const wanted = text.toLowerCase();
  const rank = (title) => (title.toLowerCase() === wanted ? 0 : title.toLowerCase().startsWith(wanted) ? 1 : 2);
  return lists.sort((a, b) => rank(a.title) - rank(b.title)).slice(0, 12)
    .map((list) => ({ id: list._id, title: list.title, thumbnail: videoThumbnail(list.songs?.[0]) }));
}

// shortcut: oEmbed titles for library songs not imported yet, remove when the import covers them
/** Title and uploader from YouTube oEmbed, read at display time and never stored. Unavailable videos are left out. */
export async function oembedTracks(ids) {
  // At most 6 lookups at a time: a 50-song library must not open 50 connections at once.
  const tracks = await mapLimited((ids || []).filter((id) => VIDEO_ID.test(id)), 6, async (id) => {
    try {
      const watchUrl = `https://www.youtube.com/watch?v=${id}`;
      const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, {
        next: { revalidate: 86400 },
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return null;
      const data = await response.json();
      const title = cleanTitle(data?.title);
      return title ? {
        id, title, channel: cleanTitle(data?.author_name), channelId: "", description: "", publishedAt: "",
        thumbnail: videoThumbnail(id), duration: 0,
      } : null;
    } catch {
      return null;
    }
  });
  return tracks.filter(Boolean);
}

const topSongs = (filter, limit) =>
  CatalogSong.find({ ...filter, broken: { $ne: true } }, SONG_FIELDS).sort({ popularity: -1 }).limit(limit).lean();

/** Artist page by MusicBrainz ID, or by the old YouTube channel ID that links and follows still use. */
export async function artistPage(id, { limit = 20 } = {}) {
  const key = String(id || "").trim();
  if (!isMbid(key) && !/^UC[A-Za-z0-9_-]{22}$/.test(key)) return null;
  await dbConnect();
  const artist = await CatalogArtist.findOne(isMbid(key) ? { _id: key } : { youtubeChannelId: key }).lean();
  if (!artist) return null;
  const similarIds = (artist.similar || []).slice(0, 12);
  const [songs, similar] = await Promise.all([
    topSongs({ "artists.mbid": artist._id }, limit),
    CatalogArtist.find({ _id: { $in: similarIds } }, { name: 1 }).lean(),
  ]);
  const tracks = songs.map((song) => catalogTrack(song));
  return {
    artist: { id: artist._id, name: artist.name, genres: artist.genres || [], thumbnail: tracks[0]?.thumbnail || "" },
    tracks,
    // $in returns _id order; keep the artist's own most-similar-first order.
    similar: similar.sort((a, b) => similarIds.indexOf(a._id) - similarIds.indexOf(b._id)).map((other) => ({ id: other._id, name: other.name })),
  };
}

/** Radio after a song: same artist, then similar artists (most similar first), then same genre, mixed for variety. */
export async function radio(seedId, { limit = 24, excludeTracks = [] } = {}) {
  if (!VIDEO_ID.test(String(seedId || ""))) return [];
  await dbConnect();
  const seed = await CatalogSong.findOne({ $or: [{ _id: seedId }, { alternates: seedId }] }, SONG_FIELDS).lean();
  if (!seed) return [];
  const artistIds = (seed.artists || []).map((artist) => artist.mbid).filter(Boolean);
  const artists = await CatalogArtist.find({ _id: { $in: artistIds } }, { similar: 1 }).lean();
  const similarIds = [...new Set(artists.flatMap((artist) => artist.similar || []))].slice(0, 12);
  // The seed artist plays once, so a few of its songs are enough; similar artists get a few each,
  // so one popular similar artist can't fill the pool.
  const [own, similar, genre] = await Promise.all([
    artistIds.length ? topSongs({ "artists.mbid": { $in: artistIds } }, 3) : [],
    Promise.all(similarIds.map((artistId) => topSongs({ "artists.mbid": artistId }, 3))),
    seed.genres?.length ? topSongs({ genres: { $in: seed.genres.slice(0, 3) } }, 40) : [],
  ]);
  const seedTrack = catalogTrack(seed, seedId);
  const varied = diversifyRadioTracks([...own, ...similar.flat(), ...genre].map((song) => catalogTrack(song)), {
    // The first credited artist, not "A, B": a duet seed still caps its main artist at one song.
    seedArtist: seed.artists?.[0]?.name || "",
    excludeTracks: [seedTrack, ...excludeTracks],
    limit,
  });
  // Songs whose key and tempo suit the one before play first (Auto transitions then blend them).
  return mixFriendlyOrder(varied, seedTrack);
}

/** A nightly list (top, genre, decade, new) with its songs, each once, by the video that plays now. */
export async function getList(slug) {
  if (!/^[a-z0-9:-]{1,60}$/.test(String(slug || ""))) return null;
  await dbConnect();
  const list = await CatalogList.findById(slug).lean();
  if (!list) return null;
  const ids = list.songs || [];
  // Songs broken since the nightly rebuild are left out; an ID that became an alternate still finds its song.
  const byId = ids.length ? await songsByVideoId(ids, { broken: { $ne: true } }) : new Map();
  const songs = new Map(ids.filter((id) => byId.has(id)).map((id) => [byId.get(id)._id, byId.get(id)]));
  return { id: list._id, title: list.title, kind: list.kind, tracks: [...songs.values()].map((song) => catalogTrack(song)) };
}
