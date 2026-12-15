import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import ts from "typescript";
import SongRequest from "../src/models/SongRequest.js";
import CatalogSong from "../src/models/CatalogSong.js";
import * as catalogShape from "../src/utils/catalogShape.mjs";
import WeekPulse, { WeekPulseListener } from "../src/models/WeekPulse.js";
import * as weekPulse from "../src/utils/weekPulse.mjs";
import * as videoIds from "../src/utils/youtubeVideoId.mjs";

const uri = process.env.HAYKASA_TEST_MONGO_URI;
assert.ok(uri, "Set HAYKASA_TEST_MONGO_URI explicitly to a disposable loopback MongoDB.");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname), "Song request regressions are restricted to loopback.");
let connection, Requests, Songs, trusted, limited, signedIn;
const userId = new mongoose.Types.ObjectId();

// The real route and Mongo model; only auth, origin, rate limit and HTTP wrappers are controlled.
function route() {
  const source = new URL("../src/app/api/catalog/request/route.js", import.meta.url);
  const status = { FORBIDDEN: 403, UNAUTHORIZED: 401, VALIDATION_ERROR: 400, RATE_LIMITED: 429 };
  const dependencies = {
    "@/models/SongRequest": { default: Requests },
    "@/utils/trustedOrigin": { isTrustedRequestOrigin: () => trusted },
    "@/utils/userAccount": { getAuthenticatedAccount: async () => { if (!signedIn) throw Object.assign(new Error("auth"), { code: "UNAUTHORIZED" }); return { user: { _id: userId } }; } },
    "@/utils/apiResponse": {
      apiSuccess: (data, init) => Response.json({ data }, init),
      apiError: (code) => Response.json({ error: code }, { status: status[code] || 500 }),
      handleApiError: (error) => Response.json({ error: error.code || "INTERNAL_ERROR" }, { status: status[error.code] || 500 }),
      readRequestJson: (request) => request.json(),
    },
    "@/utils/rateLimit": { isRateLimited: async () => ({ limited }) },
    "@/utils/catalogShape.mjs": catalogShape,
  };
  const output = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(source, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", compiled)((name) => dependencies[name] || createRequire(source)(name), output, output.exports);
  return output.exports.POST;
}
const ask = (query) => route()(new Request("http://localhost/api/catalog/request", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }),
}));

before(async () => {
  connection = await mongoose.createConnection(uri, { dbName: `haykasa_song_requests_${randomUUID().replaceAll("-", "")}` }).asPromise();
  Requests = connection.model("SongRequestRegression", SongRequest.schema, "songRequests");
  Songs = connection.model("CatalogSongRegression", CatalogSong.schema, "catalogSongs");
  await Promise.all([Requests.init(), Songs.init()]);
});
beforeEach(async () => {
  [trusted, limited, signedIn] = [true, false, true];
  await Requests.deleteMany({});
});
after(async () => {
  await connection?.db.dropDatabase();
  await connection?.close();
});

test("a signed-in request is saved once per song, however it is typed", async () => {
  assert.equal((await ask("Daft Punk  One More Time")).status, 200);
  assert.equal((await ask("  daft punk one more TIME ")).status, 200);
  const saved = await Requests.find().lean();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].query, "Daft Punk One More Time");
  assert.equal(saved[0].status, "open");
  assert.equal(String(saved[0].user), String(userId));
});

test("requests need a trusted origin, an account, a sane query and stay under the daily limit", async () => {
  trusted = false;
  assert.equal((await ask("Song")).status, 403);
  trusted = true;
  signedIn = false;
  assert.equal((await ask("Song")).status, 401);
  signedIn = true;
  assert.equal((await ask("x")).status, 400);
  assert.equal((await ask("x".repeat(201))).status, 400);
  assert.equal((await ask(null)).status, 400);
  limited = true;
  assert.equal((await ask("Song")).status, 429);
  assert.equal(await Requests.countDocuments(), 0);
});

// The real catalogPlayback module against the test database; YouTube's oEmbed is stubbed.
function playback(gone) {
  const source = new URL("../src/utils/catalogPlayback.mjs", import.meta.url);
  const dependencies = {
    "@/utils/dbconnect": { default: async () => {} },
    "@/models/CatalogSong": { default: Songs },
    "@/utils/catalogShape.mjs": catalogShape,
    "@/utils/catalog.mjs": { getSongs: async () => [] },
  };
  const output = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(source, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", "fetch", compiled)((name) => dependencies[name] || createRequire(source)(name), output, output.exports,
    async (url) => new Response("{}", { status: gone.has(new URL(url).searchParams.get("url").slice(-11)) ? 404 : 200 }));
  return output.exports;
}

test("a reported video is marked dead only when YouTube confirms it, and the song breaks only when all are dead", async () => {
  await Songs.deleteMany({});
  await Songs.create({ _id: "aaaaaaaaaaa", title: "Song", alternates: ["bbbbbbbbbbb"], source: "musicbrainz", fetchedAt: new Date() });
  const gone = new Set(["aaaaaaaaaaa"]);
  const { markVideoDead, songAlternates } = playback(gone);
  assert.equal(await markVideoDead("bbbbbbbbbbb"), false, "oEmbed says it plays: nothing changes");
  assert.equal(await markVideoDead("aaaaaaaaaaa"), true);
  let song = await Songs.findById("aaaaaaaaaaa").lean();
  assert.deepEqual([song.dead, song.broken], [["aaaaaaaaaaa"], false]);
  assert.deepEqual((await songAlternates("aaaaaaaaaaa")).map((track) => track.id), ["bbbbbbbbbbb"]);
  assert.deepEqual(await songAlternates("bbbbbbbbbbb"), [], "a dead video is never offered as an alternate");
  gone.add("bbbbbbbbbbb");
  await Promise.all([markVideoDead("bbbbbbbbbbb"), markVideoDead("bbbbbbbbbbb")]);
  song = await Songs.findById("aaaaaaaaaaa").lean();
  assert.deepEqual([song.dead.sort(), song.broken], [["aaaaaaaaaaa", "bbbbbbbbbbb"], true]);
  assert.equal(await markVideoDead("zzzzzzzzzzz"), false, "unknown videos are ignored");
});

// Week on Kasa on the real server: concurrent $inc upserts, then the route's top-12 read.
test("Week on Kasa counts every concurrent play and a new song can overtake an old leader", async () => {
  const Weeks = connection.model("WeekPulseRegression", WeekPulse.schema, "weekPulseTracks");
  const Listeners = connection.model("WeekPulseListenerRegression", WeekPulseListener.schema, "weekPulseListeners");
  await Promise.all([Weeks.init(), Listeners.init()]);
  const loadReal = (file, dependencies) => {
    const source = new URL(file, import.meta.url);
    const output = { exports: {} };
    const compiled = ts.transpileModule(readFileSync(source, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function("require", "module", "exports", compiled)((name) => dependencies[name] || createRequire(source)(name), output, output.exports);
    return output.exports;
  };
  const shared = { "@/utils/dbconnect": { default: async () => {} }, "@/models/WeekPulse": { default: Weeks, WeekPulseListener: Listeners }, "@/utils/weekPulse.mjs": weekPulse };
  process.env.NEXTAUTH_SECRET ||= "fixture-week-pulse-secret-0123456789"; // markers are keyed; no secret, no count
  const { incrementWeekPulse, deleteWeekPulseMarkers } = loadReal("../src/utils/weekPulseStore.mjs", {
    ...shared, "@/utils/youtubeVideoId.mjs": videoIds, "@/utils/catalog.mjs": { catalogEnabled: () => false, getSongs: async () => [] },
  });
  const { GET } = loadReal("../src/app/api/week-on-kasa/route.js", {
    ...shared,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/utils/rateLimit": { getClientKey: () => "qa", isRateLimited: async () => ({ limited: false }) },
    "@/utils/apiResponse": { apiError: (code) => Response.json({ error: code }, { status: 500 }), handleApiError: (error) => { throw error; } },
  });
  const weekKey = weekPulse.utcWeekKey();
  // 40 older songs already on the chart, the leader with 5 plays.
  await Weeks.insertMany(Array.from({ length: 40 }, (_, i) => ({
    weekKey, id: `old${String(i).padStart(8, "0")}`, plays: i === 0 ? 5 : 1, expiresAt: weekPulse.weekPulseExpiresAt(),
  })));
  const accounts = Array.from({ length: 30 }, () => String(new mongoose.Types.ObjectId()));
  await Promise.all(accounts.map((account) => incrementWeekPulse("newSong0001", account)));
  assert.equal((await Weeks.findOne({ weekKey, id: "newSong0001" }).lean()).plays, 30, "no concurrent play is lost");
  await Promise.all(Array.from({ length: 10 }, () => incrementWeekPulse("newSong0001", accounts[0])));
  assert.equal((await Weeks.findOne({ weekKey, id: "newSong0001" }).lean()).plays, 30, "one account counts a song once a week");
  const body = await (await GET(new Request("http://localhost/api/week-on-kasa"))).json();
  assert.deepEqual(Object.keys(body).sort(), ["success", "tracks", "weekKey"]);
  assert.equal(body.weekKey, weekKey);
  assert.deepEqual(body.tracks.slice(0, 2), [{ id: "newSong0001" }, { id: "old00000000" }]);
  assert.equal(body.tracks.length, 12);
  // Deleting one account's markers (account deletion, insights off) lets it count again; others stay.
  const markersBefore = await Listeners.countDocuments({ weekKey });
  await deleteWeekPulseMarkers(accounts[0]);
  assert.equal(await Listeners.countDocuments({ weekKey }), markersBefore - 1);
  await incrementWeekPulse("newSong0001", accounts[0]);
  assert.equal((await Weeks.findOne({ weekKey, id: "newSong0001" }).lean()).plays, 31);
  assert.ok((await Listeners.collection.indexes()).some((index) => JSON.stringify(index.key) === JSON.stringify({ listener: 1, weekKey: 1 })));
  const indexes = await Weeks.collection.indexes();
  assert.ok(indexes.some((index) => index.unique && JSON.stringify(index.key) === JSON.stringify({ weekKey: 1, id: 1 })));
  assert.ok(indexes.some((index) => index.expireAfterSeconds === 0 && index.key.expiresAt === 1));
});
