// Phase 2 of the song catalog: fill catalogSongs, catalogArtists and catalogLists from open data.
//   MusicBrainz dump (CC0): recordings with YouTube links, artists, aliases, YouTube channels, genres
//   Canonical MusicBrainz data (CC0): merges duplicate recordings, album (year from the dump's release dates)
//   ListenBrainz (CC0): popularity
//   AcousticBrainz low-level features (CC0, frozen 2022): tempo and key, from every CSV in the optional 4th dir
// Usage: node scripts/catalog/import.mjs <mbdump dir> <mbdump-derived dir> <canonical dir> [acousticbrainz dir]
// Without MONGODB_URL it only writes catalog-import.json (a dry run with counts and samples).
import { createReadStream, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { assignVideos, buildLists, camelotKey, csvReader, medianBpm, mostCommon, uuidList, videoRank } from "./catalogBuild.mjs";
import { dumpRow, youtubeChannel, youtubeVideoId } from "./youtubeLinks.mjs";

const [core, derived, canonical, acousticDir] = process.argv.slice(2);
if (!core || !derived || !canonical) throw new Error("Usage: import.mjs <mbdump dir> <mbdump-derived dir> <canonical dir> [acousticbrainz dir]");
const MAX_SONGS = Number(process.env.CATALOG_MAX_SONGS) || 1_000_000;
const VIDEO_ATTRIBUTE_GID = "112054d5-e706-4dd8-99ea-09aabee36cd6";
const USER_AGENT = "HeyKasa-catalog-import/1.0 (https://github.com/6NCLegend9/Spotify-clone)";
const runStart = new Date();
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
// Lines decoded one at a time from a Buffer: a kept field then holds only its own line, not the
// 64 KB block readline would have sliced it from (that kept the whole dump in memory).
async function* lineBatches(file) {
  let rest = null;
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    const buffer = rest ? Buffer.concat([rest, chunk]) : chunk;
    const batch = [];
    let start = 0;
    for (let end = buffer.indexOf(10, start); end !== -1; end = buffer.indexOf(10, start)) {
      batch.push(buffer.toString("utf8", start, end > start && buffer[end - 1] === 13 ? end - 1 : end));
      start = end + 1;
    }
    rest = start < buffer.length ? Buffer.from(buffer.subarray(start)) : null;
    yield batch;
  }
  if (rest?.length) yield [rest.toString("utf8")];
}
async function eachRow(dir, table, visit) {
  for await (const batch of lineBatches(`${dir}/${table}`)) for (const line of batch) if (line) visit(dumpRow(line));
}
async function eachCsv(file, header, visit) {
  const read = csvReader(header);
  for await (const batch of lineBatches(file)) {
    for (const line of batch) {
      const row = read(line);
      if (row && visit(row) === false) return; // the visitor is done with this file
    }
  }
}
const int = Number; // MusicBrainz row ids as numbers: far smaller map keys than strings
const clip = (value, max) => String(value || "").trim().slice(0, max);

// --- Link types ---
const recordingTypes = new Map(); // link_type id -> "free streaming" | "streaming"
const artistYoutubeTypes = new Set();
await eachRow(core, "link_type", ([id, , , , type0, type1, name]) => {
  if (type0 === "recording" && type1 === "url" && (name === "free streaming" || name === "streaming")) recordingTypes.set(int(id), name);
  if (type0 === "artist" && type1 === "url" && /youtube/i.test(name)) artistYoutubeTypes.add(int(id));
});
let videoAttributeId = null;
await eachRow(core, "link_attribute_type", ([id, , , , gid]) => { if (gid === VIDEO_ATTRIBUTE_GID) videoAttributeId = int(id); });

// --- YouTube URLs first, so only links to them are kept ---
const urlVideo = new Map(); // url id -> video id
const urlChannel = new Map(); // url id -> UC channel id
await eachRow(core, "url", ([id, , url]) => {
  const videoId = youtubeVideoId(url);
  if (videoId) urlVideo.set(int(id), videoId);
  else {
    const channelId = youtubeChannel(url)?.channelId;
    if (channelId) urlChannel.set(int(id), channelId);
  }
});
log(`YouTube video URLs: ${urlVideo.size}, channel URLs: ${urlChannel.size}`);
const neededLinks = new Set();
const recordingRows = []; // [link, recording, video id]
await eachRow(core, "l_recording_url", ([, link, recording, url]) => {
  const videoId = urlVideo.get(int(url));
  if (!videoId) return;
  recordingRows.push([int(link), int(recording), videoId]);
  neededLinks.add(int(link));
});
urlVideo.clear();
const artistRows = []; // [link, artist, channel id]
await eachRow(core, "l_artist_url", ([, link, artist, url]) => {
  const channelId = urlChannel.get(int(url));
  if (!channelId) return;
  artistRows.push([int(link), int(artist), channelId]);
  neededLinks.add(int(link));
});
urlChannel.clear();
// link: id link_type begin(3) end(3) attribute_count created ended; an ended link no longer holds.
const linkType = new Map();
await eachRow(core, "link", ([id, type, , , , , , , , , ended]) => {
  const key = int(id);
  if (ended !== "t" && neededLinks.has(key)) linkType.set(key, int(type));
});
neededLinks.clear();
const videoLinks = new Set();
await eachRow(core, "link_attribute", ([link, attribute]) => {
  if (int(attribute) === videoAttributeId && linkType.has(int(link))) videoLinks.add(int(link));
});

const recordingVideos = new Map(); // recording id -> Map(video id -> rank)
for (const [link, recording, videoId] of recordingRows) {
  const type = recordingTypes.get(linkType.get(link));
  if (!type) continue;
  const rank = videoRank({ free: type === "free streaming", video: videoLinks.has(link) });
  const videos = recordingVideos.get(recording) || new Map();
  videos.set(videoId, Math.min(rank, videos.get(videoId) ?? rank));
  recordingVideos.set(recording, videos);
}
recordingRows.length = 0;
log(`recordings with a YouTube link: ${recordingVideos.size}`);

// --- Recordings, credits, artists ---
const recordings = new Map(); // gid -> { name, credit, length, video, videos }
const credits = new Set();
await eachRow(core, "recording", ([id, gid, name, credit, length, , , , video]) => {
  const videos = recordingVideos.get(int(id));
  if (!videos) return;
  recordings.set(gid, { name, credit: int(credit), length: Number(length) || 0, video: video === "t", videos });
  credits.add(int(credit));
});
recordingVideos.clear();
const creditArtists = new Map(); // credit -> [{ artist, name, position }]
const artistIds = new Set();
await eachRow(core, "artist_credit_name", ([credit, position, artist, name]) => {
  if (!credits.has(int(credit))) return;
  const list = creditArtists.get(int(credit)) || [];
  list.push({ artist: int(artist), name, position: Number(position) });
  creditArtists.set(int(credit), list);
  artistIds.add(int(artist));
});
credits.clear();
for (const list of creditArtists.values()) list.sort((a, b) => a.position - b.position);
const artists = new Map(); // artist id -> { gid, name, aliases, channelId, genres }
await eachRow(core, "artist", ([id, gid, name]) => {
  if (artistIds.has(int(id))) artists.set(int(id), { gid, name, aliases: new Set(), channelId: "", genres: [] });
});
artistIds.clear();
await eachRow(core, "artist_alias", ([, artist, name]) => {
  const entry = artists.get(int(artist));
  if (entry && name !== entry.name && entry.aliases.size < 10) entry.aliases.add(name);
});
for (const [link, artist, channelId] of artistRows) {
  const entry = artists.get(artist);
  if (entry && !entry.channelId && artistYoutubeTypes.has(linkType.get(link))) entry.channelId = channelId;
}
artistRows.length = 0;
linkType.clear();

// --- Genres: artist tags that MusicBrainz lists as genres ---
const genreNames = new Set();
await eachRow(core, "genre", ([, , name]) => genreNames.add(name));
const genreTags = new Map();
await eachRow(derived, "tag", ([id, name]) => { if (genreNames.has(name)) genreTags.set(int(id), name); });
const artistGenres = new Map(); // artist id -> [[genre, count]]
await eachRow(derived, "artist_tag", ([artist, tag, count]) => {
  const genre = genreTags.get(int(tag));
  if (!genre || !artists.has(int(artist)) || Number(count) <= 0) return;
  const list = artistGenres.get(int(artist)) || [];
  list.push([genre, Number(count)]);
  artistGenres.set(int(artist), list);
});
for (const [artist, list] of artistGenres) artists.get(artist).genres = list.sort((a, b) => b[1] - a[1]).slice(0, 3).map(([genre]) => genre);
artistGenres.clear();
log(`artists: ${artists.size}, genres: ${genreTags.size}`);

// --- Canonical data: duplicate recordings become one song; album and year ---
const canonicalOf = new Map();
await eachCsv(`${canonical}/canonical_recording_redirect.csv`, ["recording_mbid", "canonical_recording_mbid", "canonical_release_mbid"], (row) => {
  if (recordings.has(row.recording_mbid)) canonicalOf.set(row.recording_mbid, row.canonical_recording_mbid);
});
const groups = new Map(); // canonical gid -> { mbid, recording, videos }
const mergedInto = new Map(); // duplicate recording gid -> canonical gid, so AcousticBrainz rows of either count for the song
for (const [gid, recording] of recordings) {
  const key = canonicalOf.get(gid) || gid;
  if (key !== gid) mergedInto.set(gid, key);
  const group = groups.get(key) || { mbid: key, recording: null, videos: new Map(), popularity: 0, listens: 0 };
  if (!group.recording || gid === key) group.recording = recording;
  for (const [id, rank] of recording.videos) group.videos.set(id, Math.min(rank, group.videos.get(id) ?? rank));
  recording.videos = null;
  groups.set(key, group);
}
canonicalOf.clear();
recordings.clear();
const albums = new Map();
const canonicalHeader = ["id", "artist_credit_id", "artist_mbids", "artist_credit_name", "release_mbid", "release_name", "recording_mbid", "recording_name", "combined_lookup", "score"];
await eachCsv(`${canonical}/canonical_musicbrainz_data.csv`, canonicalHeader, (row) => {
  if (!groups.has(row.recording_mbid) || albums.has(row.recording_mbid)) return;
  const title = clip(row.release_name, 300);
  const [mbid] = uuidList(row.release_mbid);
  if (title) albums.set(row.recording_mbid, { title, ...(mbid ? { mbid } : {}) });
});

// --- Album year: the first release date of the album's release group (the canonical file has no dates) ---
const neededReleases = new Set([...albums.values()].map((album) => album.mbid).filter(Boolean));
const groupOfGid = new Map(); // release gid -> release group id
await eachRow(core, "release", ([, gid, , , group]) => { if (neededReleases.has(gid)) groupOfGid.set(gid, int(group)); });
neededReleases.clear();
const neededGroups = new Set(groupOfGid.values());
const groupOfRelease = new Map(); // release id -> release group id, for every release of those groups
await eachRow(core, "release", ([id, , , , group]) => { if (neededGroups.has(int(group))) groupOfRelease.set(int(id), int(group)); });
neededGroups.clear();
const groupYear = new Map();
const releaseDate = (release, year) => {
  const group = groupOfRelease.get(int(release));
  const value = Number(year);
  if (group === undefined || !(value >= 1800 && value <= 2200)) return;
  if (!(groupYear.get(group) <= value)) groupYear.set(group, value);
};
await eachRow(core, "release_country", ([release, , year]) => releaseDate(release, year));
await eachRow(core, "release_unknown_country", ([release, year]) => releaseDate(release, year));
groupOfRelease.clear();
for (const album of albums.values()) {
  const year = groupYear.get(groupOfGid.get(album.mbid));
  if (year) album.year = year;
}
groupOfGid.clear();
groupYear.clear();
log(`songs after merging duplicates: ${groups.size}, with album: ${albums.size}, with year: ${[...albums.values()].filter((album) => album.year).length}`);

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

// How many songs reach each listener count: what the owner sizes the catalog by.
const listenerCounts = { atLeast1: 0, atLeast10: 0, atLeast100: 0, atLeast1000: 0 };
for (const { popularity } of groups.values()) {
  if (popularity >= 1) listenerCounts.atLeast1 += 1;
  if (popularity >= 10) listenerCounts.atLeast10 += 1;
  if (popularity >= 100) listenerCounts.atLeast100 += 1;
  if (popularity >= 1000) listenerCounts.atLeast1000 += 1;
}
const candidates = groups.size;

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

// --- Tempo and key from AcousticBrainz: rows of the kept songs' recordings only, several submissions each ---
const acoustic = new Map(songs.map((song) => [song.mbid, { bpms: [], keys: [] }]));
const acousticFields = new Set(); // what the CSVs had: only those are cleared from songs that lack them
const acousticFiles = acousticDir ? readdirSync(acousticDir, { recursive: true }).filter((name) => name.endsWith(".csv")).sort() : [];
if (!acousticFiles.length) log(`no AcousticBrainz CSV${acousticDir ? ` in ${acousticDir}` : ""}: tempo and key skipped`);
for (const name of acousticFiles) {
  let columns = null;
  await eachCsv(`${acousticDir}/${name}`, null, (row) => {
    if (!columns) {
      columns = { bpm: "bpm" in row, key: "key_key" in row && "key_scale" in row };
      if (!("mbid" in row) || (!columns.bpm && !columns.key)) {
        log(`AcousticBrainz ${name} skipped, no mbid with bpm or key_key and key_scale columns. Header: ${Object.keys(row).join(",")}`);
        return false;
      }
      if (columns.bpm) acousticFields.add("bpm");
      if (columns.key) acousticFields.add("key");
    }
    const entry = acoustic.get(mergedInto.get(row.mbid) || row.mbid);
    if (!entry) return;
    if (columns.bpm) entry.bpms.push(Number(row.bpm));
    const key = columns.key && camelotKey(row.key_key, row.key_scale);
    if (key) entry.keys.push(key);
  });
}
mergedInto.clear();
for (const song of songs) {
  const { bpms, keys } = acoustic.get(song.mbid);
  const bpm = medianBpm(bpms);
  const key = mostCommon(keys);
  if (bpm) song.bpm = bpm;
  if (key) song.key = key;
}
acoustic.clear();
log(`AcousticBrainz files: ${acousticFiles.length}, songs with tempo: ${songs.filter((song) => song.bpm).length}, with key: ${songs.filter((song) => song.key).length}`);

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
  candidates,
  listenerCounts,
  songs: songs.length,
  withAlbum: songs.filter((song) => song.album).length,
  withYear: songs.filter((song) => song.album?.year).length,
  withLength: songs.filter((song) => song.durationSec).length,
  withGenre: songs.filter((song) => song.genres.length).length,
  withTempo: songs.filter((song) => song.bpm).length,
  withKey: songs.filter((song) => song.key).length,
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
  // Without a database name the driver would quietly use "test"; the website would never see the songs.
  const dbName = process.env.DB_NAME || decodeURIComponent(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(process.env.MONGODB_URL)?.[1] || "");
  if (!dbName) throw new Error("Set the CATALOG_DB_NAME variable (the website's database name) or put it in MONGODB_URL.");
  await mongoose.connect(process.env.MONGODB_URL, { dbName });
  await Promise.all([CatalogSong.createIndexes(), CatalogArtist.createIndexes(), CatalogList.createIndexes()]);

  // clear: optional fields a doc may lack this run; they are removed so stale values (an old album,
  // a YouTube-API duration) don't outlive the data they came from.
  async function upsertAll(Model, docs, keep = {}, clear = []) {
    for (let i = 0; i < docs.length; i += 1000) {
      await Model.collection.bulkWrite(
        docs.slice(i, i + 1000).map(({ _id, ...fields }) => {
          const unset = Object.fromEntries(clear.filter((field) => !(field in fields)).map((field) => [field, ""]));
          return { updateOne: { filter: { _id }, upsert: true, update: {
            $set: { ...fields, updatedAt: runStart },
            $setOnInsert: { createdAt: runStart, ...keep },
            ...(Object.keys(unset).length ? { $unset: unset } : {}),
          } } };
        }),
        { ordered: false },
      );
    }
  }
  // Removes what this run no longer has, unless the catalog would shrink by more than 10% (a bad dump).
  // before: counted before this run's upserts, which would otherwise add new songs to it.
  async function removeStale(Model, filter, written, before) {
    const stale = { ...filter, fetchedAt: { $lt: runStart } };
    if (written < before * 0.9 && process.env.CATALOG_ALLOW_SHRINK !== "1") {
      log(`kept ${await Model.countDocuments(stale)} stale ${Model.collection.collectionName}: run has ${written}, database had ${before}`);
      return 0;
    }
    return (await Model.deleteMany(stale)).deletedCount;
  }

  const songFilter = { source: "musicbrainz", requested: { $ne: true } };
  const [songsBefore, artistsBefore] = await Promise.all([CatalogSong.countDocuments(songFilter), CatalogArtist.countDocuments({})]);
  // The player's reports set dead and broken; the import leaves dead alone.
  await upsertAll(CatalogSong, songs, { broken: false }, ["album", "durationSec", ...acousticFields]);
  // Labels make videos private for a while: once a month dead marks are forgotten, and the player
  // reports (and oEmbed confirms) the ones still gone.
  if (runStart.getUTCDate() <= 7) await CatalogSong.updateMany({ "dead.0": { $exists: true } }, { $set: { dead: [], broken: false } });
  // New links can bring a broken song back: broken only while every one of its videos is dead.
  await CatalogSong.updateMany({ "dead.0": { $exists: true } }, [
    { $set: { broken: { $setIsSubset: [{ $concatArrays: [["$_id"], { $ifNull: ["$alternates", []] }] }, "$dead"] } } },
  ], { updatePipeline: true });
  await upsertAll(CatalogArtist, [...artistDocs.values()], { similar: [] }, ["youtubeChannelId"]);
  // Songs added for a "Request this song" stay even when they are below the cap.
  report.removedSongs = await removeStale(CatalogSong, songFilter, songs.length, songsBefore);
  report.removedArtists = await removeStale(CatalogArtist, {}, artistDocs.size, artistsBefore);
  // A run that built no lists keeps the old ones rather than emptying Browse.
  if (lists.length) {
    await CatalogList.bulkWrite(lists.map((list) => ({ replaceOne: { filter: { _id: list._id }, replacement: list, upsert: true } })));
    await CatalogList.deleteMany({ _id: { $nin: lists.map((list) => list._id) } });
  } else log("no lists built: the old lists are kept");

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
| Songs with a YouTube video, duplicates merged | ${n(report.candidates)} |
| ...with 1+ / 10+ / 100+ / 1,000+ ListenBrainz listeners | ${n(listenerCounts.atLeast1)} / ${n(listenerCounts.atLeast10)} / ${n(listenerCounts.atLeast100)} / ${n(listenerCounts.atLeast1000)} |
| Songs kept | **${n(report.songs)}** (cap ${n(MAX_SONGS)}) |
| With album | ${n(report.withAlbum)} |
| With album year | ${n(report.withYear)} |
| With length | ${n(report.withLength)} |
| With genre | ${n(report.withGenre)} |
| With tempo | ${n(report.withTempo)} |
| With key | ${n(report.withKey)} |
| With ListenBrainz listeners | ${n(report.withListeners)} |
| Artists | ${n(report.artists)} (${n(report.artistsWithChannel)} with a YouTube channel) |
| Lists | ${lists.length} |
| Written to the database | ${report.written ? `yes (removed ${report.removedSongs} songs, ${report.removedArtists} artists)` : popularityError && process.env.MONGODB_URL ? "no: popularity incomplete" : "no (dry run)"} |
${report.searchIndexError ? `| Search index error | ${report.searchIndexError} |\n` : ""}
${popularityError ? `\nPopularity stopped early: ${popularityError}\n` : ""}
**Top 25:**

${report.top.map((line, index) => `${index + 1}. ${line}`).join("\n")}
`);
// A dry run is the check of a new dump: it fails when popularity stopped or nothing was built.
if (!process.env.MONGODB_URL && (popularityError || !lists.length || !songs.length)) {
  log("dry run failed: popularity incomplete or no songs/lists built");
  process.exitCode = 1;
}
