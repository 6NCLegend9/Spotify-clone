// HeyKasa's own song catalog: every read the website makes when CATALOG_SOURCE=database.
import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import CatalogArtist from "@/models/CatalogArtist";
import CatalogList from "@/models/CatalogList";
import { diversifyRadioTracks } from "@/utils/radioSeed.mjs";
import { artistSearchPipeline, catalogTrack, isMbid, songSearchPipeline } from "@/utils/catalogShape.mjs";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const SONG_FIELDS = { title: 1, artists: 1, album: 1, durationSec: 1, genres: 1 };

export const catalogEnabled = () => (process.env.CATALOG_SOURCE || "").trim() === "database";

/** Songs by video ID, in the order asked. An ID that is now an alternate of a song still resolves. */
export async function getSongs(ids) {
  const wanted = [...new Set((ids || []).map(String).filter((id) => VIDEO_ID.test(id)))].slice(0, 200);
  if (!wanted.length) return [];
  await dbConnect();
  const songs = await CatalogSong.find(
    { $or: [{ _id: { $in: wanted } }, { alternates: { $in: wanted } }] },
    { ...SONG_FIELDS, alternates: 1 },
  ).lean();
  const byId = new Map();
  for (const song of songs) {
    byId.set(song._id, song);
    for (const alternate of song.alternates || []) if (!byId.has(alternate)) byId.set(alternate, song);
  }
  return wanted.filter((id) => byId.has(id)).map((id) => catalogTrack(byId.get(id), id));
}

export async function searchCatalog(query, { limit = 20 } = {}) {
  if (String(query || "").trim().length < 1) return { tracks: [], artists: [] };
  await dbConnect();
  const [songs, artists] = await Promise.all([
    CatalogSong.aggregate(songSearchPipeline(query, limit)),
    CatalogArtist.aggregate(artistSearchPipeline(query, 6)),
  ]);
  return {
    tracks: songs.map((song) => catalogTrack(song)),
    artists: artists.map((artist) => ({ id: artist._id, name: artist.name, youtubeChannelId: artist.youtubeChannelId || "" })),
  };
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
  const [songs, similar] = await Promise.all([
    topSongs({ "artists.mbid": artist._id }, limit),
    CatalogArtist.find({ _id: { $in: (artist.similar || []).slice(0, 12) } }, { name: 1 }).lean(),
  ]);
  const tracks = songs.map((song) => catalogTrack(song));
  return {
    artist: { id: artist._id, name: artist.name, genres: artist.genres || [], thumbnail: tracks[0]?.thumbnail || "" },
    tracks,
    similar: similar.map((other) => ({ id: other._id, name: other.name })),
  };
}

/** Radio after a song: same artist, then similar artists, then same genre, most popular first, mixed for variety. */
export async function radio(seedId, { limit = 24, excludeTracks = [] } = {}) {
  if (!VIDEO_ID.test(String(seedId || ""))) return [];
  await dbConnect();
  const seed = await CatalogSong.findOne({ $or: [{ _id: seedId }, { alternates: seedId }] }, SONG_FIELDS).lean();
  if (!seed) return [];
  const artistIds = (seed.artists || []).map((artist) => artist.mbid).filter(Boolean);
  const artists = await CatalogArtist.find({ _id: { $in: artistIds } }, { similar: 1 }).lean();
  const similarIds = [...new Set(artists.flatMap((artist) => artist.similar || []))].slice(0, 20);
  const [own, similar, genre] = await Promise.all([
    artistIds.length ? topSongs({ "artists.mbid": { $in: artistIds } }, 10) : [],
    similarIds.length ? topSongs({ "artists.mbid": { $in: similarIds } }, 80) : [],
    seed.genres?.length ? topSongs({ genres: { $in: seed.genres.slice(0, 3) } }, 40) : [],
  ]);
  const seedTrack = catalogTrack(seed, seedId);
  return diversifyRadioTracks([...own, ...similar, ...genre].map((song) => catalogTrack(song)), {
    seedArtist: seedTrack.channel,
    excludeTracks: [seedTrack, ...excludeTracks],
    limit,
  });
}

/** A nightly list (top, genre, decade, new) with its songs. */
export async function getList(slug) {
  if (!/^[a-z0-9:-]{1,60}$/.test(String(slug || ""))) return null;
  await dbConnect();
  const list = await CatalogList.findById(slug).lean();
  if (!list) return null;
  return { id: list._id, title: list.title, kind: list.kind, tracks: await getSongs(list.songs) };
}
