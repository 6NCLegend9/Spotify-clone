// Artist pages, releases and followed artists from HeyKasa's own catalog (CATALOG_SOURCE=database).
import dbConnect from "@/utils/dbconnect";
import CatalogSong from "@/models/CatalogSong";
import CatalogArtist from "@/models/CatalogArtist";
import { artistPage } from "@/utils/catalog.mjs";
import { catalogTrack, isMbid, videoThumbnail } from "@/utils/catalogShape.mjs";

const SONG_FIELDS = { title: 1, artists: 1, album: 1, durationSec: 1, bpm: 1, key: 1 };

/** Songs (most popular first) -> one release per album MBID, in the order of each album's most popular song. */
export function groupAlbums(songs) {
  const albums = new Map();
  const seen = new Set(); // reissues share a title and year: only the first (most popular) release is listed
  for (const song of songs || []) {
    const { mbid, title, year } = song?.album || {};
    if (!isMbid(mbid) || !title || albums.has(mbid)) continue;
    const name = `${title.trim().toLowerCase()}|${year || ""}`;
    if (seen.has(name)) continue;
    seen.add(name);
    // The catalog has no release type (album, single or EP): an empty type shows no label.
    albums.set(mbid, { id: mbid, title, type: "", year: year ? String(year) : "", thumbnail: videoThumbnail(song._id) });
  }
  return [...albums.values()];
}

/** A release's songs -> the /api/youtube-album response; album artists are those on every song (none for compilations). */
export function albumFromSongs(id, songs) {
  if (!songs?.length) return null;
  const tracks = songs.map((song) => catalogTrack(song));
  const artists = tracks[0].artists.filter((artist) => tracks.every((track) => track.artists.some((other) => other.channelId === artist.channelId)));
  const { title, year } = songs[0].album;
  return {
    album: { id, title, description: "", artists, thumbnail: tracks[0].thumbnail, year: year ? String(year) : "", type: "" },
    tracks,
  };
}

/** Followed artists as catalog mode stores them: artist ID (old UC ids mapped to MBIDs) and name, no picture. */
export function catalogFollows(meta, mbidOf) {
  return (Array.isArray(meta) ? meta : []).map((item) => ({
    name: item?.name || "",
    channelId: mbidOf.get(item?.channelId) || item?.channelId || "",
    thumbnail: "",
    followedAt: item?.followedAt || null,
  }));
}

/** Songs -> /api/followedArtists/releases rows: from minYear on, by a followed artist, most popular first. */
export function followedReleaseRows(songs, followIdOf, minYear) {
  const rows = [];
  const seen = new Set();
  for (const song of [...(songs || [])].sort((left, right) => (right.popularity || 0) - (left.popularity || 0))) {
    const credit = (song.artists || []).find((artist) => followIdOf.has(artist.mbid));
    if (!credit || !(Number(song.album?.year) >= minYear) || seen.has(song._id)) continue;
    seen.add(song._id);
    const track = catalogTrack(song);
    rows.push({
      id: track.id,
      title: track.title,
      channel: track.channel,
      // The follow's stored ID, so notification follow times still match it.
      channelId: followIdOf.get(credit.mbid),
      // The day the song entered HeyKasa: the album year alone would date every release 1 January.
      publishedAt: song.createdAt ? new Date(song.createdAt).toISOString() : "",
      thumbnail: track.thumbnail,
      artistThumbnail: "",
      seedQuery: credit.name,
      genre: credit.name,
    });
  }
  return rows;
}

const topSongs = (filter, limit, fields = SONG_FIELDS) =>
  CatalogSong.find({ ...filter, broken: { $ne: true } }, fields).sort({ popularity: -1 }).limit(limit).lean();

// Each artist's most popular playable songs, one index read per artist.
async function topSongsByArtist(mbids, limit, fields, match = {}) {
  if (!mbids.length) return new Map();
  const artists = await CatalogArtist.aggregate([
    { $match: { _id: { $in: mbids } } },
    { $lookup: {
      from: "catalogSongs", localField: "_id", foreignField: "artists.mbid", as: "top",
      pipeline: [{ $match: { ...match, broken: { $ne: true } } }, { $sort: { popularity: -1 } }, { $limit: limit }, { $project: fields }],
    } },
  ]);
  return new Map(artists.map((artist) => [artist._id, artist.top]));
}

// An artist's picture is their most popular song's thumbnail.
async function pictures(mbids) {
  const top = await topSongsByArtist(mbids, 1, { _id: 1 });
  return new Map(mbids.map((mbid) => [mbid, videoThumbnail(top.get(mbid)?.[0]?._id)]));
}

// Similar artists; until catalogArtists.similar is filled, the most popular artists sharing a genre.
async function relatedArtists(page, limit = 12) {
  if (page.similar.length) return page.similar.slice(0, limit);
  if (!page.artist.genres.length) return [];
  const others = await CatalogArtist.find({ _id: { $ne: page.artist.id }, genres: { $in: page.artist.genres } }, { name: 1 })
    .sort({ popularity: -1 }).limit(limit).lean();
  return others.map((other) => ({ id: other._id, name: other.name }));
}

const header = (page) => ({ id: page.artist.id, title: page.artist.name, description: "", thumbnail: page.artist.thumbnail, banner: "", genres: page.artist.genres });

// An old /artist/UC… link gets only the header: the page moves to the MBID page and loads the rest once, there.
async function movedArtist(channelId) {
  await dbConnect();
  const artist = await CatalogArtist.findOne({ youtubeChannelId: channelId }, { name: 1, genres: 1 }).lean();
  if (!artist) return null;
  const thumbnail = (await pictures([artist._id])).get(artist._id);
  return header({ artist: { id: artist._id, name: artist.name, genres: artist.genres || [], thumbnail } });
}

/** Old UC ids (follows, links) map to MBIDs through catalogArtists.youtubeChannelId; MBIDs map to themselves. */
export async function catalogArtistIds(ids) {
  const wanted = [...new Set((ids || []).filter((id) => typeof id === "string" && id))];
  const channels = wanted.filter((id) => id.startsWith("UC"));
  await dbConnect();
  const found = channels.length ? await CatalogArtist.find({ youtubeChannelId: { $in: channels } }, { youtubeChannelId: 1 }).lean() : [];
  return new Map([...wanted.filter(isMbid).map((id) => [id, id]), ...found.map((artist) => [artist.youtubeChannelId, artist._id])]);
}

/** /api/youtube-channel for an artist (MBID or old UC id), or null. artist.id is always the MBID. */
export async function artistChannel(id) {
  if (!isMbid(id)) {
    const artist = await movedArtist(id);
    return artist && { artist, tracks: [], nextPageToken: "" };
  }
  // shortcut: the 50 most popular songs and no further pages; add an offset page token if artists need more.
  const page = await artistPage(id, { limit: 50 });
  return page && { artist: header(page), tracks: page.tracks, nextPageToken: "" };
}

/** /api/artist-sections for an artist: top songs, releases and related artists, or null. */
export async function artistSections(id) {
  if (!isMbid(id)) {
    const artist = await movedArtist(id);
    return artist && { artist, popularTracks: [], releases: [], playlists: [], musicVideos: [], relatedArtists: [] };
  }
  const page = await artistPage(id);
  if (!page) return null;
  const [albumSongs, related] = await Promise.all([
    topSongs({ "artists.mbid": page.artist.id, "album.mbid": { $exists: true } }, 500, { album: 1 }),
    relatedArtists(page),
  ]);
  const thumbnails = await pictures(related.map((other) => other.id));
  return {
    artist: header(page),
    popularTracks: page.tracks,
    releases: groupAlbums(albumSongs).slice(0, 100),
    playlists: [],
    musicVideos: [],
    relatedArtists: related.map((other) => ({ id: other.id, title: other.name, thumbnail: thumbnails.get(other.id) })),
  };
}

/** /api/channel-rabbit-hole for an artist: the top two songs of each related artist, leaving out features of this artist. */
export async function artistAlsoPlayed(id) {
  const page = await artistPage(id, { limit: 1 });
  const ids = page ? (await relatedArtists(page)).map((other) => other.id) : [];
  const top = await topSongsByArtist(ids, 2, SONG_FIELDS, { "artists.mbid": { $ne: page?.artist.id } });
  const songs = [0, 1].flatMap((rank) => ids.map((other) => top.get(other)?.[rank]).filter(Boolean));
  return [...new Map(songs.map((song) => [song._id, catalogTrack(song)])).values()];
}

/** /api/youtube-album for a release MBID: its songs, most popular first, or null. */
export async function catalogAlbum(id) {
  if (!isMbid(id)) return null;
  await dbConnect();
  return albumFromSongs(id, await topSongs({ "album.mbid": id }, 200));
}

/** Followed artists for display: MBIDs where the catalog knows the artist, pictures from the catalog. */
export async function catalogFollowedArtists(meta) {
  const follows = catalogFollows(meta, await catalogArtistIds((meta || []).map((item) => item?.channelId)));
  const thumbnails = await pictures([...new Set(follows.map((item) => item.channelId).filter(isMbid))]);
  return follows.map((item) => ({ ...item, thumbnail: thumbnails.get(item.channelId) || "" }));
}

/** New releases by followed artists: up to two songs each from minYear on (name-only follows have no ID and are skipped). */
export async function catalogFollowedReleases(artists, minYear) {
  const mbidOf = await catalogArtistIds((artists || []).map((artist) => artist?.channelId));
  const followIdOf = new Map([...mbidOf].map(([followId, mbid]) => [mbid, followId]));
  const top = await topSongsByArtist([...followIdOf.keys()], 2, { ...SONG_FIELDS, popularity: 1, createdAt: 1 }, { "album.year": { $gte: minYear } });
  return followedReleaseRows([...top.values()].flat(), followIdOf, minYear);
}
