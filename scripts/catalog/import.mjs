// Phase 2 of the song catalog: fill catalogSongs, catalogArtists and catalogLists from open data.
//   MusicBrainz dump (CC0): recordings with YouTube links, artists, aliases, YouTube channels, genres
//   Canonical MusicBrainz data (CC0): merges duplicate recordings, album and year
//   ListenBrainz (CC0): popularity
// Usage: node scripts/catalog/import.mjs <mbdump dir> <mbdump-derived dir> <canonical dir>
// Without MONGODB_URL it only writes catalog-import.json (a dry run with counts and samples).
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { assignVideos, buildLists, csvObjects, uuidList, videoRank } from "./catalogBuild.mjs";
import { dumpRow, youtubeChannel, youtubeVideoId } from "./youtubeLinks.mjs";

const [core, derived, canonical] = process.argv.slice(2);
if (!core || !derived || !canonical) throw new Error("Usage: import.mjs <mbdump dir> <mbdump-derived dir> <canonical dir>");
const MAX_SONGS = Number(process.env.CATALOG_MAX_SONGS) || 1_000_000;
const VIDEO_ATTRIBUTE_GID = "112054d5-e706-4dd8-99ea-09aabee36cd6";
const USER_AGENT = "HeyKasa-catalog-import/1.0 (https://github.com/6NCLegend9/Spotify-clone)";
const runStart = new Date();
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const lines = (file) => createInterface({ input: createReadStream(file), crlfDelay: Infinity });
async function* rows(dir, table) {
  for await (const line of lines(`${dir}/${table}`)) if (line) yield dumpRow(line);
}
const clip = (value, max) => String(value || "").trim().slice(0, max);

// --- MusicBrainz links (same tables as coverage.mjs) ---
const recordingTypes = new Map();
const artistYoutubeTypes = new Set();
for await (const [id, , , , type0, type1, name] of rows(core, "link_type")) {
  if (type0 === "recording" && type1 === "url" && (name === "free streaming" || name === "streaming")) recordingTypes.set(id, name);
  if (type0 === "artist" && type1 === "url" && /youtube/i.test(name)) artistYoutubeTypes.add(id);
}
let videoAttributeId = null;
for await (const [id, , , , gid] of rows(core, "link_attribute_type")) if (gid === VIDEO_ATTRIBUTE_GID) videoAttributeId = id;
const linkType = new Map();
// link: id link_type begin(3) end(3) attribute_count created ended; an ended link no longer holds.
for await (const [id, type, , , , , , , , , ended] of rows(core, "link")) {
  if (ended !== "t" && (recordingTypes.has(type) || artistYoutubeTypes.has(type))) linkType.set(id, type);
}
const videoLinks = new Set();
for await (const [link, attribute] of rows(core, "link_attribute")) if (attribute === videoAttributeId && linkType.has(link)) videoLinks.add(link);
const urlVideo = new Map();
const urlChannel = new Map();
for await (const [id, , url] of rows(core, "url")) {
  const videoId = youtubeVideoId(url);
  if (videoId) urlVideo.set(id, videoId);
  else {
    const channelId = youtubeChannel(url)?.channelId;
    if (channelId) urlChannel.set(id, channelId);
  }
}
const recordingVideos = new Map(); // recording id -> Map(videoId -> rank)
for await (const [, link, recording, url] of rows(core, "l_recording_url")) {
  const type = linkType.get(link);
  const videoId = urlVideo.get(url);
  if (!videoId || !recordingTypes.has(type)) continue;
  const rank = videoRank({ free: recordingTypes.get(type) === "free streaming", video: videoLinks.has(link) });
  const videos = recordingVideos.get(recording) || new Map();
  videos.set(videoId, Math.min(rank, videos.get(videoId) ?? rank));
  recordingVideos.set(recording, videos);
}
urlVideo.clear();
log(`recordings with a YouTube link: ${recordingVideos.size}`);

// --- Recordings, credits, artists ---
const recordings = new Map(); // gid -> { name, credit, length, video, videos }
const credits = new Set();
for await (const [id, gid, name, credit, length, , , , video] of rows(core, "recording")) {
  const videos = recordingVideos.get(id);
  if (!videos) continue;
  recordings.set(gid, { name, credit, length: Number(length) || 0, video: video === "t", videos });
  credits.add(credit);
}
recordingVideos.clear();
const creditArtists = new Map(); // credit -> [{ artist, name, position }]
const artistIds = new Set();
for await (const [credit, position, artist, name] of rows(core, "artist_credit_name")) {
  if (!credits.has(credit)) continue;
  const list = creditArtists.get(credit) || [];
  list.push({ artist, name, position: Number(position) });
  creditArtists.set(credit, list);
  artistIds.add(artist);
}
for (const list of creditArtists.values()) list.sort((a, b) => a.position - b.position);
const artists = new Map(); // artist id -> { gid, name, aliases, channelId, genres }
for await (const [id, gid, name] of rows(core, "artist")) if (artistIds.has(id)) artists.set(id, { gid, name, aliases: new Set(), channelId: "", genres: [] });
for await (const [, artist, name] of rows(core, "artist_alias")) {
  const entry = artists.get(artist);
  if (entry && name !== entry.name && entry.aliases.size < 10) entry.aliases.add(name);
}
for await (const [, link, artist, url] of rows(core, "l_artist_url")) {
  const entry = artists.get(artist);
  const channelId = urlChannel.get(url);
  if (entry && channelId && !entry.channelId && artistYoutubeTypes.has(linkType.get(link))) entry.channelId = channelId;
}
urlChannel.clear();

// --- Genres: artist tags that MusicBrainz lists as genres ---
const genreNames = new Set();
for await (const [, , name] of rows(core, "genre")) genreNames.add(name);
const genreTags = new Map();
for await (const [id, name] of rows(derived, "tag")) if (genreNames.has(name)) genreTags.set(id, name);
const artistGenres = new Map(); // artist id -> [[genre, count]]
for await (const [artist, tag, count] of rows(derived, "artist_tag")) {
  const genre = genreTags.get(tag);
  if (!genre || !artists.has(artist) || Number(count) <= 0) continue;
  const list = artistGenres.get(artist) || [];
  list.push([genre, Number(count)]);
  artistGenres.set(artist, list);
}
for (const [artist, list] of artistGenres) artists.get(artist).genres = list.sort((a, b) => b[1] - a[1]).slice(0, 3).map(([genre]) => genre);
log(`artists: ${artists.size}, genres: ${genreTags.size}`);

// --- Canonical data: duplicate recordings become one song; album and year ---
const canonicalOf = new Map();
for await (const row of csvObjects(lines(`${canonical}/canonical_recording_redirect.csv`), ["recording_mbid", "canonical_recording_mbid", "canonical_release_mbid"])) {
  if (recordings.has(row.recording_mbid)) canonicalOf.set(row.recording_mbid, row.canonical_recording_mbid);
}
const groups = new Map(); // canonical gid -> { mbid, recording, videos }
for (const [gid, recording] of recordings) {
  const key = canonicalOf.get(gid) || gid;
  const group = groups.get(key) || { mbid: key, recording: null, videos: new Map(), popularity: 0, listens: 0 };
  if (!group.recording || gid === key) group.recording = recording;
  for (const [id, rank] of recording.videos) group.videos.set(id, Math.min(rank, group.videos.get(id) ?? rank));
  groups.set(key, group);
}
canonicalOf.clear();
const albums = new Map();
const canonicalHeader = ["id", "artist_credit_id", "artist_mbids", "artist_credit_name", "release_mbid", "release_name", "recording_mbid", "recording_name", "combined_lookup", "score", "year"];
for await (const row of csvObjects(lines(`${canonical}/canonical_musicbrainz_data.csv`), canonicalHeader)) {
  if (!groups.has(row.recording_mbid) || albums.has(row.recording_mbid)) continue;
  const title = clip(row.release_name, 300);
  const [mbid] = uuidList(row.release_mbid);
  const year = Number(row.year);
  if (title) albums.set(row.recording_mbid, { title, ...(mbid ? { mbid } : {}), ...(year >= 1800 && year <= 2200 ? { year } : {}) });
}
log(`songs after merging duplicates: ${groups.size}, with album: ${albums.size}`);

// --- Popularity from ListenBrainz, 1000 recordings per request ---
async function popularity(mbids) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    let response;
    try {
      response = await fetch("https://api.listenbrainz.org/1/popularity/recording", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        body: JSON.stringify({ recording_mbids: mbids }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
      continue;
    }
    const remaining = Number(response.headers.get("x-ratelimit-remaining"));
    const resetIn = Number(response.headers.get("x-ratelimit-reset-in")) || 1;
    if (response.status === 429 || response.status >= 500) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(resetIn, attempt + 1) * 1000));
      continue;
    }
    if (!response.ok) throw new Error(`ListenBrainz popularity ${response.status}`);
    if (remaining === 0) await new Promise((resolve) => setTimeout(resolve, resetIn * 1000));
    return response.json();
  }
  throw new Error("ListenBrainz popularity kept failing");
}
const keys = [...groups.keys()];
let popularityError = "";
try {
  for (let i = 0; i < keys.length; i += 1000) {
    for (const item of await popularity(keys.slice(i, i + 1000))) {
      const group = groups.get(item?.recording_mbid);
      if (!group) continue;
      group.popularity = Number(item.total_user_count) || 0;
      group.listens = Number(item.total_listen_count) || 0;
    }
    if (i % 100_000 === 0) log(`popularity ${i}/${keys.length}`);
  }
} catch (error) {
  // Without popularity the ranking, cap and lists would be wrong, so nothing is written (see below).
  popularityError = error.message;
  log(`popularity stopped: ${popularityError}`);
}

// --- Songs: each keeps its own videos, most popular first, capped ---
const songs = assignVideos([...groups.values()]).slice(0, MAX_SONGS).map((group) => {
  const { recording } = group;
  const credited = (creditArtists.get(recording.credit) || []).filter(({ artist }) => artists.has(artist)).slice(0, 20);
  const lead = artists.get(credited[0]?.artist);
  const album = albums.get(group.mbid);
  return {
    _id: group.id,
    mbid: group.mbid,
    title: clip(recording.name, 300),
    artists: credited.map(({ artist, name }) => ({ name: clip(name, 200), mbid: artists.get(artist).gid })),
    ...(album ? { album } : {}),
    ...(recording.length >= 1000 ? { durationSec: Math.min(86_400, Math.round(recording.length / 1000)) } : {}),
    genres: lead?.genres || [],
    popularity: group.popularity,
    alternates: group.alternates,
    isVideo: recording.video,
    source: "musicbrainz",
    fetchedAt: runStart,
  };
}).filter((song) => song.artists.length);
groups.clear();

const artistDocs = new Map();
for (const song of songs) {
  for (const { mbid } of song.artists) {
    const doc = artistDocs.get(mbid) || { _id: mbid, popularity: 0, songCount: 0 };
    doc.popularity += song.popularity;
    doc.songCount += 1;
    artistDocs.set(mbid, doc);
  }
}
for (const artist of artists.values()) {
  const doc = artistDocs.get(artist.gid);
  if (!doc) continue;
  Object.assign(doc, { name: clip(artist.name, 200), aliases: [...artist.aliases].map((alias) => clip(alias, 200)), genres: artist.genres, fetchedAt: runStart });
  if (artist.channelId) doc.youtubeChannelId = artist.channelId;
}
const lists = buildLists(songs);
log(`songs: ${songs.length}, artists: ${artistDocs.size}, lists: ${lists.length}`);

const report = {
  dump: process.env.MB_DUMP || "",
  canonical: process.env.MB_CANONICAL || "",
  songs: songs.length,
  withAlbum: songs.filter((song) => song.album).length,
  withLength: songs.filter((song) => song.durationSec).length,
  withGenre: songs.filter((song) => song.genres.length).length,
  withListeners: songs.filter((song) => song.popularity > 0).length,
  artists: artistDocs.size,
  artistsWithChannel: [...artistDocs.values()].filter((artist) => artist.youtubeChannelId).length,
  lists: lists.map((list) => `${list._id} (${list.songs.length})`),
  popularityError,
  top: songs.slice(0, 25).map((song) => `${song.artists.map((artist) => artist.name).join(", ")} - ${song.title} [${song._id}] ${song.popularity}`),
  sample: songs.slice(0, 3),
  written: false,
};

// --- Write (only with a database, and only with popularity) ---
if (process.env.MONGODB_URL && popularityError) {
  log("not written: popularity is incomplete");
  process.exitCode = 1;
} else if (process.env.MONGODB_URL) {
  const { default: mongoose } = await import("mongoose");
  const { default: CatalogSong } = await import("../../src/models/CatalogSong.js");
  const { default: CatalogArtist } = await import("../../src/models/CatalogArtist.js");
  const { default: CatalogList } = await import("../../src/models/CatalogList.js");
  const { default: SongRequest } = await import("../../src/models/SongRequest.js");
  await mongoose.connect(process.env.MONGODB_URL, { dbName: process.env.DB_NAME || undefined });
  await Promise.all([CatalogSong.createIndexes(), CatalogArtist.createIndexes(), CatalogList.createIndexes()]);

  async function upsertAll(Model, docs, keep = {}) {
    for (let i = 0; i < docs.length; i += 1000) {
      await Model.collection.bulkWrite(
        docs.slice(i, i + 1000).map(({ _id, ...fields }) => ({
          updateOne: { filter: { _id }, update: { $set: { ...fields, updatedAt: runStart }, $setOnInsert: { createdAt: runStart, ...keep } }, upsert: true },
        })),
        { ordered: false },
      );
    }
  }
  // Removes what this run no longer has, unless the catalog would shrink by more than 10% (a bad dump).
  async function removeStale(Model, filter, written) {
    const before = await Model.countDocuments(filter);
    const stale = { ...filter, fetchedAt: { $lt: runStart } };
    if (written < before * 0.9 && process.env.CATALOG_ALLOW_SHRINK !== "1") {
      log(`kept ${await Model.countDocuments(stale)} stale ${Model.collection.collectionName}: run has ${written}, database had ${before}`);
      return 0;
    }
    return (await Model.deleteMany(stale)).deletedCount;
  }

  // The player's reports set dead and broken; the import leaves dead alone.
  await upsertAll(CatalogSong, songs, { broken: false });
  // New links can bring a broken song back: broken only while every one of its videos is dead.
  await CatalogSong.updateMany({ "dead.0": { $exists: true } }, [
    { $set: { broken: { $setIsSubset: [{ $concatArrays: [["$_id"], { $ifNull: ["$alternates", []] }] }, "$dead"] } } },
  ]);
  await upsertAll(CatalogArtist, [...artistDocs.values()], { similar: [] });
  // Songs added for a "Request this song" stay even when they are below the cap.
  const requested = await SongRequest.distinct("songId", { status: "added" });
  report.removedSongs = await removeStale(CatalogSong, { source: "musicbrainz", _id: { $nin: requested } }, songs.length);
  report.removedArtists = await removeStale(CatalogArtist, {}, artistDocs.size);
  await CatalogList.bulkWrite(lists.map((list) => ({ replaceOne: { filter: { _id: list._id }, replacement: list, upsert: true } })));
  await CatalogList.deleteMany({ _id: { $nin: lists.map((list) => list._id) } });

  // Atlas Search indexes (scripts/catalog/search-indexes.json); a local MongoDB has none.
  for (const { collection, name, definition } of JSON.parse(readFileSync(new URL("./search-indexes.json", import.meta.url)))) {
    try {
      const target = mongoose.connection.db.collection(collection);
      const existing = await target.listSearchIndexes(name).toArray();
      if (!existing.length) await target.createSearchIndex({ name, definition });
      else await target.updateSearchIndex(name, definition);
    } catch (error) {
      log(`search index ${name} not set: ${error.message}`);
      report.searchIndexError = error.message;
    }
  }
  report.written = true;
  await mongoose.disconnect();
}

writeFileSync("catalog-import.json", `${JSON.stringify(report, null, 2)}\n`);
const n = (value) => value.toLocaleString("en-US");
console.log(`## Song catalog import (MusicBrainz ${report.dump}, canonical ${report.canonical})

| What | Count |
|---|---|
| Songs | **${n(report.songs)}** (cap ${n(MAX_SONGS)}) |
| With album | ${n(report.withAlbum)} |
| With length | ${n(report.withLength)} |
| With genre | ${n(report.withGenre)} |
| With ListenBrainz listeners | ${n(report.withListeners)} |
| Artists | ${n(report.artists)} (${n(report.artistsWithChannel)} with a YouTube channel) |
| Lists | ${lists.length} |
| Written to the database | ${report.written ? `yes (removed ${report.removedSongs} songs, ${report.removedArtists} artists)` : "no (dry run)"} |
${popularityError ? `\nPopularity stopped early: ${popularityError}\n` : ""}
**Top 25:**

${report.top.map((line, index) => `${index + 1}. ${line}`).join("\n")}
`);
