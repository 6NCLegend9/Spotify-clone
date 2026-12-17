import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import mongoose from "mongoose";

const uri = process.env.HAYKASA_TEST_MONGO_URI;
assert.ok(uri, "Set HAYKASA_TEST_MONGO_URI explicitly to a disposable loopback MongoDB.");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(uri).hostname), "Restricted to loopback.");
const dbName = `haykasa_strip_${randomUUID().replaceAll("-", "")}`;
let connection;
const run = (...args) => execFileSync(process.execPath, ["scripts/catalog/strip-stored-metadata.mjs", ...args], {
  env: { ...process.env, MONGODB_URL: uri, DB_NAME: dbName }, encoding: "utf8",
});

before(async () => {
  connection = await mongoose.createConnection(uri, { dbName }).asPromise();
  await connection.db.collection("userData").insertMany([
    { _id: "a", songHistory: [{ id: "aaaaaaaaaaa", source: "youtube", playedAt: "2026-12-01T00:00:00.000Z", title: "T", channel: "C", thumbnail: "https://i.ytimg.com/x" }], favourites: ["aaaaaaaaaaa"],
      followedArtistsMeta: [{ name: "Nova", channelId: "UCuAXFkgsw1L7xaCfnd5JJOw", thumbnail: "https://yt3.ggpht.com/x", followedAt: null }] },
    { _id: "b", songHistory: [{ id: "bbbbbbbbbbb", playedAt: "2026-12-02T00:00:00.000Z" }] },
  ]);
  await connection.db.collection("jamRooms").insertMany([
    { _id: "r", name: "Late", savedTrack: { id: "ccccccccccc", queueEntryId: "e1", title: "T", thumbnail: "x" }, savedQueue: [{ id: "ccccccccccc", queueEntryId: "e1", queueSource: "user", title: "T", channel: "C", duration: 9 }] },
    { _id: "s", name: "Empty", savedTrack: null, savedQueue: [] },
  ]);
});
after(async () => {
  await connection?.db.dropDatabase();
  await connection?.close();
});

test("stored YouTube titles and pictures are counted, then removed only with --apply", async () => {
  assert.match(run(), /userData: 1 to clean \(dry run/);
  assert.equal((await connection.db.collection("userData").findOne({ _id: "a" })).songHistory[0].title, "T");
  run("--apply");
  assert.deepEqual((await connection.db.collection("userData").findOne({ _id: "a" })).songHistory,
    [{ id: "aaaaaaaaaaa", source: "youtube", playedAt: "2026-12-01T00:00:00.000Z" }]);
  assert.deepEqual((await connection.db.collection("userData").findOne({ _id: "a" })).favourites, ["aaaaaaaaaaa"]);
  assert.deepEqual((await connection.db.collection("userData").findOne({ _id: "a" })).followedArtistsMeta,
    [{ name: "Nova", channelId: "UCuAXFkgsw1L7xaCfnd5JJOw", thumbnail: "", followedAt: null }]);
  const room = await connection.db.collection("jamRooms").findOne({ _id: "r" });
  assert.deepEqual(room.savedTrack, { id: "ccccccccccc", queueEntryId: "e1" });
  assert.deepEqual(room.savedQueue, [{ id: "ccccccccccc", queueEntryId: "e1", queueSource: "user" }]);
  assert.equal((await connection.db.collection("jamRooms").findOne({ _id: "s" })).savedTrack, null);
  assert.match(run(), /userData: 0 to clean/);
});
