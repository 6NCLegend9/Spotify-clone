import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";
import * as shape from "../src/utils/catalogShape.mjs";
import * as radioSeed from "../src/utils/radioSeed.mjs";
import * as transitions from "../src/utils/transitions.mjs";
import * as searchOptions from "../src/utils/searchOptions.mjs";
import * as searchPurpose from "../src/utils/youtubeSearchPurpose.mjs";
import * as officialMusicSearch from "../src/utils/officialMusicSearch.mjs";
import { DEFAULT_API_ERRORS } from "../src/utils/apiResponseCore.mjs";

const { catalogSearchResults, escapeRegex, stripRadioSuffix, videoThumbnail, RADIO_QUERY_SUFFIX } = shape;
const MBID = "056e4f3e-d505-4dad-8ec1-d04f521cbb56";

// Loads a real source file with every "@/..." import and next/server supplied by the test (no next, mongoose or network).
function load(path, dependencies) {
  const file = new URL(`../src/${path}`, import.meta.url);
  const realRequire = createRequire(file);
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const output = { exports: {} };
  new Function("require", "module", "exports", compiled)((name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name.startsWith("@/") || name.startsWith("next")) throw new Error(`${path} imports ${name}, which the test does not supply`);
    return realRequire(name);
  }, output, output.exports);
  return output.exports;
}

const text = load("utils/text.js", {});

test("radio queue suffixes are recognised and stripped before a catalog search", () => {
  assert.equal(stripRadioSuffix("Daft Punk One More Time similar songs"), "Daft Punk One More Time");
  assert.equal(stripRadioSuffix("Daft Punk similar artists songs"), "Daft Punk");
  assert.equal(stripRadioSuffix("house similar music "), "house");
  assert.equal(stripRadioSuffix("Lo-fi RADIO MIX"), "Lo-fi");
  assert.equal(stripRadioSuffix("Similar Songs Of The Year"), "Similar Songs Of The Year");
  assert.equal(stripRadioSuffix("similar songs"), "");
  // Every query the player's queue radio builds is one the routes treat as radio discovery.
  for (const query of radioSeed.buildRadioDiscoveryQueries(
    { id: "aaaaaaaaaaa", title: "One More Time", channel: "Daft Punk", seedQuery: "French house", genre: "Electronic" },
    { limit: 6 },
  )) assert.equal(RADIO_QUERY_SUFFIX.test(query), true, query);
});

test("user text is matched literally in list titles", () => {
  const pattern = escapeRegex("R&B (90s) [top]* + a.b? ^$|\\");
  assert.equal(new RegExp(pattern, "i").test("Best r&b (90S) [TOP]* + a.b? ^$|\\ hits"), true);
  assert.equal(new RegExp(escapeRegex("a.c"), "i").test("abc"), false);
  assert.equal(escapeRegex(""), "");
});

test("catalog songs, artists and lists keep the /api/youtube-search result fields", () => {
  assert.equal(videoThumbnail("dQw4w9WgXcQ"), "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.equal(videoThumbnail(undefined), "");
  const song = shape.catalogTrack({ _id: "dQw4w9WgXcQ", title: "Song", artists: [{ name: "Rick Astley", mbid: MBID }], durationSec: 213 });
  assert.deepEqual(catalogSearchResults([song], "video", "rick"), [{ ...song, type: "video", seedQuery: "rick", genre: "rick" }]);
  assert.deepEqual(catalogSearchResults([{ id: MBID, name: "Rick Astley", thumbnail: videoThumbnail("dQw4w9WgXcQ") }], "channel", "rick"), [{
    id: MBID, title: "Rick Astley", channel: "Rick Astley", channelId: MBID, description: "", publishedAt: "",
    thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", type: "channel", seedQuery: "rick", genre: "rick",
  }]);
  assert.deepEqual(catalogSearchResults([{ id: "genre:rock", title: "Rock", thumbnail: "" }], "playlist", "rock"), [{
    id: "genre:rock", title: "Rock", channel: "", channelId: "", description: "", publishedAt: "", thumbnail: "",
    type: "playlist", seedQuery: "rock", genre: "rock",
  }]);
  assert.deepEqual(catalogSearchResults(undefined, "video", "x"), []);
});

test("catalog reads: oEmbed fallback, artist pictures and list search", async (t) => {
  let connects = 0;
  const seen = {};
  const lists = [{ _id: "genre:r-b", title: "R&B (90s)", songs: ["bbbbbbbbbbb"] }, { _id: "new", title: "New R&B (90s)", songs: [] }];
  const catalog = load("utils/catalog.mjs", {
    "@/utils/dbconnect": { __esModule: true, default: async () => { connects += 1; } },
    "@/models/CatalogSong": { __esModule: true, default: {} },
    "@/models/CatalogArtist": { __esModule: true, default: { aggregate: async (pipeline) => {
      seen.artistPipeline = pipeline;
      return [{ _id: MBID, name: "Rick Astley", top: [{ _id: "dQw4w9WgXcQ" }] }, { _id: "11111111-1111-4111-8111-111111111111", name: "No songs", top: [] }];
    } } },
    "@/models/CatalogList": { __esModule: true, default: { find: (filter, projection) => {
      Object.assign(seen, { filter, projection });
      return { limit: (count) => ({ lean: async () => { seen.limit = count; return lists; } }) };
    } } },
    "@/utils/radioSeed.mjs": radioSeed,
    "@/utils/transitions.mjs": transitions,
    "@/utils/text": text,
    "@/utils/catalogShape.mjs": shape,
  });

  const fetches = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    fetches.push({ url, init });
    const id = new URL(new URL(url).searchParams.get("url")).searchParams.get("v");
    if (id === "aaaaaaaaaaa") return Response.json({ title: "Rick &amp; Roll", author_name: "Rick Astley", thumbnail_url: "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg" });
    if (id === "bbbbbbbbbbb") return new Response("Not Found", { status: 404 });
    throw new DOMException("The operation timed out.", "TimeoutError");
  });
  assert.deepEqual(await catalog.oembedTracks(["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "not-an-id"]), [{
    id: "aaaaaaaaaaa", title: "Rick & Roll", channel: "Rick Astley", channelId: "", description: "", publishedAt: "",
    thumbnail: "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg", duration: 0,
  }]);
  assert.equal(fetches.length, 3);
  assert.equal(fetches[0].url, "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Daaaaaaaaaaa");
  assert.equal(fetches[0].init.next.revalidate, 86400);
  assert.ok(fetches[0].init.signal instanceof AbortSignal);
  assert.equal(connects, 0, "oEmbed titles never touch the database");
  let inFlight = 0, peak = 0;
  t.mock.method(globalThis, "fetch", async () => {
    inFlight += 1; peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    return new Response("Not Found", { status: 404 });
  });
  assert.deepEqual(await catalog.oembedTracks(Array.from({ length: 20 }, (_, i) => `video${String(i).padStart(6, "0")}`)), []);
  assert.equal(peak, 6, "at most 6 oEmbed lookups run at once");

  assert.deepEqual(await catalog.searchArtists("rick"), [
    { id: MBID, name: "Rick Astley", thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" },
    { id: "11111111-1111-4111-8111-111111111111", name: "No songs", thumbnail: "" },
  ]);
  assert.equal(seen.artistPipeline[0].$search.index, "catalog_artists");
  const { $lookup } = seen.artistPipeline.at(-1);
  assert.deepEqual([$lookup.from, $lookup.localField, $lookup.foreignField], ["catalogSongs", "_id", "artists.mbid"]);
  assert.deepEqual($lookup.pipeline.slice(0, 3), [{ $match: { broken: { $ne: true } } }, { $sort: { popularity: -1 } }, { $limit: 1 }]);

  assert.deepEqual(await catalog.searchLists("r&b (90s)"), [
    { id: "genre:r-b", title: "R&B (90s)", thumbnail: "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg" },
    { id: "new", title: "New R&B (90s)", thumbnail: "" },
  ]);
  assert.deepEqual(seen.filter, { title: { $regex: "r&b \\(90s\\)", $options: "i" } });
  assert.deepEqual(seen.projection, { title: 1, songs: { $slice: 1 } });
  assert.equal(seen.limit, 60, "reads more than it shows, so exact titles can be ranked first");

  const before = connects;
  assert.deepEqual(await catalog.searchArtists("  "), []);
  assert.deepEqual(await catalog.searchLists(""), []);
  assert.equal(connects, before);
});

// Route-level: the real route files, with the catalog and YouTube helpers replaced by recorders.
let flag, limited, oembedLimited, limitChecks, hasKey, youtubeCalls, catalogCalls, missWrites, missWriteFails, signedIn;
const library = {
  aaaaaaaaaaa: { id: "aaaaaaaaaaa", title: "In catalog", channel: "Artist A", channelId: MBID, thumbnail: videoThumbnail("aaaaaaaaaaa"), duration: 200 },
  bbbbbbbbbbb: { id: "bbbbbbbbbbb", title: "Also in catalog", channel: "Artist B", channelId: "", thumbnail: videoThumbnail("bbbbbbbbbbb"), duration: 180 },
};
const track = (id, title, channel) => ({ id, title, channel, channelId: "", thumbnail: videoThumbnail(id), duration: 200 });
const catalogMock = {
  catalogEnabled: () => flag === "database",
  getSongs: async (ids) => { catalogCalls.push(["getSongs", ids]); return ids.filter((id) => library[id]).map((id) => ({ ...library[id] })); },
  oembedTracks: async (ids) => {
    catalogCalls.push(["oembedTracks", ids]);
    return ids.map((id) => ({ id, title: "From oEmbed", channel: "Uploader", channelId: "", description: "", publishedAt: "", thumbnail: videoThumbnail(id), duration: 0 }));
  },
  searchCatalog: async (query, options) => {
    catalogCalls.push(["searchCatalog", query, options]);
    if (query === "nothing matches") return { tracks: [], artists: [] };
    return { tracks: [
      track("ddddddddddd", "One More Time", "Daft Punk"),
      track("eeeeeeeeeee", "D.A.N.C.E.", "Justice"),
      track("fffffffffff", "Around the World", "Daft Punk"),
      track("ggggggggggg", "Genesis", "Justice"),
      track("hhhhhhhhhhh", "Feeling for You", "Cassius"),
    ], artists: [] };
  },
  searchArtists: async (query) => { catalogCalls.push(["searchArtists", query]); return [{ id: MBID, name: "Daft Punk", thumbnail: videoThumbnail("ddddddddddd") }]; },
  searchLists: async (query) => { catalogCalls.push(["searchLists", query]); return [{ id: "genre:house", title: "House", thumbnail: videoThumbnail("ddddddddddd") }]; },
  radio: async (seed) => { catalogCalls.push(["radio", seed]); return [track("hhhhhhhhhhh", "Feeling for You", "Cassius")]; },
};
const youtubeItem = (id, title, channelTitle) => ({
  id, snippet: { title, channelTitle, channelId: "UCuAXFkgsw1L7xaCfnd5JJOw", description: "", publishedAt: "2020-01-01T00:00:00Z", thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } } },
  contentDetails: { duration: "PT3M20S" },
});
const youtubeApi = {
  hasYouTubeApiKey: () => hasKey,
  parseIsoDuration: (value) => (value === "PT3M20S" ? 200 : 0),
  youtubeFetch: async (endpoint, params) => {
    youtubeCalls.push(["youtubeFetch", endpoint, params]);
    if (endpoint === "videos") return { ok: true, status: 200, data: { items: [youtubeItem("bbbbbbbbbbb", "Second", "B"), youtubeItem("aaaaaaaaaaa", "First", "A")] } };
    return { ok: true, status: 200, source: "official", data: { nextPageToken: "CAUQAA", items: [{ ...youtubeItem("", "Daft Punk - One More Time (Official Video)", "Daft Punk"), id: { videoId: "ddddddddddd" } }] } };
  },
  searchYouTubeChannels: async (query) => { youtubeCalls.push(["searchYouTubeChannels", query]); return { ok: true, status: 200, data: { items: [] } }; },
  fetchYouTubeMix: async (seed) => { youtubeCalls.push(["fetchYouTubeMix", seed]); return [track("hhhhhhhhhhh", "Cassius - Feeling for You", "Cassius")]; },
};
const common = {
  "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
  "@/utils/catalog.mjs": catalogMock,
  "@/models/CatalogMiss": { __esModule: true, default: { bulkWrite: async (ops, options) => {
    missWrites.push({ ops, options });
    if (missWriteFails) throw new Error("database unavailable");
  } } },
  "@/utils/catalogShape.mjs": shape,
  "@/utils/youtubeApi": youtubeApi,
  "@/utils/text": text,
  "@/utils/radioSeed.mjs": radioSeed,
    "@/utils/transitions.mjs": transitions,
  "@/utils/officialMusicSearch.mjs": officialMusicSearch,
  "@/utils/rateLimit": {
    getClientKey: (_request, scope = "", userId = "") => ["qa", scope, userId && `user:${userId}`].filter(Boolean).join(":"),
    rateLimitUserId: async () => signedIn,
    isRateLimited: async (key, options) => {
      limitChecks.push([key, options]);
      return (key.startsWith("qa:oembed") ? oembedLimited : limited) ? { limited: true, retryAfter: 30 } : { limited: false };
    },
  },
  "@/utils/apiResponse": {
    apiError: (code) => Response.json({ error: code }, { status: DEFAULT_API_ERRORS[code]?.status || 500 }),
    handleApiError: (error) => Response.json({ error: error?.code || "INTERNAL_ERROR" }, { status: error?.status || 500 }),
  },
};
const alternatesRoute = load("app/api/catalog/alternates/route.js", {
  ...common,
  "@/utils/catalogPlayback.mjs": { songAlternates: async (id) => { catalogCalls.push(["songAlternates", id]); return [library.bbbbbbbbbbb]; } },
});
const videosRoute = load("app/api/youtube-videos/route.js", common);
const radioRoute = load("app/api/youtube-radio/route.js", common);
const searchRoute = load("app/api/youtube-search/route.js", {
  ...common,
  "@/utils/providerRequestContext.mjs": { withProviderRequest: (_id, run) => run() },
  "@/utils/diagnostics.mjs": { logServerDiagnostic: () => {} },
  "@/utils/youtubeSearchPurpose.mjs": searchPurpose,
  "@/utils/searchOptions.mjs": searchOptions,
});

async function get(route, path) {
  const url = new URL(path, "http://localhost");
  const response = await route.GET(Object.assign(new Request(url), { nextUrl: url }));
  return { status: response.status, cache: response.headers.get("Cache-Control"), body: await response.json() };
}

beforeEach((t) => {
  flag = "database"; limited = false; oembedLimited = false; limitChecks = []; hasKey = true; youtubeCalls = []; catalogCalls = []; missWrites = []; missWriteFails = false;
  signedIn = "0123456789abcdef01234567";
  t.mock.method(globalThis, "fetch", async (url) => assert.fail(`Unexpected network call: ${url}`));
});

test("library details in catalog mode: catalog songs, oEmbed for the rest, in the order asked, without YouTube", async () => {
  hasKey = false; // the YouTube key is not needed in catalog mode
  const { status, cache, body } = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz,bad&id=bbbbbbbbbbb&id=aaaaaaaaaaa,bbbbbbbbbbb");
  assert.equal(status, 200);
  assert.deepEqual(body.tracks.map((item) => [item.id, item.title, item.duration]), [
    ["zzzzzzzzzzz", "From oEmbed", 0], ["bbbbbbbbbbb", "Also in catalog", 180], ["aaaaaaaaaaa", "In catalog", 200],
  ]);
  assert.deepEqual(catalogCalls, [["getSongs", ["zzzzzzzzzzz", "bbbbbbbbbbb", "aaaaaaaaaaa"]], ["oembedTracks", ["zzzzzzzzzzz"]]]);
  assert.equal(cache, "private, no-store", "an unknown length is not cached, as before");
  // The song oEmbed answered for is queued for the nightly import: its video ID and two dates, nothing else.
  assert.equal(missWrites.length, 1);
  const [{ ops: [op], options }] = missWrites;
  const seenAt = op.updateOne.update.$set.lastSeenAt;
  assert.ok(seenAt instanceof Date);
  assert.deepEqual(op, { updateOne: { filter: { _id: "zzzzzzzzzzz" }, update: { $setOnInsert: { firstSeenAt: seenAt }, $set: { lastSeenAt: seenAt } }, upsert: true } });
  assert.deepEqual([missWrites[0].ops.length, options], [1, { ordered: false }]);
  const known = await get(videosRoute, "/api/youtube-videos?id=aaaaaaaaaaa");
  assert.equal(known.cache, "public, s-maxage=3600, stale-while-revalidate=86400");
  assert.equal(missWrites.length, 1, "nothing to queue when the catalog has every song");
  missWriteFails = true;
  const failing = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz");
  assert.deepEqual([failing.status, failing.body.tracks.map((item) => item.id)], [200, ["zzzzzzzzzzz"]], "a failed queue write never breaks the library");
  assert.deepEqual(youtubeCalls, []);
  assert.equal((await get(videosRoute, "/api/youtube-videos?id=" + "a".repeat(1001))).status, 400);
  assert.deepEqual((await get(videosRoute, "/api/youtube-videos?id=bad")).body, { tracks: [] });
});

test("guests get oEmbed songs through a small per-address bucket, and never feed the import queue", async () => {
  signedIn = "";
  const { status, cache, body } = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz,aaaaaaaaaaa");
  assert.equal(status, 200);
  assert.deepEqual(body.tracks.map((item) => [item.id, item.title]), [["zzzzzzzzzzz", "From oEmbed"], ["aaaaaaaaaaa", "In catalog"]],
    "a shared song or public playlist outside the catalog still shows");
  assert.deepEqual(catalogCalls, [["getSongs", ["zzzzzzzzzzz", "aaaaaaaaaaa"]], ["oembedTracks", ["zzzzzzzzzzz"]]]);
  assert.deepEqual(limitChecks.at(-1), ["qa:oembed", { windowMs: 60_000, max: 6 }]);
  assert.deepEqual(missWrites, [], "guests never write CatalogMiss");
  assert.equal(cache, "private, no-store", "an unknown length is not cached");

  // Over the bucket: catalog songs only, and a CDN must not serve this shorter answer to anyone else.
  oembedLimited = true; catalogCalls = [];
  const over = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz,aaaaaaaaaaa");
  assert.deepEqual([over.status, over.body.tracks.map((item) => item.id)], [200, ["aaaaaaaaaaa"]]);
  assert.deepEqual(over.body.pendingIds, ["zzzzzzzzzzz"], "skipped songs are named so the client can ask again");
  assert.deepEqual(catalogCalls, [["getSongs", ["zzzzzzzzzzz", "aaaaaaaaaaa"]]]);
  assert.equal(over.cache, "private, no-store");
  assert.deepEqual(missWrites, []);
  // A guest whose songs are all in the catalog uses no bucket and gets the shared cache.
  limitChecks = [];
  assert.equal((await get(videosRoute, "/api/youtube-videos?id=aaaaaaaaaaa")).cache, "public, s-maxage=3600, stale-while-revalidate=86400");
  assert.ok(!limitChecks.some(([key]) => key.startsWith("qa:oembed")));
});

test("signed-in callers get their own roomier oEmbed bucket, and pendingIds when over it", async () => {
  const { body } = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz");
  assert.deepEqual(body.tracks.map((item) => item.id), ["zzzzzzzzzzz"]);
  assert.equal(body.pendingIds, undefined, "nothing pending");
  assert.deepEqual(limitChecks.at(-1), [`qa:oembed:user:${signedIn}`, { windowMs: 60_000, max: 20 }]);
  assert.equal(missWrites.length, 1);
  oembedLimited = true; catalogCalls = [];
  const over = await get(videosRoute, "/api/youtube-videos?id=zzzzzzzzzzz,aaaaaaaaaaa");
  assert.deepEqual([over.body.tracks.map((item) => item.id), over.body.pendingIds, over.cache], [["aaaaaaaaaaa"], ["zzzzzzzzzzz"], "private, no-store"]);
  assert.deepEqual(catalogCalls, [["getSongs", ["zzzzzzzzzzz", "aaaaaaaaaaa"]]]);
});

test("library details with the flag off still come from the YouTube API", async () => {
  flag = "youtube";
  const { status, body } = await get(videosRoute, "/api/youtube-videos?id=aaaaaaaaaaa,bbbbbbbbbbb");
  assert.equal(status, 200);
  assert.deepEqual(body.tracks.map((item) => [item.id, item.title, item.channelId, item.duration]), [
    ["aaaaaaaaaaa", "First", "UCuAXFkgsw1L7xaCfnd5JJOw", 200], ["bbbbbbbbbbb", "Second", "UCuAXFkgsw1L7xaCfnd5JJOw", 200],
  ]);
  assert.deepEqual(youtubeCalls.map(([name, endpoint]) => [name, endpoint]), [["youtubeFetch", "videos"]]);
  assert.deepEqual(catalogCalls, []);
  assert.deepEqual(missWrites, [], "nothing is queued with the flag off");
  hasKey = false;
  assert.equal((await get(videosRoute, "/api/youtube-videos?id=aaaaaaaaaaa")).status, 503);
});

test("search in catalog mode: songs, artists and lists with the same contract; pages are ignored", async () => {
  hasKey = false;
  const songs = await get(searchRoute, "/api/youtube-search?q=daft%20punk&type=video&pageToken=CAUQAA");
  assert.equal(songs.status, 200);
  assert.equal(songs.body.source, "catalog");
  assert.equal(songs.body.nextPageToken, "");
  assert.equal(songs.body.results.length, 5);
  assert.deepEqual(Object.keys(songs.body.results[0]).sort(),
    ["channel", "channelId", "duration", "genre", "id", "seedQuery", "thumbnail", "title", "type"]);
  assert.deepEqual([songs.body.results[0].type, songs.body.results[0].seedQuery, songs.body.results[0].genre], ["video", "daft punk", "daft punk"]);
  assert.equal(songs.cache, "public, s-maxage=900, stale-while-revalidate=3600");

  const artists = await get(searchRoute, "/api/youtube-search?q=daft%20punk&type=channel");
  assert.deepEqual(artists.body.results.map((item) => [item.id, item.channelId, item.title, item.type, item.thumbnail]),
    [[MBID, MBID, "Daft Punk", "channel", "https://i.ytimg.com/vi/ddddddddddd/hqdefault.jpg"]]);
  const lists = await get(searchRoute, "/api/youtube-search?q=house&type=playlist");
  assert.deepEqual(lists.body.results.map((item) => [item.id, item.title, item.type]), [["genre:house", "House", "playlist"]]);
  assert.deepEqual(catalogCalls.map(([name, query]) => [name, query]),
    [["searchCatalog", "daft punk"], ["searchArtists", "daft punk"], ["searchLists", "house"]]);
  assert.deepEqual(catalogCalls[0][2], { limit: 20, duration: "any", order: "relevance" });
  assert.deepEqual(youtubeCalls, []);

  catalogCalls = [];
  assert.equal((await get(searchRoute, "/api/youtube-search?q=x&type=album")).status, 400);
  assert.equal((await get(searchRoute, "/api/youtube-search?type=video")).status, 400);
  assert.deepEqual(catalogCalls, []);
});

test("catalog song search takes the Songs tab's limit (1-50, else 20) with its filters", async () => {
  for (const [limit, expected] of [["50", 50], ["1", 1], ["0", 20], ["51", 20], ["-3", 20], ["5.5", 20], ["abc", 20], ["", 20]]) {
    catalogCalls = [];
    const { status } = await get(searchRoute, `/api/youtube-search?q=daft%20punk&type=video&duration=medium&order=date&limit=${limit}`);
    assert.equal(status, 200);
    assert.deepEqual(catalogCalls, [["searchCatalog", "daft punk", { limit: expected, duration: "medium", order: "date" }]], `limit=${limit}`);
  }
  // Radio discovery still asks for the single best match.
  catalogCalls = [];
  await get(searchRoute, "/api/youtube-search?q=Daft%20Punk%20similar%20songs&type=video&limit=50");
  assert.deepEqual(catalogCalls[0], ["searchCatalog", "Daft Punk", { limit: 1 }]);
});

test("radio discovery searches in catalog mode play the radio of the best match and keep the variety step", async () => {
  const { body } = await get(searchRoute, "/api/youtube-search?q=Daft%20Punk%20One%20More%20Time%20similar%20songs&type=video&seedArtist=Daft%20Punk&purpose=radio");
  assert.deepEqual(catalogCalls, [["searchCatalog", "Daft Punk One More Time", { limit: 1 }], ["radio", "ddddddddddd"]]);
  assert.deepEqual(body.results.map((item) => item.channel), ["Cassius"]);
  assert.equal(body.results[0].seedQuery, "Daft Punk One More Time similar songs");
  assert.deepEqual(youtubeCalls, []);
});

test("search with the flag off still uses the YouTube API and its page tokens", async () => {
  flag = "youtube";
  const { status, body } = await get(searchRoute, "/api/youtube-search?q=daft%20punk&type=video");
  assert.equal(status, 200);
  assert.deepEqual([body.source, body.nextPageToken, body.results[0]?.id], ["official", "CAUQAA", "ddddddddddd"]);
  assert.deepEqual(youtubeCalls.map(([name, endpoint]) => [name, endpoint]), [["youtubeFetch", "search"]]);
  assert.deepEqual(catalogCalls, []);
  // The Songs tab's limit=50 changes nothing here: 20 a page, then Load more with the page token.
  youtubeCalls = [];
  const songsTab = await get(searchRoute, "/api/youtube-search?q=daft%20punk&type=video&limit=50&duration=long");
  assert.deepEqual([songsTab.status, songsTab.body.nextPageToken], [200, "CAUQAA"]);
  assert.deepEqual([youtubeCalls[0][2].maxResults, youtubeCalls[0][2].videoDuration], ["20", "long"]);
  assert.equal("limit" in youtubeCalls[0][2], false);
});

test("radio in catalog mode: the song's own radio, else the best catalog match for q", async () => {
  hasKey = false;
  const own = await get(radioRoute, "/api/youtube-radio?id=aaaaaaaaaaa&q=Artist%20A%20In%20catalog");
  assert.deepEqual([own.body.source, own.body.seed, own.body.results.map((item) => item.id)], ["catalog", "aaaaaaaaaaa", ["hhhhhhhhhhh"]]);
  assert.deepEqual(catalogCalls.map(([name]) => name), ["getSongs", "radio"]);
  assert.equal(own.cache, "public, s-maxage=900, stale-while-revalidate=3600");

  catalogCalls = [];
  const matched = await get(radioRoute, "/api/youtube-radio?id=zzzzzzzzzzz&q=Daft%20Punk%20One%20More%20Time");
  assert.deepEqual([matched.body.seed, matched.body.results.length], ["ddddddddddd", 1]);
  assert.deepEqual(catalogCalls.slice(1), [["searchCatalog", "Daft Punk One More Time", { limit: 1 }], ["radio", "ddddddddddd"]]);

  catalogCalls = [];
  const none = await get(radioRoute, "/api/youtube-radio?id=zzzzzzzzzzz&q=nothing%20matches");
  assert.deepEqual(none.body, { results: [], source: "catalog", seed: "zzzzzzzzzzz" });
  assert.equal(catalogCalls.some(([name]) => name === "radio"), false);
  assert.deepEqual(youtubeCalls, []);
  assert.equal((await get(radioRoute, "/api/youtube-radio?id=bad")).status, 400);
});

test("radio with the flag off still uses YouTube's Mix", async () => {
  flag = "youtube";
  const { body } = await get(radioRoute, "/api/youtube-radio?id=aaaaaaaaaaa");
  assert.deepEqual([body.source, body.seed, body.results.map((item) => item.id)], ["youtube-mix", "aaaaaaaaaaa", ["hhhhhhhhhhh"]]);
  assert.deepEqual(youtubeCalls, [["fetchYouTubeMix", "aaaaaaaaaaa"]]);
  assert.deepEqual(catalogCalls, []);
});

test("alternates name their mode, so the player searches for another upload only in YouTube mode", async () => {
  const own = await get(alternatesRoute, "/api/catalog/alternates?id=aaaaaaaaaaa");
  assert.deepEqual([own.status, own.body.source, own.body.tracks.map((item) => item.id)], [200, "catalog", ["bbbbbbbbbbb"]]);
  assert.deepEqual(catalogCalls, [["songAlternates", "aaaaaaaaaaa"]]);
  assert.equal(own.cache, "public, s-maxage=3600, stale-while-revalidate=86400");

  flag = "youtube"; catalogCalls = [];
  assert.deepEqual((await get(alternatesRoute, "/api/catalog/alternates?id=aaaaaaaaaaa")).body, { tracks: [], source: "off" });
  assert.deepEqual(catalogCalls, []);
  assert.equal((await get(alternatesRoute, "/api/catalog/alternates?id=bad")).status, 400);
  assert.deepEqual(youtubeCalls, []);
});

test("rate limits still apply first in both modes", async () => {
  limited = true;
  for (const mode of ["database", "youtube"]) {
    flag = mode;
    for (const [route, path] of [
      [videosRoute, "/api/youtube-videos?id=aaaaaaaaaaa"],
      [searchRoute, "/api/youtube-search?q=daft%20punk"],
      [radioRoute, "/api/youtube-radio?id=aaaaaaaaaaa"],
      [alternatesRoute, "/api/catalog/alternates?id=aaaaaaaaaaa"],
    ]) assert.equal((await get(route, path)).status, 429, `${mode} ${path}`);
  }
  assert.deepEqual(catalogCalls, []);
  assert.deepEqual(youtubeCalls, []);
});

test("list search shows the exact genre list before longer titles that contain it", async () => {
  const lists = [{ _id: "genre:indie-rock", title: "Indie Rock" }, { _id: "genre:rock-and-roll", title: "Rock and Roll" }, { _id: "genre:rock", title: "Rock" }];
  const catalog = load("utils/catalog.mjs", {
    "@/utils/dbconnect": { __esModule: true, default: async () => {} },
    "@/models/CatalogSong": { __esModule: true, default: {} },
    "@/models/CatalogArtist": { __esModule: true, default: {} },
    "@/models/CatalogList": { __esModule: true, default: { find: () => ({ limit: () => ({ lean: async () => lists.map((list) => ({ ...list })) }) }) } },
    "@/utils/radioSeed.mjs": radioSeed,
    "@/utils/transitions.mjs": transitions,
    "@/utils/text": text,
    "@/utils/catalogShape.mjs": shape,
  });
  assert.deepEqual((await catalog.searchLists("rock")).map((list) => list.title), ["Rock", "Rock and Roll", "Indie Rock"]);
});
