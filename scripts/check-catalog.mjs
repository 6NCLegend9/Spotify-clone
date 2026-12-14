import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dumpRow, youtubeChannel, youtubeVideoId } from "./catalog/youtubeLinks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("YouTube video links in every form MusicBrainz and Wikidata use", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "http://youtube.com/watch?feature=share&v=dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM",
    "https://youtu.be/dQw4w9WgXcQ?t=10",
    "https://m.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
  ]) assert.equal(youtubeVideoId(url), "dQw4w9WgXcQ", url);
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQX",
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/channel/UC1234567890123456789012",
    "https://evil.example/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "",
  ]) assert.equal(youtubeVideoId(url), "", url);
});

test("YouTube channel links keep the UC id when there is one", () => {
  assert.deepEqual(youtubeChannel("https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw"), { channelId: "UCuAXFkgsw1L7xaCfnd5JJOw" });
  assert.deepEqual(youtubeChannel("https://www.youtube.com/@rickastley"), { channelId: "" });
  assert.equal(youtubeChannel("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
});

test("MusicBrainz dump rows: tabs, nulls and escapes", () => {
  assert.deepEqual(dumpRow("1\t\\N\ta\\tb\\\\c"), ["1", null, "a\tb\\c"]);
});

test("catalog songs keep the track shape the pages already use", async () => {
  const { catalogTrack, requestQueryKey, songSearchPipeline, isMbid } = await import("../src/utils/catalogShape.mjs");
  const mbid = "5b11f4ce-a62d-471e-81fc-a69a8278c7da";
  assert.deepEqual(
    catalogTrack({ _id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", artists: [{ name: "Rick Astley", mbid }],
      album: { title: "Whenever You Need Somebody", year: 1987 }, durationSec: 213 }),
    { id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", channel: "Rick Astley", channelId: mbid,
      artists: [{ name: "Rick Astley", channelId: mbid }], description: "Whenever You Need Somebody", publishedAt: "1987",
      thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", duration: 213 },
  );
  // An alternate video keeps the ID the library asked for.
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x" }, "bbbbbbbbbbb").thumbnail, "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg");
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x" }).channel, "");
  assert.equal(requestQueryKey("  Daft   PUNK – One More Time "), "daft punk – one more time");
  assert.equal(isMbid(mbid), true);
  assert.equal(isMbid("UCuAXFkgsw1L7xaCfnd5JJOw"), false);
  const [{ $search }, { $limit }] = songSearchPipeline("x".repeat(500), 999);
  assert.equal($search.compound.should[0].text.query.length, 100);
  assert.equal($limit, 50);
  assert.deepEqual($search.compound.mustNot, [{ equals: { path: "broken", value: true } }]);
  assert.ok($search.compound.score?.function, "popularity boost sits on the compound operator");
  assert.equal($search.score, undefined, "Atlas rejects score on the $search stage");
});

test("song search rewards all words across artist and title without making them mandatory", async () => {
  const { songSearchPipeline } = await import("../src/utils/catalogShape.mjs");
  const search = (query) => songSearchPipeline(query)[0].$search.compound;
  const { should, minimumShouldMatch } = search("Ween - The Fruit Man");
  const bonus = should.find((clause) => clause.compound).compound;
  assert.deepEqual(bonus.must.map(({ text }) => text.query), ["Ween", "The", "Fruit", "Man"]);
  for (const { text } of bonus.must) assert.deepEqual(text.path, ["title", "artists.name"]);
  assert.ok(bonus.score.constant.value > 0);
  assert.equal(minimumShouldMatch, 1);
  for (const q of ["Ween", "a b c d e f g h i j k"]) {
    assert.equal(search(q).should.some((clause) => clause.compound), false);
  }
});

test("a Discogs song can use an existing artist without a MusicBrainz recording ID", async () => {
  const { default: CatalogSong } = await import("../src/models/CatalogSong.js");
  const { catalogTrack } = await import("../src/utils/catalogShape.mjs");
  const song = new CatalogSong({
    _id: "abcdefghij0", title: "Example song", source: "discogs", discogsMasterId: 1234,
    artists: [{ name: "Example artist", mbid: "11111111-1111-4111-8111-111111111111" }],
    fetchedAt: new Date(),
  });
  await song.validate();
  assert.equal(song.discogsMasterId, 1234);
  assert.equal(song.mbid, undefined);
  assert.equal(catalogTrack(song).channelId, song.artists[0].mbid);
  song.discogsMasterId = 1.5;
  await assert.rejects(song.validate(), /discogsMasterId/);
});

test("canonical CSV: quotes, commas, lines inside quotes, with or without a header", async () => {
  const { csvObjects, parseCsvRecord, uuidList } = await import("./catalog/catalogBuild.mjs");
  assert.deepEqual(parseCsvRecord('1,"a, ""b""",,x'), ["1", 'a, "b"', "", "x"]);
  const read = async (lines) => {
    const out = [];
    for await (const row of csvObjects(lines, ["id", "name"])) out.push(row);
    return out;
  };
  assert.deepEqual(await read(["id,name", '1,"two', 'lines"', "2,b"]), [{ id: "1", name: "two\nlines" }, { id: "2", name: "b" }]);
  assert.deepEqual(await read(["7,x"]), [{ id: "7", name: "x" }]);
  assert.deepEqual(uuidList("{11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222}").length, 2);
});

test("AcousticBrainz key -> Camelot code, sharps, flats and enharmonics", async () => {
  const { camelotKey } = await import("./catalog/catalogBuild.mjs");
  assert.equal(camelotKey("A", "minor"), "8A");
  assert.equal(camelotKey("C", "major"), "8B");
  assert.equal(camelotKey("F#", "minor"), "11A");
  assert.equal(camelotKey("Gb", "minor"), "11A");
  assert.equal(camelotKey("Db", "major"), "3B");
  assert.equal(camelotKey("C#", "major"), "3B");
  assert.equal(camelotKey("C♯", "major"), "3B");
  assert.equal(camelotKey("Eb", "minor"), "2A");
  assert.equal(camelotKey("D#", "minor"), "2A");
  assert.equal(camelotKey("B", "major"), "1B");
  assert.equal(camelotKey("Cb", "major"), "1B");
  assert.equal(camelotKey("G#", "minor"), "1A");
  assert.equal(camelotKey("E", "major"), "12B");
  assert.equal(camelotKey("C#", "minor"), "12A");
  assert.equal(camelotKey("F", "major"), "7B");
  assert.equal(camelotKey(" bb ", "Minor"), "3A");
  // Every key of the wheel once: 12 major and 12 minor codes.
  const names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const codes = names.flatMap((name) => [camelotKey(name, "major"), camelotKey(name, "minor")]);
  assert.equal(new Set(codes).size, 24);
  assert.ok(codes.every((code) => /^(?:[1-9]|1[0-2])[AB]$/.test(code)), codes.join(" "));
  for (const [key, scale] of [["", "major"], ["H", "minor"], ["C##", "major"], ["C", "dorian"], ["C", "constructor"], [null, null]]) {
    assert.equal(camelotKey(key, scale), "", `${key} ${scale}`);
  }
});

test("AcousticBrainz submissions -> median tempo and most common key", async () => {
  const { csvObjects, medianBpm, mostCommon } = await import("./catalog/catalogBuild.mjs");
  assert.equal(medianBpm([120]), 120);
  assert.equal(medianBpm([118, 122]), 120);
  assert.equal(medianBpm([140.04, 90, 120.11]), 120.1);
  assert.equal(medianBpm([30, 300, Number.NaN, 0, 128.26]), 128.3);
  assert.equal(medianBpm([39.9, 250.1]), undefined);
  assert.equal(medianBpm([]), undefined);
  assert.equal(mostCommon(["4A", "8B", "8B"]), "8B");
  assert.equal(mostCommon(["4A", "8B", "8B", "4A"]), "4A"); // a tie goes to the first seen
  assert.equal(mostCommon([]), undefined);
  // Their CSVs always start with a header, whatever its column names look like.
  const rows = [];
  for await (const row of csvObjects(["mbid,bpm,hpcp_0", "x,120,1"], null)) rows.push(row);
  assert.deepEqual(rows, [{ mbid: "x", bpm: "120", hpcp_0: "1" }]);
});

test("catalog tracks carry tempo and key only when the song has them", async () => {
  const { catalogTrack, songSearchPipeline } = await import("../src/utils/catalogShape.mjs");
  const track = catalogTrack({ _id: "dQw4w9WgXcQ", title: "x", bpm: 113.5, key: "4B" });
  assert.equal(track.bpm, 113.5);
  assert.equal(track.key, "4B");
  assert.equal("bpm" in catalogTrack({ _id: "dQw4w9WgXcQ", title: "x" }), false);
  assert.equal("key" in catalogTrack({ _id: "dQw4w9WgXcQ", title: "x" }), false);
  const { $project } = songSearchPipeline("x").at(-1);
  assert.equal($project.bpm, 1);
  assert.equal($project.key, 1);
});

test("each video belongs to one song, the most popular one, best link first", async () => {
  const { assignVideos, videoRank, MAX_ALTERNATES } = await import("./catalog/catalogBuild.mjs");
  assert.equal(videoRank({ free: true, video: true }), 0);
  assert.equal(videoRank({ free: false, video: false }), 3);
  const songs = assignVideos([
    { name: "less popular", popularity: 1, listens: 0, videos: new Map([["shared00000", 0], ["own00000000", 1]]) },
    { name: "popular", popularity: 9, listens: 0, videos: new Map([["paid0000000", 3], ["shared00000", 0]]) },
    { name: "nothing left", popularity: 0, listens: 0, videos: new Map([["paid0000000", 0]]) },
    { name: "many", popularity: 0, listens: 5, videos: new Map(Array.from({ length: 20 }, (_, i) => [`many${String(i).padStart(7, "0")}`, 1])) },
  ]);
  assert.deepEqual(songs.map(({ name, id, alternates }) => [name, id, alternates.length]), [
    ["popular", "shared00000", 1],
    ["less popular", "own00000000", 0],
    ["many", "many0000000", MAX_ALTERNATES],
  ]);
});

test("nightly lists: top, genres, decades and new releases with artist variety", async () => {
  const { buildLists, listSlug } = await import("./catalog/catalogBuild.mjs");
  assert.equal(listSlug("R&B / Soul"), "r-b-soul");
  assert.equal(listSlug("J-Pop"), "j-pop");
  assert.equal(listSlug("ポップ"), "");
  const song = (id, artist, year, genres) => ({ _id: id, artists: [{ name: artist, mbid: artist }], album: { year }, genres });
  const songs = [
    ...Array.from({ length: 5 }, (_, i) => song(`a${i}`, "A", 1985, ["rock"])),
    song("b1", "B", 2025, ["pop"]),
    song("c1", "C", 1999, ["ポップ"]),
  ];
  const lists = Object.fromEntries(buildLists(songs, { year: 2026 }).map((list) => [list._id, list.songs]));
  assert.deepEqual(lists.top, ["a0", "a1", "a2", "b1", "c1"]);
  assert.deepEqual(lists["genre:rock"], ["a0", "a1", "a2"]);
  assert.deepEqual(lists["decade:1980s"], ["a0", "a1", "a2"]);
  assert.deepEqual(lists["decade:1990s"], ["c1"]);
  assert.deepEqual(lists.new, ["b1"]);
  assert.equal(lists["decade:1950s"], undefined);
  assert.equal(Object.keys(lists).some((id) => !/^[a-z0-9:-]{1,60}$/.test(id)), false);
});

test("Browse genres get a list beyond the top-genre cap, with capitalised titles", async () => {
  const { buildLists } = await import("./catalog/catalogBuild.mjs");
  const song = (id, genres) => ({ _id: id, artists: [{ name: id, mbid: id }], album: { year: 2001 }, genres });
  const songs = [
    song("s1", ["shoegaze"]), song("s2", ["shoegaze"]), song("s3", ["shoegaze"]),
    song("s4", ["noise"]), song("s5", ["noise"]),
    song("s6", ["r&b"]), song("s7", ["k-pop"]), song("s8", ["hip hop"]),
  ];
  const titles = Object.fromEntries(buildLists(songs, { year: 2026, genreLists: 1 }).filter((list) => list.kind === "genre").map((list) => [list._id, list.title]));
  // shoegaze is the top genre; noise is past the cap; the Browse genres are added; jazz has no songs, so no list.
  assert.deepEqual(titles, { "genre:shoegaze": "Shoegaze", "genre:r-b": "R&B", "genre:k-pop": "K-Pop", "genre:hip-hop": "Hip Hop" });
});

test("every Browse tile opens a list the nightly build makes, by a list name catalog search matches", async () => {
  const { readFileSync } = await import("node:fs");
  const { BROWSE_GENRES, buildLists } = await import("./catalog/catalogBuild.mjs");
  const { escapeRegex } = await import("../src/utils/catalogShape.mjs");
  const source = readFileSync(new URL("../src/components/Search/BrowseAll.jsx", import.meta.url), "utf8");
  const queries = [...source.matchAll(/\bquery: "([^"]+)"/g)].map(([, query]) => query);
  assert.ok(queries.length >= 16, `found ${queries.length} tile queries`);
  // Only list names: MusicBrainz genres the build always lists, "top songs", "new releases" or a decade.
  for (const query of queries) {
    assert.ok(BROWSE_GENRES.includes(query) || ["top songs", "new releases"].includes(query) || /^\d{4}s$/.test(query), query);
  }
  const songs = [
    ...BROWSE_GENRES.map((genre, index) => ({ _id: `g${index}`, artists: [{ name: genre, mbid: genre }], album: { year: 2026 }, genres: [genre] })),
    { _id: "old", artists: [{ name: "Old", mbid: "old" }], album: { year: 1995 }, genres: [] },
  ];
  const titles = buildLists(songs, { year: 2026, genreLists: 0 }).map((list) => list.title);
  // The same match searchLists makes: the title contains the query, any case.
  for (const query of queries) assert.ok(titles.some((title) => new RegExp(escapeRegex(query), "i").test(title)), `${query} matches one of ${titles}`);
  // Tiles are titled by the list's stored title, never a hard-coded YouTube-era name.
  const { listTitle } = await import("../src/utils/catalogListNames.mjs");
  assert.equal(/\btitle: "/.test(source), false, "no hard-coded tile titles");
  for (const query of queries) assert.ok(titles.includes(listTitle(query)), `${listTitle(query)} is a stored list title`);
});

test("song requests: word matching, MusicBrainz links and YouTube durations", async () => {
  const { isoSeconds, recordingVideos, refreshBefore, wordMatch, words } = await import("./catalog/catalogBuild.mjs");
  assert.deepEqual(words("Beyoncé – Halo (Live)"), ["beyonce", "halo", "live"]);
  assert.equal(wordMatch("beyonce halo", "Halo Beyoncé"), 1);
  assert.equal(wordMatch("daft punk one more time", "One More Time Daft Punk"), 1);
  assert.equal(wordMatch("daft punk around the world", "One More Time Daft Punk"), 0.4);
  assert.equal(wordMatch("", "anything"), 0);
  assert.deepEqual(recordingVideos([
    { type: "streaming", url: { resource: "https://youtu.be/paid0000000" } },
    { type: "free streaming", attributes: ["video"], url: { resource: "https://www.youtube.com/watch?v=best0000000" } },
    { type: "free streaming", ended: true, url: { resource: "https://www.youtube.com/watch?v=gone0000000" } },
    { type: "purchase for download", url: { resource: "https://www.youtube.com/watch?v=shop0000000" } },
    { type: "free streaming", url: { resource: "https://open.spotify.com/track/x" } },
  ], youtubeVideoId), ["best0000000", "paid0000000"]);
  assert.equal(isoSeconds("PT3M33S"), 213);
  assert.equal(isoSeconds("PT1H"), 3600);
  assert.equal(isoSeconds("P1DT1S"), 86_401);
  assert.equal(isoSeconds("bogus"), 0);
  assert.equal(refreshBefore(Date.UTC(2026, 0, 31)).toISOString(), "2026-01-06T00:00:00.000Z");
});

test("catalog search keeps the search page's length filter and newest order", async () => {
  const { songSearchPipeline } = await import("../src/utils/catalogShape.mjs");
  const short = songSearchPipeline("song", 20, { duration: "short" });
  assert.deepEqual(short[0].$search.compound.filter, [{ range: { path: "durationSec", lt: 240 } }]);
  assert.equal(songSearchPipeline("song").at(0).$search.compound.filter, undefined);
  assert.deepEqual(songSearchPipeline("song", 20, { order: "date" }).slice(1, 4), [{ $limit: 200 }, { $sort: { "album.year": -1 } }, { $limit: 20 }]);
  assert.deepEqual(songSearchPipeline("song", 20, { duration: "bogus" })[0].$search.compound.filter, undefined);
  assert.deepEqual(songSearchPipeline("song", 20, { duration: "medium" })[0].$search.compound.filter, [{ range: { path: "durationSec", gte: 240 } }]);
  assert.equal(songSearchPipeline("song", 20, { duration: "long" })[0].$search.compound.filter, undefined);
});

test("a song plays its first video YouTube has not confirmed dead", async () => {
  const { catalogTrack, playableId } = await import("../src/utils/catalogShape.mjs");
  assert.equal(playableId({ _id: "aaaaaaaaaaa", alternates: ["bbbbbbbbbbb", "ccccccccccc"], dead: ["aaaaaaaaaaa"] }), "bbbbbbbbbbb");
  assert.equal(playableId({ _id: "aaaaaaaaaaa", alternates: ["bbbbbbbbbbb"], dead: ["aaaaaaaaaaa", "bbbbbbbbbbb"] }), "aaaaaaaaaaa");
  assert.equal(playableId({ _id: "aaaaaaaaaaa" }), "aaaaaaaaaaa");
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x", alternates: ["bbbbbbbbbbb"], dead: ["aaaaaaaaaaa"] }).id, "bbbbbbbbbbb");
  // A library asking for a dead video still gets that song, so it can show and swap it.
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x", alternates: ["bbbbbbbbbbb"], dead: ["aaaaaaaaaaa"] }, "aaaaaaaaaaa").id, "aaaaaaaaaaa");
});

test("CATALOG_DB_NAME moves only the catalog collections to that database", () => {
  const script = `
    const name = async (file) => (await import(file)).default.db.name;
    console.log(JSON.stringify([await name("./src/models/CatalogSong.js"), await name("./src/models/CatalogArtist.js"),
      await name("./src/models/CatalogList.js"), await name("./src/models/CatalogMiss.js"), await name("./src/models/SongRequest.js")]));`;
  const run = (env) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env: { ...process.env, CATALOG_DB_NAME: "", ...env } }).toString());
  const [song, artist, list, miss, request] = run({ CATALOG_DB_NAME: "production_catalog" });
  assert.deepEqual([song, artist, list, miss], Array(4).fill("production_catalog"));
  assert.notEqual(request, "production_catalog", "song requests stay with the user data");
  assert.notEqual(run({})[0], "production_catalog");
});
