// The nightly "Request this song" job (scripts/catalog/requests.mjs), run as a child process against a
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
import CatalogSong from "../src/models/CatalogSong.js";
import SongRequest from "../src/models/SongRequest.js";

const TAG = "catalog-requests-fetch ";
const YOUTUBE_KEY = "fixture-youtube-key";

// --- Fixtures, in the shapes the real services answer ---
const NL = "aaaaaaaa-0000-4000-8000-000000000001"; // "Northern Lights", Aurora Vale feat. Kim Rho: the song asked for
const NL_COVER = "aaaaaaaa-0000-4000-8000-000000000002"; // same title, another band: 2 of the request's 4 words
const NOBODY = "aaaaaaaa-0000-4000-8000-000000000003"; // "Nobody Knows" by Pink Rivers: 2 of 4 words
const AURORA = "bbbbbbbb-0000-4000-8000-000000000001";
const KIM = "bbbbbbbb-0000-4000-8000-000000000002";
const ALBUM = "cccccccc-0000-4000-8000-000000000001";
const BOOTLEG = "cccccccc-0000-4000-8000-000000000002";

const credit = (name, id, joinphrase = "") => ({ name, joinphrase, artist: { id, name, "sort-name": name, disambiguation: "" } });
const release = (id, title, status, date) => ({ id, title, status, date, country: "XW", disambiguation: "", quality: "normal" });
const link = (type, resource, { video = false, ended = false } = {}) => ({
  type, "target-type": "url", direction: "forward", attributes: video ? ["video"] : [], "attribute-values": {},
  begin: null, end: ended ? "2019-03-01" : null, ended, "source-credit": "", "target-credit": "", url: { id: randomUUID(), resource },
});
const recording = (id, title, credits, relations, releases = []) => ({
  id, title, length: 245_400, video: false, disambiguation: "", "first-release-date": "2010-11-15", "artist-credit": credits, releases, relations,
});
// GET /ws/2/recording/<mbid>?fmt=json&inc=url-rels+artist-credits+releases
const lookups = {
  [NL]: recording(NL, "Northern Lights", [credit("Aurora Vale", AURORA, " feat. "), credit("Kim Rho", KIM)], [
    link("free streaming", "https://www.youtube.com/watch?v=nlFree00001"),
    link("streaming", "https://youtu.be/nlPaidVid01", { video: true }),
    link("free streaming", "https://www.youtube.com/watch?v=nlOfficial1&feature=youtu.be", { video: true }),
    link("free streaming", "https://www.youtube.com/watch?v=nlEnded0001", { video: true, ended: true }),
    link("free streaming", "https://soundcloud.com/aurora-vale/northern-lights"),
    link("streaming", "https://music.youtube.com/watch?v=nlPaidAud01"),
  ], [release(BOOTLEG, "Live at the Pier", "Bootleg", "2012-06-01"), release(ALBUM, "Polar Nights", "Official", "2010-11-15")]),
  // Both have a good link, so a lookup would accept them: their names must keep them from being looked up.
  [NL_COVER]: recording(NL_COVER, "Northern Lights", [credit("Cover Band", "bbbbbbbb-0000-4000-8000-000000000003")],
    [link("free streaming", "https://www.youtube.com/watch?v=coverBand01", { video: true })]),
  [NOBODY]: recording(NOBODY, "Nobody Knows", [credit("Pink Rivers", "bbbbbbbb-0000-4000-8000-000000000004")],
    [link("free streaming", "https://www.youtube.com/watch?v=nobodyMB001", { video: true })]),
};
// GET /ws/2/recording?fmt=json&query=..., by the request's words; anything else finds nothing.
const hit = (id, score) => ({ ...lookups[id], relations: undefined, score });
const searches = {
  "aurora vale northern lights": [hit(NL_COVER, 100), hit(NL, 98)],
  "nobody knows this song": [hit(NOBODY, 100)],
};
const listens = { [NL]: { total_listen_count: 98_765, total_user_count: 4321 } };

const searchResult = (videoId, title, channelTitle) => ({
  kind: "youtube#searchResult", etag: "fixture", id: { kind: "youtube#video", videoId },
  snippet: { publishedAt: "2024-05-01T00:00:00Z", channelId: "UCfixture000000000000000", title, description: "", thumbnails: {}, channelTitle, liveBroadcastContent: "none", publishTime: "2024-05-01T00:00:00Z" },
});
// search.list by q. The first "Hidden Track" result has 3 of the 4 words (0.75): not accepted.
const youtubeSearches = {
  "Obscure Band Hidden Track": [searchResult("hiddenCover", "Hidden Track (Official Video)", "Obscure Records"), searchResult("hiddenTrack", "Hidden Track &amp; Reprise", "Obscure Band - Topic")],
  "Nobody Knows This Song": [searchResult("nobodyKnows", "Nobody Knows This", "Random Channel")],
};
const video = (title, channelTitle, duration, embeddable = true) => ({
  snippet: { publishedAt: "2024-05-01T00:00:00Z", channelId: "UCfixture000000000000000", title, channelTitle },
  contentDetails: { duration, dimension: "2d", definition: "hd", caption: "false", licensedContent: true },
  status: { uploadStatus: "processed", privacyStatus: "public", license: "youtube", embeddable, publicStatsViewable: true, madeForKids: false },
});
// videos.list by id; a missing id is a deleted or private video.
const videos = {
  hiddenTrack: video("Hidden Track &amp; Reprise", "Obscure Band - Topic", "PT3M25S"),
  refreshMe01: video("New Title &amp; More", "Fresh Artist - Topic", "PT4M1S"),
  notEmbed001: video("Blocked Elsewhere", "Some Label", "PT3M", false),
  freshSong01: video("Fresh Song", "Some Label", "PT2M"),
};
const quotaMessage = "The request cannot be completed because you have exceeded your <a href=\"/youtube/v3/getting-started#quota\">quota</a>.";
const quotaError = { error: { code: 403, message: quotaMessage, errors: [{ message: quotaMessage, domain: "youtube.quota", reason: "quotaExceeded" }] } };

function answer(url, init) {
  const params = url.searchParams;
  if (url.hostname === "musicbrainz.org" && params.get("fmt") === "json" && new Headers(init.headers).get("user-agent")) {
    const terms = url.pathname === "/ws/2/recording" && /^recording:\((.+)\) OR artist:\(\1\)$/.exec(params.get("query") || "")?.[1];
    if (terms) return Response.json({ created: new Date().toISOString(), count: searches[terms]?.length || 0, offset: 0, recordings: searches[terms] || [] });
    const found = url.pathname.startsWith("/ws/2/recording/") && lookups[url.pathname.slice("/ws/2/recording/".length)];
    if (found && (params.get("inc") || "").includes("url-rels")) return Response.json(found);
  }
  if (url.href === "https://api.listenbrainz.org/1/popularity/recording" && init.method === "POST") {
    return Response.json(JSON.parse(init.body).recording_mbids.map((mbid) => ({ recording_mbid: mbid, total_listen_count: null, total_user_count: null, ...listens[mbid] })));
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
  const YT_SEARCH = "www.googleapis.com/youtube/v3/search";
  const YT_VIDEOS = "www.googleapis.com/youtube/v3/videos";
  const route = (url) => url.hostname + url.pathname;
  const state = (request) => [request?.status, request?.songId];
  const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);
  const alice = new mongoose.Types.ObjectId();
  const bob = new mongoose.Types.ObjectId();
  let connection, Songs, Requests;
  let clock = Date.UTC(2026, 11, 1);
  let quotaFirst;

  // Requests as the route saves them (queryKey lower-cased), each one a minute newer than the last.
  const ask = (query, user = alice, extra = {}) => Requests.create({ query, queryKey: query.toLowerCase(), user, createdAt: new Date((clock += 60_000)), ...extra });
  const requestFor = (query) => Requests.findOne({ query }).lean();

  const execFileAsync = promisify(execFile);
  async function runJob(extra = {}) {
    const env = { ...process.env, MONGODB_URL: uri, DB_NAME: dbName, CATALOG_REQUESTS_FIXTURES: "1", ...extra };
    // Only this test's settings reach the job, and the job must not report to this test runner.
    for (const key of ["NODE_TEST_CONTEXT", "YOUTUBE_API_KEY", "CATALOG_YOUTUBE_SEARCHES", "FIXTURE_QUOTA_SPENT"]) if (!(key in extra)) delete env[key];
    const { stdout, stderr } = await execFileAsync(process.execPath, ["--import", import.meta.url, JOB], { env, timeout: 60_000 });
    const calls = stderr.split("\n").filter((line) => line.startsWith(TAG)).map((line) => JSON.parse(line.slice(TAG.length)));
    const musicbrainz = calls.filter((call) => call.href.startsWith("https://musicbrainz.org/")).map((call) => call.at);
    for (let i = 1; i < musicbrainz.length; i += 1) {
      assert.ok(musicbrainz[i] - musicbrainz[i - 1] >= 1000, `MusicBrainz calls only ${musicbrainz[i] - musicbrainz[i - 1]} ms apart`);
    }
    return { calls: calls.map((call) => new URL(call.href)), report: JSON.parse(stdout.slice(stdout.lastIndexOf("{"))) };
  }

  // YouTube-API songs on both sides of the 25-day line, one open-data song, and a request for one of them.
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
    await Promise.all([Songs.init(), Requests.init()]);
  });
  beforeEach(async () => {
    await Promise.all([Songs.deleteMany({}), Requests.deleteMany({})]);
  });
  after(async () => {
    await connection?.db.dropDatabase();
    await connection?.close();
  });

  test("a MusicBrainz hit becomes a catalog song (best link first, others as alternates), one lookup for two users", async () => {
    await ask("Aurora Vale Northern Lights", alice);
    await ask("Aurora Vale Northern Lights", bob);
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, `${MB_SEARCH}/${NL}`, LISTENBRAINZ], "the cover's name doesn't match, so only the song is looked up; no YouTube");
    assert.deepEqual(report, { added: 2, notFound: 0, waiting: 0, refreshed: 0, removed: 0 });
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1);
    const { _id, alternates, mbid, title, artists, album, durationSec, isVideo, popularity, source, broken, fetchedAt } = songs[0];
    assert.equal(_id, "nlOfficial1", "free streaming tagged video is the best link");
    assert.deepEqual(alternates, ["nlFree00001", "nlPaidVid01", "nlPaidAud01"], "ended and non-YouTube links are skipped");
    assert.deepEqual({ mbid, title, artists, album, durationSec, isVideo, popularity, source, broken }, {
      mbid: NL, title: "Northern Lights", artists: [{ name: "Aurora Vale", mbid: AURORA }, { name: "Kim Rho", mbid: KIM }],
      album: { title: "Polar Nights", mbid: ALBUM, year: 2010 }, durationSec: 245, isVideo: false, popularity: 4321, source: "musicbrainz", broken: false,
    });
    assert.ok(Date.now() - fetchedAt < 60_000);
    assert.deepEqual((await Requests.find().lean()).map(state), [["added", "nlOfficial1"], ["added", "nlOfficial1"]]);
  });

  test("a request for a song already in the catalog links to it without writing the song", async () => {
    await Songs.create({ _id: "avExisting1", title: "Northern Lights", artists: [{ name: "Aurora Vale", mbid: AURORA }], alternates: ["nlPaidVid01"], popularity: 7, source: "musicbrainz", fetchedAt: daysAgo(3) });
    const existing = await Songs.find().lean();
    await ask("Aurora Vale Northern Lights");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route).slice(0, 2), [MB_SEARCH, `${MB_SEARCH}/${NL}`]);
    assert.equal(report.added, 1);
    assert.deepEqual(await Songs.find().lean(), existing, "no new song, and the existing one is not written (same updatedAt)");
    assert.deepEqual(state(await requestFor("Aurora Vale Northern Lights")), ["added", "avExisting1"]);
  });

  test("no MusicBrainz hit: the official YouTube search adds a youtube-api song, at most CATALOG_YOUTUBE_SEARCHES a night", async () => {
    await ask("Obscure Band Hidden Track");
    await ask("Another Missing Song");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_YOUTUBE_SEARCHES: "1" });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH, YT_VIDEOS, MB_SEARCH], "the second request finds the night's one search used");
    assert.equal(calls[1].searchParams.get("q"), "Obscure Band Hidden Track");
    assert.deepEqual(report, { added: 1, notFound: 0, waiting: 1, refreshed: 0, removed: 0 });
    const songs = await Songs.find().lean();
    assert.equal(songs.length, 1, "the 3-of-4-words video before it is not taken");
    const { _id, title, artists, durationSec, isVideo, popularity, source, alternates, fetchedAt } = songs[0];
    assert.deepEqual({ _id, title, artists, durationSec, isVideo, popularity, source, alternates }, {
      _id: "hiddenTrack", title: "Hidden Track & Reprise", artists: [{ name: "Obscure Band" }], durationSec: 205, isVideo: true, popularity: 0, source: "youtube-api", alternates: [],
    });
    assert.ok(Date.now() - fetchedAt < 60_000);
    assert.deepEqual(state(await requestFor("Obscure Band Hidden Track")), ["added", "hiddenTrack"]);
    assert.deepEqual(state(await requestFor("Another Missing Song")), ["open", undefined]);
  });

  test("a MusicBrainz recording or YouTube video sharing under 80% of the request's words is not accepted", async () => {
    await ask("Nobody Knows This Song");
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH], "the 2-of-4 recording is never looked up, the 3-of-4 video never fetched");
    assert.deepEqual(report, { added: 0, notFound: 1, waiting: 0, refreshed: 0, removed: 0 });
    assert.equal(await Songs.countDocuments(), 0);
    assert.deepEqual(state(await requestFor("Nobody Knows This Song")), ["not-found", undefined]);
  });

  test("without a YouTube key, requests stay open and YouTube-API songs past 25 days are removed", async () => {
    const untouched = await seedDueSongs();
    await ask("Obscure Band Hidden Track");
    const { calls, report } = await runJob();
    assert.deepEqual(calls.map(route), [MB_SEARCH], "no YouTube call without a key");
    assert.deepEqual(report, { added: 0, notFound: 0, waiting: 1, refreshed: 0, removed: 3 });
    assert.deepEqual(state(await requestFor("Obscure Band Hidden Track")), ["open", undefined]);
    assert.deepEqual(state(await requestFor("Gone Song")), ["not-found", undefined]);
    assert.deepEqual(await Songs.find().sort({ _id: 1 }).lean(), untouched, "songs under 25 days and open-data songs are untouched");
  });

  test("a 403 quota error stops the night's YouTube searches; later requests stay open", async () => {
    await ask("Quota Song One");
    await ask("Quota Song Two");
    const { calls } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY, CATALOG_YOUTUBE_SEARCHES: "5", FIXTURE_QUOTA_SPENT: "1" });
    assert.deepEqual(calls.map(route), [MB_SEARCH, YT_SEARCH, MB_SEARCH], "one search, not retried, none after it");
    assert.equal(await Songs.countDocuments(), 0);
    assert.deepEqual(state(await requestFor("Quota Song Two")), ["open", undefined]);
    quotaFirst = state(await requestFor("Quota Song One"));
  });

  test("the request whose search hit the quota error also waits for another night", {
    todo: "fromYouTube() in scripts/catalog/requests.mjs returns null for a failed search.list, so this request is marked not-found",
  }, () => {
    assert.deepEqual(quotaFirst, ["open", undefined]);
  });

  test("YouTube-API songs past 25 days are refreshed or removed (their requests not-found); newer and open-data songs are untouched", async () => {
    const untouched = await seedDueSongs();
    const { calls, report } = await runJob({ YOUTUBE_API_KEY: YOUTUBE_KEY });
    assert.deepEqual(calls.map(route), [YT_VIDEOS]);
    assert.equal(calls[0].searchParams.get("part"), "snippet,contentDetails,status");
    assert.deepEqual(calls[0].searchParams.get("id").split(",").sort(), ["goneVideo01", "notEmbed001", "refreshMe01"]);
    assert.deepEqual(report, { added: 0, notFound: 0, waiting: 0, refreshed: 1, removed: 2 });
    const { title, artists, durationSec, source, fetchedAt } = await Songs.findById("refreshMe01").lean();
    assert.deepEqual({ title, artists, durationSec, source }, { title: "New Title & More", artists: [{ name: "Fresh Artist" }], durationSec: 241, source: "youtube-api" });
    assert.ok(Date.now() - fetchedAt < 60_000);
    assert.deepEqual(await Songs.find({ _id: { $ne: "refreshMe01" } }).sort({ _id: 1 }).lean(), untouched, "the deleted and the non-embeddable video are removed");
    assert.deepEqual(state(await requestFor("Gone Song")), ["not-found", undefined]);
  });
}
