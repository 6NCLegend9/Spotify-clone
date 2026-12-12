// The nightly catalog requests job (scripts/catalog/requests.mjs), run as a child process against a
// disposable loopback MongoDB. Its network is replaced: this same file, preloaded into the job with
// `node --import` and CATALOG_REQUESTS_FIXTURES=1, swaps globalThis.fetch for the fixtures below
// (MusicBrainz WS2, ListenBrainz, YouTube Data API v3) and ends the job (exit 97) on any other request.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import CatalogArtist from "../src/models/CatalogArtist.js";
import CatalogMiss from "../src/models/CatalogMiss.js";
import CatalogSong from "../src/models/CatalogSong.js";
import SongRequest from "../src/models/SongRequest.js";

const TAG = "catalog-requests-fetch ";
const YOUTUBE_KEY = "fixture-youtube-key";
// The similar-artists algorithm listenbrainz.org's own artist pages use.
const SITE_ALGORITHM = "session_based_days_7500_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30";

// --- Fixtures, in the shapes the real services answer ---
const NL = "aaaaaaaa-0000-4000-8000-000000000001"; // "Northern Lights", Aurora Vale feat. Kim Rho: the song asked for
const NL_COVER = "aaaaaaaa-0000-4000-8000-000000000002"; // same title, another band: 2 of the request's 4 words
const NOBODY = "aaaaaaaa-0000-4000-8000-000000000003"; // "Nobody Knows" by Pink Rivers: 2 of 4 words
const FLAKY = "aaaaaaaa-0000-4000-8000-000000000004"; // its lookup answers with an HTML error page
const BROKEN = "aaaaaaaa-0000-4000-8000-000000000005"; // ListenBrainz gives it an impossible listener count
const ECHO = "aaaaaaaa-0000-4000-8000-000000000006"; // no official release on its first-release date
const AURORA = "bbbbbbbb-0000-4000-8000-000000000001";
const KIM = "bbbbbbbb-0000-4000-8000-000000000002";
const ALBUM = "cccccccc-0000-4000-8000-000000000001";
const BOOTLEG = "cccccccc-0000-4000-8000-000000000002";
const COMPILATION = "cccccccc-0000-4000-8000-000000000003";
const PROMO = "cccccccc-0000-4000-8000-000000000004";
const ART_TOP = "eeeeeeee-0000-4000-8000-000000000001";
const ART_FRESH = "eeeeeeee-0000-4000-8000-000000000002";
const ART_OLD = "eeeeeeee-0000-4000-8000-000000000003";
const ART_LOW = "eeeeeeee-0000-4000-8000-000000000004";
const ART_FAIL = "eeeeeeee-0000-4000-8000-000000000005";
const ART_AFTER = "eeeeeeee-0000-4000-8000-000000000006";

const credit = (name, id, joinphrase = "") => ({ name, joinphrase, artist: { id, name, "sort-name": name, disambiguation: "" } });
const release = (id, title, status, date) => ({ id, title, status, ...(date ? { date } : {}), country: "XW", disambiguation: "", quality: "normal" });
const link = (type, resource, { video = false, ended = false } = {}) => ({
  type, "target-type": "url", direction: "forward", attributes: video ? ["video"] : [], "attribute-values": {},
  begin: null, end: ended ? "2019-03-01" : null, ended, "source-credit": "", "target-credit": "", url: { id: randomUUID(), resource },
});
const recording = (id, title, credits, relations, releases = [], first = "2010-11-15") => ({
  id, title, length: 245_400, video: false, disambiguation: "", "first-release-date": first, "artist-credit": credits, releases, relations,
});
const youtube = (id) => [link("free streaming", `https://www.youtube.com/watch?v=${id}`, { video: true })];
const recordings = {
  [NL]: recording(NL, "Northern Lights", [credit("Aurora Vale", AURORA, " feat. "), credit("Kim Rho", KIM)], [
    link("free streaming", "https://www.youtube.com/watch?v=nlFree00001"),
    link("streaming", "https://youtu.be/nlPaidVid01", { video: true }),
    link("free streaming", "https://www.youtube.com/watch?v=nlOfficial1&feature=youtu.be", { video: true }),
    link("free streaming", "https://www.youtube.com/watch?v=nlEnded0001", { video: true, ended: true }),
    link("free streaming", "https://soundcloud.com/aurora-vale/northern-lights"),
    link("streaming", "https://music.youtube.com/watch?v=nlPaidAud01"),
  ], [
    // A later official compilation listed first: the album is the official release of the first-release date.
    release(COMPILATION, "Greatest Lights", "Official", "2015-03-01"),
    release(BOOTLEG, "Live at the Pier", "Bootleg", "2012-06-01"),
    release(ALBUM, "Polar Nights", "Official", "2010-11-15"),
  ]),
  // Both have a good link, so a lookup would accept them: their names must keep them from being looked up.
  [NL_COVER]: recording(NL_COVER, "Northern Lights", [credit("Cover Band", "bbbbbbbb-0000-4000-8000-000000000003")], youtube("coverBand01")),
  [NOBODY]: recording(NOBODY, "Nobody Knows", [credit("Pink Rivers", "bbbbbbbb-0000-4000-8000-000000000004")], youtube("nobodyMB001")),
  [FLAKY]: recording(FLAKY, "Unlucky Lookup Song", [credit("Unlucky Band", "bbbbbbbb-0000-4000-8000-000000000005")], youtube("unluckyLink")),
  [BROKEN]: recording(BROKEN, "Broken Count Song", [credit("Count Band", "bbbbbbbb-0000-4000-8000-000000000006")], youtube("brokenCount")),
  [ECHO]: recording(ECHO, "Daybreak", [credit("Echo Valley", "bbbbbbbb-0000-4000-8000-000000000007")], youtube("echoValley1"), [
    release(COMPILATION, "Echo Valley Collection", "Official", "2003-02-01"),
    release("cccccccc-0000-4000-8000-000000000005", "Undated Box", "Official"),
    release(PROMO, "Daybreak (Radio Edit)", "Promotion", "2001-05-01"),
  ], "2001-05-01"),
};
// GET /ws/2/recording/<mbid>?fmt=json&inc=url-rels+artist-credits+releases. A string is an HTML page with status 200.
const lookups = { ...recordings, [FLAKY]: "<html><body>502 Bad Gateway</body></html>" };
// GET /ws/2/recording?fmt=json&query=..., by the request's words; a number is an HTTP error; anything else finds nothing.
const hit = (id, score) => ({ ...recordings[id], relations: undefined, score });
const searches = {
  "aurora vale northern lights": [hit(NL_COVER, 100), hit(NL, 98)],
  "nobody knows this song": [hit(NOBODY, 100)],
  "unlucky lookup song": [hit(FLAKY, 100)],
  "server trouble song": 403,
  "broken count song": [hit(BROKEN, 100)],
  "echo valley daybreak": [hit(ECHO, 100)],
};
const listens = { [NL]: { total_listen_count: 98_765, total_user_count: 4321 }, [BROKEN]: { total_listen_count: 5, total_user_count: -1 } };
const musicbrainzReply = (value) => (typeof value === "number"
  ? Response.json({ error: "Forbidden", help: "For usage, please see: https://musicbrainz.org/development/mmd" }, { status: value })
  : typeof value === "string" ? new Response(value, { headers: { "Content-Type": "text/html" } }) : Response.json(value));

const searchResult = (videoId, title, channelTitle) => ({
  kind: "youtube#searchResult", etag: "fixture", id: { kind: "youtube#video", videoId },
  snippet: { publishedAt: "2024-05-01T00:00:00Z", channelId: "UCfixture000000000000000", title, description: "", thumbnails: {}, channelTitle, liveBroadcastContent: "none", publishTime: "2024-05-01T00:00:00Z" },
});
// search.list by q. The first "Hidden Track" result has 3 of the 4 words (0.75): not accepted.
const youtubeSearches = {
  "Obscure Band Hidden Track": [searchResult("hiddenCover", "Hidden Track (Official Video)", "Obscure Records"), searchResult("hiddenTrack", "Hidden Track &amp; Reprise", "Obscure Band - Topic")],
  "Nobody Knows This Song": [searchResult("nobodyKnows", "Nobody Knows This", "Random Channel")],
  "Day Long Stream": [searchResult("dayLongLive", "Day Long Stream", "Stream Channel")],
};
const video = (title, channelTitle, duration, { embeddable = true, categoryId = "10" } = {}) => ({
  snippet: { publishedAt: "2024-05-01T00:00:00Z", channelId: "UCfixture000000000000000", title, channelTitle, categoryId },
  contentDetails: { duration, dimension: "2d", definition: "hd", caption: "false", licensedContent: true },
  status: { uploadStatus: "processed", privacyStatus: "public", license: "youtube", embeddable, publicStatsViewable: true, madeForKids: false },
});
// videos.list by id; a missing id is a deleted or private video.
const videos = {
  hiddenTrack: video("Hidden Track &amp; Reprise", "Obscure Band - Topic", "PT3M25S"),
  dayLongLive: video("Day Long Stream", "Stream Channel", "P1DT1H"),
  refreshMe01: video("New Title &amp; More", "Fresh Artist - Topic", "PT4M1S"),
  notEmbed001: video("Blocked Elsewhere", "Some Label", "PT3M", { embeddable: false }),
  freshSong01: video("Fresh Song", "Some Label", "PT2M"),
  // Library songs the catalog lacks (libGone0001 is missing: deleted or private).
  libMusic001: video("Library Song &amp; Friends", "LibArtistVEVO", "PT3M30S"),
  libSpeech01: video("My Day Vlog", "Vlogger", "PT10M", { categoryId: "22" }),
  libNoEmbed1: video("Blocked Music", "Some Label", "PT3M", { embeddable: false }),
  libKnown001: video("Known Song", "Some Label", "PT3M"),
  libLater001: video("Later Song", "Some Label", "PT3M"),
};
const quotaMessage = "The request cannot be completed because you have exceeded your <a href=\"/youtube/v3/getting-started#quota\">quota</a>.";
const quotaError = { error: { code: 403, message: quotaMessage, errors: [{ message: quotaMessage, domain: "youtube.quota", reason: "quotaExceeded" }] } };

// labs.api.listenbrainz.org/similar-artists/json by artist_mbids: rows as listenbrainz.org serves them; a number is an HTTP error.
const similarMbid = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, "0")}`;
const similarRow = (n, score, reference) => ({ artist_mbid: similarMbid(n), name: `Similar ${n}`, comment: "", type: "Group", gender: null, score, reference_mbid: reference });
const similarArtists = {
  // 60 rows, weakest first, plus the artist itself and a row without an MBID: the 50 strongest in the catalog are kept.
  [ART_TOP]: [...Array.from({ length: 60 }, (_, i) => similarRow(i + 1, 1001 + i, ART_TOP)), { ...similarRow(0, 5000, ART_TOP), artist_mbid: ART_TOP }, { ...similarRow(0, 4000, ART_TOP), artist_mbid: null }],
  [ART_OLD]: [],
  [ART_FAIL]: 400,
};

function answer(url, init) {
  const params = url.searchParams;
  if (url.hostname === "musicbrainz.org" && params.get("fmt") === "json" && new Headers(init.headers).get("user-agent")) {
    const terms = url.pathname === "/ws/2/recording" && /^recording:\((.+)\) OR artist:\(\1\)$/.exec(params.get("query") || "")?.[1];
    if (terms) {
      const found = searches[terms] ?? [];
      return Array.isArray(found) ? Response.json({ created: new Date().toISOString(), count: found.length, offset: 0, recordings: found }) : musicbrainzReply(found);
    }
    const found = url.pathname.startsWith("/ws/2/recording/") && lookups[url.pathname.slice("/ws/2/recording/".length)];
    if (found && (params.get("inc") || "").includes("url-rels")) return musicbrainzReply(found);
  }
  if (url.href === "https://api.listenbrainz.org/1/popularity/recording" && init.method === "POST") {
    return Response.json(JSON.parse(init.body).recording_mbids.map((mbid) => ({ recording_mbid: mbid, total_listen_count: null, total_user_count: null, ...listens[mbid] })));
  }
  if (url.origin + url.pathname === "https://labs.api.listenbrainz.org/similar-artists/json" && params.get("algorithm") === SITE_ALGORITHM) {
    const rows = similarArtists[params.get("artist_mbids")];
    if (typeof rows === "number") return Response.json({ code: rows, error: "Invalid input" }, { status: rows });
    if (rows) return Response.json(rows);
  }
  if (url.hostname === "www.googleapis.com" && params.get("key") === YOUTUBE_KEY && params.get("part")) {
    if (process.env.FIXTURE_QUOTA_SPENT) return Response.json(quotaError, { status: 403 });
    if (url.pathname === "/youtube/v3/search") {
      const items = youtubeSearches[params.get("q")] || [];
      return Response.json({ kind: "youtube#searchListResponse", etag: "fixture", regionCode: "US", pageInfo: { totalResults: items.length, resultsPerPage: 5 }, items });
    }
    if (url.pathname === "/youtube/v3/videos") {
      const parts = params.get("part").split(",");
      const items = (params.get("id") || "").split(",").filter((id) => videos[id])
        .map((id) => ({ kind: "youtube#video", etag: "fixture", id, ...Object.fromEntries(parts.map((part) => [part, videos[id][part]])) }));
      return Response.json({ kind: "youtube#videoListResponse", etag: "fixture", items, pageInfo: { totalResults: items.length, resultsPerPage: items.length } });
    }
  }
  return null;
}

if (process.env.CATALOG_REQUESTS_FIXTURES === "1") {
  // Preload mode, inside the job's process.
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input?.url ?? input));
    process.stderr.write(`${TAG}${JSON.stringify({ at: Date.now(), href: url.href })}\n`);
    let response = null;
    try {
      response = answer(url, init);
    } catch (error) {
      process.stderr.write(`${error.stack}\n`);
    }
    if (response) return response;
    // The job swallows fetch errors and retries, so an unexpected request ends it instead.
    process.stderr.write(`Unexpected request from the catalog requests job: ${init.method || "GET"} ${url.href}\n`);
    process.exit(97);
  };
} else {
  const uri = process.env.HAYKASA_TEST_MONGO_URI;
  assert.ok(uri, "Set HAYKASA_TEST_MONGO_URI explicitly to a disposable loopback MongoDB.");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname), "Catalog request regressions are restricted to loopback.");
  const dbName = `haykasa_catalog_requests_${randomUUID().replaceAll("-", "")}`;
  const JOB = fileURLToPath(new URL("./catalog/requests.mjs", import.meta.url));
  const MB_SEARCH = "musicbrainz.org/ws/2/recording";
  const LISTENBRAINZ = "api.listenbrainz.org/1/popularity/recording";
  const LB_SIMILAR = "labs.api.listenbrainz.org/similar-artists/json";
  const YT_SEARCH = "www.googleapis.com/youtube/v3/search";
  const YT_VIDEOS = "www.googleapis.com/youtube/v3/videos";
  const route = (url) => url.hostname + url.pathname;
  const state = (request) => [request?.status, request?.songId];
  const counts = (some) => ({ refreshed: 0, removed: 0, deletedRequests: 0, added: 0, notFound: 0, waiting: 0, errors: 0, library: 0, similar: 0, ...some });
  const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);
  const recent = (date) => date instanceof Date && Date.now() - date < 60_000;
  const alice = new mongoose.Types.ObjectId();
  const bob = new mongoose.Types.ObjectId();
  let connection, Songs, Requests, Artists, Misses;
  let clock = Date.now() - 86_400_000;

  // Requests as the route saves them (queryKey lower-cased), each a minute newer than the last, all in the past day.
  const ask = (query, user = alice, extra = {}) => Requests.create({ query, queryKey: query.toLowerCase(), user, createdAt: new Date((clock += 60_000)), ...extra });
  const requestFor = (query) => Requests.findOne({ query }).lean();

  const execFileAsync = promisify(execFile);
  async function runJob(extra = {}) {
    const env = { ...process.env, MONGODB_URL: uri, DB_NAME: dbName, CATALOG_REQUESTS_FIXTURES: "1", ...extra };
    // Only this test's settings reach the job, and the job must not report to this test runner.
    for (const key of ["NODE_TEST_CONTEXT", "YOUTUBE_API_KEY", "CATALOG_YOUTUBE_SEARCHES", "CATALOG_SIMILAR_ARTISTS", "CATALOG_LIBRARY_IMPORTS", "FIXTURE_QUOTA_SPENT"]) if (!(key in extra)) delete env[key];
    const { stdout, stderr } = await execFileAsync(process.execPath, ["--import", import.meta.url, JOB], { env, timeout: 60_000 });
    const calls = stderr.split("\n").filter((line) => line.startsWith(TAG)).map((line) => JSON.parse(line.slice(TAG.length)));
    for (const host of ["musicbrainz.org", "labs.api.listenbrainz.org"]) {
      const times = calls.filter((call) => new URL(call.href).hostname === host).map((call) => call.at);
      for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 1000, `${host} calls only ${times[i] - times[i - 1]} ms apart`);
    }
    return { calls: calls.map((call) => new URL(call.href)), report: JSON.parse(stdout.slice(stdout.lastIndexOf("{"))) };
  }

  // YouTube-API songs on both sides of the 25-day line and past 29 days, one open-data song, and a request for one.
  async function seedDueSongs() {
    await Songs.create([
      { _id: "refreshMe01", title: "Old Title", artists: [{ name: "Old Channel" }], durationSec: 100, source: "youtube-api", fetchedAt: daysAgo(26) },
      { _id: "goneVideo01", title: "Gone", source: "youtube-api", fetchedAt: daysAgo(40) },
      { _id: "notEmbed001", title: "Not embeddable", source: "youtube-api", fetchedAt: daysAgo(26) },
      { _id: "freshSong01", title: "Fresh", source: "youtube-api", fetchedAt: daysAgo(24) },
      { _id: "mbOldSong01", title: "Open data", mbid: NL, source: "musicbrainz", fetchedAt: daysAgo(100) },
    ]);
    await ask("Gone Song", bob, { status: "added", songId: "goneVideo01" });
    return Songs.find({ _id: { $in: ["freshSong01", "mbOldSong01"] } }).sort({ _id: 1 }).lean();
  }

  before(async () => {
    connection = await mongoose.createConnection(uri, { dbName }).asPromise();
    Songs = connection.model("CatalogSongRequestsCheck", CatalogSong.schema, "catalogSongs");
    Requests = connection.model("SongRequestRequestsCheck", SongRequest.schema, "songRequests");
    Artists = connection.model("CatalogArtistRequestsCheck", CatalogArtist.schema, "catalogArtists");
    Misses = connection.model("CatalogMissRequestsCheck", CatalogMiss.schema, "catalogMisses");
    await Promise.all([Songs.init(), Requests.init(), Artists.init(), Misses.init()]);
  });
  beforeEach(async () => {
    await Promise.all([Songs.deleteMany({}), Requests.deleteMany({}), Artists.deleteMany({}), Misses.deleteMany({})]);
  });
  // Library songs queued by /api/youtube-videos, oldest first.
  const queueMisses = (ids) => Misses.create(ids.map((_id, i) => ({ _id, firstSeenAt: daysAgo(10 - i), lastSeenAt: daysAgo(1) })));
  const queued = async () => (await Misses.find().sort({ firstSeenAt: 1 }).lean()).map((miss) => miss._id);
  after(async () => {
    await connection?.db.dropDatabase();
    await connection?.close();
  });

  test("a MusicBrainz hit becomes a catalog song (best link first, others as alternates), one lookup for two users", async () => {
    await ask("Aurora Vale Northern Lights", alice);
    await ask("Aurora Vale Northern Lights", bob);
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${NL}`, LISTENBRAINZ], "the cover's name doesn't match, so only the song is looked up; no YouTube");
    assert.deepEqual(report, counts({ added: 2 }));
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1);
    const { _id, alternates, mbid, title, artists, album, durationSec, isVideo, popularity, source, broken, requested, fetchedAt } = songs[0];
    assert.equal(_id, "nlOfficial1", "free streaming tagged video is the best link");
    assert.deepEqual(alternates, ["nlFree00001", "nlPaidVid01", "nlPaidAud01"], "ended and non-YouTube links are skipped");
    assert.deepEqual({ mbid, title, artists, album, durationSec, isVideo, popularity, source, broken, requested }, {
      mbid: NL, title: "Northern Lights", artists: [{ name: "Aurora Vale", mbid: AURORA }, { name: "Kim Rho", mbid: KIM }],
      album: { title: "Polar Nights", mbid: ALBUM, year: 2010 }, durationSec: 245, isVideo: false, popularity: 4321, source: "musicbrainz", broken: false, requested: true,
    });
    assert.ok(recent(fetchedAt));
    assert.deepEqual((await Requests.find().lean()).map(state), [["added", "nlOfficial1"], ["added", "nlOfficial1"]]);
  });

  test("a request for a song already in the catalog links to it and marks it requested, without ListenBrainz or new data", async () => {
    await Songs.create({ _id: "avExisting1", title: "Northern Lights", artists: [{ name: "Aurora Vale", mbid: AURORA }], alternates: ["nlPaidVid01"], popularity: 7, source: "musicbrainz", fetchedAt: daysAgo(3) });
    const [existing] = await Songs.find().lean();
    await ask("Aurora Vale Northern Lights");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${NL}`]);
    assert.deepEqual(report, counts({ added: 1 }));
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1, "no new song");
    assert.equal(songs[0].requested, true);
    assert.deepEqual({ ...songs[0], requested: null, updatedAt: null }, { ...existing, requested: null, updatedAt: null }, "only the requested mark changes");
    assert.deepEqual(state(await requestFor("Aurora Vale Northern Lights")), ["added", "avExisting1"]);
  });

  test("no MusicBrainz hit: the official YouTube search adds a youtube-api song, at most CATALOG_YOUTUBE_SEARCHES a night", async () => {
    await ask("Obscure Band Hidden Track");
    await ask("Another Missing Song");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_YOUTUBE_SEARCHES: "1" });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH, YT_VIDEOS, MB_SEARCH], "the second request finds the night's one search used");
    assert.equal(calls[1].searchParams.get("q"), "Obscure Band Hidden Track");
    assert.deepEqual(report, counts({ added: 1, waiting: 1 }));
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1, "the 3-of-4-words video before it is not taken");
    const { _id, title, artists, durationSec, isVideo, popularity, source, alternates, requested, fetchedAt } = songs[0];
    assert.deepEqual({ _id, title, artists, durationSec, isVideo, popularity, source, alternates, requested }, {
      _id: "hiddenTrack", title: "Hidden Track & Reprise", artists: [{ name: "Obscure Band" }], durationSec: 205, isVideo: true, popularity: 0, source: "youtube-api", alternates: [], requested: true,
    });
    assert.ok(recent(fetchedAt));
    assert.deepEqual(state(await requestFor("Obscure Band Hidden Track")), ["added", "hiddenTrack"]);
    assert.deepEqual(state(await requestFor("Another Missing Song")), ["open", undefined]);
  });

  test("a MusicBrainz recording or YouTube video sharing under 80% of the request's words is not accepted", async () => {
    await ask("Nobody Knows This Song");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH], "the 2-of-4 recording is never looked up, the 3-of-4 video never fetched");
    assert.deepEqual(report, counts({ notFound: 1 }));
    assert.equal(await Songs.countDocuments(), 0);
    assert.deepEqual(state(await requestFor("Nobody Knows This Song")), ["not-found", undefined]);
  });

  test("without a YouTube key, requests MusicBrainz can't answer are not-found and YouTube-API songs past 25 days are removed", async () => {
    const untouched = await seedDueSongs();
    await ask("Obscure Band Hidden Track");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), [MB_SEARCH], "no YouTube call without a key");
    assert.deepEqual(report, counts({ removed: 3, notFound: 1 }));
    assert.deepEqual(state(await requestFor("Obscure Band Hidden Track")), ["not-found", undefined]);
    assert.deepEqual(state(await requestFor("Gone Song")), ["not-found", undefined]);
    assert.deepEqual(await Songs.find().sort({ _id: 1 }).lean(), untouched, "songs under 25 days and open-data songs are untouched");
  });

  test("a 403 quota error stops the night's YouTube searches; its request and later ones stay open", async () => {
    await ask("Quota Song One");
    await ask("Quota Song Two");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_YOUTUBE_SEARCHES: "5", FIXTURE_QUOTA_SPENT: "1" });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH, MB_SEARCH], "one search, not retried, none after it");
    assert.deepEqual(report, counts({ waiting: 2 }));
    assert.equal(await Songs.countDocuments(), 0);
    assert.deepEqual(state(await requestFor("Quota Song One")), ["open", undefined]);
    assert.deepEqual(state(await requestFor("Quota Song Two")), ["open", undefined]);
  });

  test("YouTube-API songs past 25 days are refreshed or removed (their requests not-found); newer and open-data songs are untouched", async () => {
    const untouched = await seedDueSongs();
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [YT_VIDEOS]);
    assert.equal(calls[0].searchParams.get("part"), "snippet,contentDetails,status");
    assert.deepEqual(calls[0].searchParams.get("id").split(",").sort(), ["goneVideo01", "notEmbed001", "refreshMe01"]);
    assert.deepEqual(report, counts({ refreshed: 1, removed: 2 }));
    const { title, artists, durationSec, source, fetchedAt } = await Songs.findById("refreshMe01").lean();
    assert.deepEqual({ title, artists, durationSec, source }, { title: "New Title & More", artists: [{ name: "Fresh Artist" }], durationSec: 241, source: "youtube-api" });
    assert.ok(recent(fetchedAt));
    assert.deepEqual(await Songs.find({ _id: { $ne: "refreshMe01" } }).sort({ _id: 1 }).lean(), untouched, "the deleted and the non-embeddable video are removed");
    assert.deepEqual(state(await requestFor("Gone Song")), ["not-found", undefined]);
  });

  test("a failed MusicBrainz lookup or search leaves requests open, never falls back to YouTube, and a failed search ends the night's requests", async () => {
    await ask("Unlucky Lookup Song");
    await ask("Server Trouble Song");
    await ask("Never Reached Song");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${FLAKY}`, MB_SEARCH], "no YouTube search for either");
    assert.deepEqual(report, counts({ waiting: 2 }));
    for (const query of ["Unlucky Lookup Song", "Server Trouble Song"]) {
      const request = await requestFor(query);
      assert.deepEqual(state(request), ["open", undefined], query);
      assert.ok(recent(request.triedAt), query);
    }
    const unreached = await requestFor("Never Reached Song");
    assert.deepEqual([...state(unreached), unreached.triedAt], ["open", undefined, undefined], "not tried, so first in line tomorrow");
  });

  test("one user's requests use at most 3 YouTube searches a night; another user's still get theirs", async () => {
    for (const query of ["Missing One", "Missing Two", "Missing Three", "Missing Four"]) await ask(query, alice);
    await ask("Missing Five", bob);
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH, MB_SEARCH, YT_SEARCH, MB_SEARCH, YT_SEARCH, MB_SEARCH, MB_SEARCH, YT_SEARCH]);
    assert.deepEqual(calls.filter((url) => route(url) === YT_SEARCH).map((url) => url.searchParams.get("q")), ["Missing One", "Missing Two", "Missing Three", "Missing Five"]);
    assert.deepEqual(report, counts({ notFound: 4, waiting: 1 }));
    assert.deepEqual(state(await requestFor("Missing Four")), ["open", undefined]);
  });

  test("CATALOG_YOUTUBE_SEARCHES=0, CATALOG_LIBRARY_IMPORTS=0 and CATALOG_SIMILAR_ARTISTS=0 mean none", async () => {
    await Artists.create({ _id: ART_TOP, name: "Top Artist", popularity: 100 });
    await queueMisses(["libMusic001"]);
    await ask("Obscure Band Hidden Track");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_YOUTUBE_SEARCHES: "0", CATALOG_LIBRARY_IMPORTS: "0", CATALOG_SIMILAR_ARTISTS: "0" });
    assert.deepEqual(calls.map(route), [MB_SEARCH]);
    assert.deepEqual(report, counts({ waiting: 1 }));
    assert.deepEqual(state(await requestFor("Obscure Band Hidden Track")), ["open", undefined]);
    assert.deepEqual(await queued(), ["libMusic001"]);
    assert.equal((await Artists.findById(ART_TOP).lean()).similarAt, undefined);
  });

  test("a bad record fails only its own request, and a video longer than a day is saved without a length", async () => {
    await ask("Broken Count Song");
    await ask("Day Long Stream");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${BROKEN}`, LISTENBRAINZ, MB_SEARCH, YT_SEARCH, YT_VIDEOS]);
    assert.deepEqual(report, counts({ added: 1, errors: 1 }));
    const broken = await requestFor("Broken Count Song");
    assert.deepEqual([...state(broken), broken.triedAt], ["open", undefined, undefined], "a listener count of -1 fails validation; tried again tomorrow");
    const songs = await Songs.find().lean();
    assert.deepEqual(songs.map((song) => [song._id, song.durationSec]), [["dayLongLive", undefined]], "P1DT1H is over the 24-hour schema limit");
    assert.deepEqual(state(await requestFor("Day Long Stream")), ["added", "dayLongLive"]);
  });

  test("a MusicBrainz hit on a youtube-api song turns it into an open-data song, so the 30-day refresh leaves it", async () => {
    await Songs.create({ _id: "nlFree00001", title: "Northern Lights (Official Audio)", artists: [{ name: "Aurora Vale" }], durationSec: 999, isVideo: true, source: "youtube-api", fetchedAt: daysAgo(10) });
    await ask("Aurora Vale Northern Lights");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${NL}`, LISTENBRAINZ]);
    assert.deepEqual(report, counts({ added: 1 }));
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1, "the same song, under the video ID libraries already store");
    const { _id, alternates, mbid, title, artists, album, durationSec, isVideo, popularity, source, requested } = songs[0];
    assert.deepEqual({ _id, alternates, mbid, title, artists, album, durationSec, isVideo, popularity, source, requested }, {
      _id: "nlFree00001", alternates: ["nlOfficial1", "nlPaidVid01", "nlPaidAud01"], mbid: NL, title: "Northern Lights",
      artists: [{ name: "Aurora Vale", mbid: AURORA }, { name: "Kim Rho", mbid: KIM }], album: { title: "Polar Nights", mbid: ALBUM, year: 2010 },
      durationSec: 245, isVideo: false, popularity: 4321, source: "musicbrainz", requested: true,
    });
    assert.deepEqual(state(await requestFor("Aurora Vale Northern Lights")), ["added", "nlFree00001"]);
  });

  test("requests tried in the last 7 days are skipped so newer ones are reached; without an official first release the album is the earliest", async () => {
    const skippedAt = daysAgo(2);
    await ask("Skipped Song", alice, { triedAt: skippedAt });
    await ask("Echo Valley Daybreak", alice, { triedAt: daysAgo(8) });
    await ask("Fresh Missing Song");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${ECHO}`, LISTENBRAINZ, MB_SEARCH]);
    assert.match(calls[0].searchParams.get("query"), /echo valley daybreak/);
    assert.match(calls[3].searchParams.get("query"), /fresh missing song/);
    assert.deepEqual(report, counts({ added: 1, notFound: 1 }));
    const skipped = await requestFor("Skipped Song");
    assert.deepEqual([...state(skipped), skipped.triedAt.getTime()], ["open", undefined, skippedAt.getTime()]);
    for (const [query, expected] of [["Echo Valley Daybreak", ["added", "echoValley1"]], ["Fresh Missing Song", ["not-found", undefined]]]) {
      const request = await requestFor(query);
      assert.deepEqual(state(request), expected, query);
      assert.ok(recent(request.triedAt), query);
    }
    assert.deepEqual((await Songs.findById("echoValley1").lean()).album, { title: "Daybreak (Radio Edit)", mbid: PROMO, year: 2001 });
  });

  test("when YouTube and ListenBrainz fail, YouTube-API songs past 29 days still go; library imports and similar artists stop for the night", async () => {
    await seedDueSongs();
    const kept = await Songs.find({ _id: { $ne: "goneVideo01" } }).sort({ _id: 1 }).lean();
    await Artists.create([{ _id: ART_FAIL, name: "Fail Artist", popularity: 70 }, { _id: ART_AFTER, name: "After Artist", popularity: 60 }]);
    await queueMisses(["libMusic001"]);
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, FIXTURE_QUOTA_SPENT: "1" });
    assert.deepEqual(calls.map(route), [YT_VIDEOS, YT_VIDEOS, LB_SIMILAR], "refresh, library import, similar artists");
    assert.equal(calls[1].searchParams.get("id"), "libMusic001");
    assert.equal(calls[2].searchParams.get("artist_mbids"), ART_FAIL);
    assert.deepEqual(await queued(), ["libMusic001"], "kept for tomorrow");
    assert.deepEqual(report, counts({ removed: 1 }));
    assert.deepEqual(await Songs.find().sort({ _id: 1 }).lean(), kept, "the 40-day song goes; 25-29 days wait for a refresh tomorrow");
    assert.deepEqual(state(await requestFor("Gone Song")), ["not-found", undefined]);
    assert.deepEqual((await Artists.find().lean()).map((artist) => artist.similarAt), [undefined, undefined]);
  });

  test("similar artists: the most popular never filled or 30-day-old artists, the 50 strongest catalog artists, at most CATALOG_SIMILAR_ARTISTS", async () => {
    await Artists.create([
      { _id: ART_TOP, name: "Top Artist", popularity: 100 },
      { _id: ART_FRESH, name: "Fresh Artist", popularity: 90, similar: [ART_LOW], similarAt: daysAgo(5) },
      { _id: ART_OLD, name: "Old Artist", popularity: 80, similar: [ART_TOP], similarAt: daysAgo(40) },
      { _id: ART_LOW, name: "Low Artist", popularity: 10 },
    ]);
    const untouched = await Artists.find({ _id: { $in: [ART_FRESH, ART_LOW] } }).sort({ _id: 1 }).lean();
    // The catalog has 57 of the 60 (popularity 0, so tonight's limit of 2 never reaches them).
    const notInCatalog = [50, 55, 60];
    await Artists.create(Array.from({ length: 60 }, (_, i) => i + 1).filter((n) => !notInCatalog.includes(n)).map((n) => ({ _id: similarMbid(n), name: `Similar ${n}` })));
    const { calls, report } = await runJob({ CATALOG_SIMILAR_ARTISTS: "2" });
    assert.deepEqual(calls.map(route), [LB_SIMILAR, LB_SIMILAR]);
    assert.deepEqual(calls.map((url) => url.searchParams.get("artist_mbids")), [ART_TOP, ART_OLD]);
    assert.deepEqual(report, counts({ similar: 2 }));
    const top = await Artists.findById(ART_TOP).lean();
    const expected = Array.from({ length: 60 }, (_, i) => 60 - i).filter((n) => !notInCatalog.includes(n)).slice(0, 50).map(similarMbid);
    assert.deepEqual(top.similar, expected, "strongest first, only catalog artists; itself and rows without an MBID dropped");
    assert.ok(recent(top.similarAt));
    const old = await Artists.findById(ART_OLD).lean();
    assert.deepEqual(old.similar, []);
    assert.ok(recent(old.similarAt));
    assert.deepEqual(await Artists.find({ _id: { $in: [ART_FRESH, ART_LOW] } }).sort({ _id: 1 }).lean(), untouched, "filled 5 days ago, or past tonight's limit");
  });

  test("answered requests are deleted 30 days after their answer; open and newer ones stay", async () => {
    await ask("Old Added", alice, { status: "added", songId: "nlOfficial1" });
    await ask("Old Not Found", alice, { status: "not-found" });
    await ask("Recent Added", alice, { status: "added", songId: "nlOfficial1" });
    await ask("Old Open", alice, { triedAt: daysAgo(2) });
    const answeredAt = { "Old Added": 31, "Old Not Found": 31, "Recent Added": 29, "Old Open": 40 };
    for (const [query, days] of Object.entries(answeredAt)) await Requests.collection.updateOne({ query }, { $set: { updatedAt: daysAgo(days) } });
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), []);
    assert.deepEqual(report, counts({ deletedRequests: 2 }));
    assert.deepEqual((await Requests.find().sort({ query: 1 }).lean()).map((request) => request.query), ["Old Open", "Recent Added"]);
  });

  test("library songs the catalog lacks: embeddable music videos become youtube-api songs; the rest leave the queue", async () => {
    await Songs.create({ _id: "avExisting1", title: "Northern Lights", alternates: ["libKnown001"], source: "musicbrainz", fetchedAt: daysAgo(3) });
    await queueMisses(["libKnown001", "libMusic001", "libSpeech01", "libNoEmbed1", "libGone0001", "libLater001"]);
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_LIBRARY_IMPORTS: "5" });
    assert.deepEqual(calls.map(route), [YT_VIDEOS]);
    assert.equal(calls[0].searchParams.get("part"), "snippet,contentDetails,status");
    assert.deepEqual(calls[0].searchParams.get("id").split(","), ["libMusic001", "libSpeech01", "libNoEmbed1", "libGone0001"],
      "oldest first; the one already in the catalog is not asked for, the 6th is past tonight's limit of 5");
    assert.deepEqual(report, counts({ library: 1 }));
    const { _id, title, artists, durationSec, isVideo, popularity, source, broken, alternates, fetchedAt } = await Songs.findById("libMusic001").lean();
    assert.deepEqual({ _id, title, artists, durationSec, isVideo, popularity, source, broken, alternates }, {
      _id: "libMusic001", title: "Library Song & Friends", artists: [{ name: "LibArtist" }], durationSec: 210, isVideo: true, popularity: 0, source: "youtube-api", broken: false, alternates: [],
    });
    assert.ok(recent(fetchedAt), "so the 25/29-day refresh covers it");
    assert.deepEqual((await Songs.find().sort({ _id: 1 }).lean()).map((song) => song._id), ["avExisting1", "libMusic001"], "non-music, non-embeddable and gone videos are not added");
    assert.deepEqual(await queued(), ["libLater001"]);
  });

  test("without a YouTube key, library songs already in the catalog leave the queue and the rest wait", async () => {
    await Songs.create({ _id: "avExisting1", title: "Northern Lights", alternates: ["libKnown001"], source: "musicbrainz", fetchedAt: daysAgo(3) });
    await queueMisses(["libKnown001", "avExisting1", "libMusic001"]);
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), []);
    assert.deepEqual(report, counts());
    assert.deepEqual(await queued(), ["libMusic001"]);
  });
}
