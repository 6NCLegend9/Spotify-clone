// Lists, recommendations, Crowd seeds and playlist auto-fill from HeyKasa's own catalog (CATALOG_SOURCE=database).
import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import CatalogArtist from "@/models/CatalogArtist";
import CatalogList from "@/models/CatalogList";
import { diversifyRadioTracks } from "@/utils/radioSeed.mjs";
import { artistSearchPipeline, catalogTrack, videoThumbnail } from "@/utils/catalogShape.mjs";
import { SITE_BRAND } from "@/utils/siteConfig";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^(?:top|new|genre:[a-z0-9-]{1,50}|decade:\d{4}s)$/;
const SONG_FIELDS = { title: 1, artists: 1, album: 1, durationSec: 1, bpm: 1, key: 1, genres: 1, alternates: 1, dead: 1 };

// MusicBrainz genres for each playlist theme: the catalog version of PLAYLIST_SEED_QUERIES.
export const THEME_GENRES = {
  Sports: ["rock", "hard rock", "hip hop", "edm"],
  Workout: ["edm", "hip hop", "trap", "electro house"],
  Chill: ["chillout", "downtempo", "ambient", "lo-fi", "trip hop"],
  Party: ["dance-pop", "house", "edm", "dance"],
  Romance: ["contemporary r&b", "soul", "r&b", "soft rock"],
  Gaming: ["video game music", "synthwave", "drum and bass", "dubstep"],
  "Hip-Hop": ["hip hop", "trap", "pop rap"],
  Pop: ["pop", "dance-pop", "electropop"],
  Rock: ["rock", "alternative rock", "hard rock"],
};

/** The catalog list ID ("top", "genre:rock", "decade:1990s", "new") in a playlist ID, or "" (old YouTube IDs, junk). */
export function catalogListId(value) {
  try {
    // Page links can reach the API encoded one extra time ("genre%3Arock").
    const id = decodeURIComponent(String(value || ""));
    return LIST_ID.test(id) ? id : "";
  } catch {
    return "";
  }
}

// Same rule as listSlug in scripts/catalog/catalogBuild.mjs, which names the genre lists.
const listSlug = (name) =>
  String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);

/** A list in the playlist shape cards and pages already use. */
export const listCard = (id, title, firstSongId) => ({ id, title, channel: SITE_BRAND, thumbnail: videoThumbnail(firstSongId) });

/** getList() result -> the /api/youtube-playlist response. Lists hold at most 200 songs, so it is one page. */
export const playlistResponse = (list) => ({
  tracks: list.tracks,
  playlist: listCard(list.id, list.title, list.tracks[0]?.id),
  nextPageToken: "",
  limit: list.tracks.length,
});

/** Genre lists of these genres are "familiar"; every other list is to explore. */
export function splitLists(cards, genres = []) {
  const mine = new Set(genres.map((genre) => `genre:${listSlug(genre)}`));
  return { familiar: cards.filter((card) => mine.has(card.id)), exploration: cards.filter((card) => !mine.has(card.id)) };
}

/** Saved genre names ("Hip Hop & Rap", "R&B & Soul") -> MusicBrainz genre names ("hip hop", "rap", "r&b", "soul"). */
export function genreNames(values) {
  const names = (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string")
    .flatMap((value) => value.toLowerCase().split(/\s+&\s+|,|\//))
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set(names)].slice(0, 10);
}

/** Seed song IDs: the newest liked songs, then recent listening (left out in a private session). */
export function recommendationSeedIds(profile, recent = [], max = 20) {
  const liked = [...(profile?.favourites || [])].reverse(); // liked songs are appended, newest last
  const history = profile?.settings?.privateSession
    ? []
    : [...recent, ...(profile?.songHistory || []).map((song) => song?.id || song)];
  const ids = [...liked.slice(0, max / 2), ...history, ...liked].map(String).filter((id) => VIDEO_ID.test(id));
  return [...new Set(ids)].slice(0, max);
}

/** The seed songs' most common genres first, then the extra ones. */
export function sharedGenres(songs, extra = [], max = 5) {
  const counts = new Map();
  for (const song of songs) for (const genre of song.genres || []) counts.set(genre, (counts.get(genre) || 0) + 1);
  const common = [...counts].sort((a, b) => b[1] - a[1]).map(([genre]) => genre);
  return [...new Set([...common, ...extra])].slice(0, max);
}

/** Catalog songs as tracks, minus songs with any of their videos in skip. */
export const unowned = (songs, skip) =>
  songs.filter((song) => ![song._id, ...(song.alternates || [])].some((id) => skip.has(id))).map((song) => catalogTrack(song));

const topSongs = (filter, limit) =>
  CatalogSong.find({ ...filter, broken: { $ne: true } }, SONG_FIELDS).sort({ popularity: -1 }).limit(limit).lean();

/**
 * Songs like the seeds, most popular first and mixed for variety.
 * familiar: the seed songs' (and artistIds') artists and their similar artists;
 * explore: shared genres (and genres) by artists in neither group. Seed songs and owned IDs are left out.
 */
export async function songsLike({ songIds = [], artistIds: artistSeeds = [], genres = [], owned = [], limit = 48 } = {}) {
  await dbConnect();
  const ids = songIds.filter((id) => VIDEO_ID.test(id)).slice(0, 50);
  const seeds = ids.length
    ? await CatalogSong.find({ $or: [{ _id: { $in: ids } }, { alternates: { $in: ids } }] }, SONG_FIELDS).lean()
    : [];
  const artistIds = [...new Set([...artistSeeds, ...seeds.flatMap((song) => (song.artists || []).map((artist) => artist.mbid))])]
    .filter(Boolean)
    .slice(0, 20);
  const artists = artistIds.length ? await CatalogArtist.find({ _id: { $in: artistIds } }, { similar: 1 }).lean() : [];
  const similarIds = [...new Set(artists.flatMap((artist) => artist.similar || []))].filter((id) => !artistIds.includes(id)).slice(0, 30);
  const shared = sharedGenres(seeds, genres);
  const [own, similar, genre] = await Promise.all([
    artistIds.length ? topSongs({ "artists.mbid": { $in: artistIds } }, 40) : [],
    similarIds.length ? topSongs({ "artists.mbid": { $in: similarIds } }, 80) : [],
    shared.length ? topSongs({ genres: { $in: shared }, "artists.mbid": { $nin: [...artistIds, ...similarIds] } }, 80) : [],
  ]);
  const skip = new Set([...ids, ...seeds.map((song) => song._id), ...(owned || [])].map(String));
  const excludeTracks = seeds.map((song) => catalogTrack(song));
  const mix = (songs) => diversifyRadioTracks(unowned(songs, skip), { excludeTracks, limit });
  return { familiar: mix([...own, ...similar]), explore: mix(genre), genres: shared };
}

/** Every nightly list as a playlist card. */
export async function listCards() {
  await dbConnect();
  const lists = await CatalogList.find({}, { title: 1, songs: { $slice: 1 } }).lean();
  return lists.map((list) => listCard(list._id, list.title, list.songs?.[0]));
}

/** One Crowd seed ({kind, term}) -> songs: the artist's and similar artists' songs, or the genre's. */
export async function crowdSeedTracks(seed, limit) {
  if (seed.kind === "genre") return (await songsLike({ genres: genreNames([seed.term]), limit })).explore;
  await dbConnect();
  const [artist] = await CatalogArtist.aggregate(artistSearchPipeline(seed.term, 1));
  return artist ? (await songsLike({ artistIds: [artist._id], limit })).familiar : [];
}

/** Popular song IDs of a playlist theme's genres, for auto-fill. */
export async function themeSongIds(category) {
  const { explore } = await songsLike({ genres: THEME_GENRES[category] || THEME_GENRES.Pop, limit: 50 });
  return explore.map((track) => track.id);
}
