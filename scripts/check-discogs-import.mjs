import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { credits, insertMissing, preflight } from "./catalog/import-discogs.mjs";

const song = {
  _id: "1234567890Q", source: "discogs", discogsMasterId: 123,
  artists: [{ name: "Example" }], title: "A Song", album: { year: 2010 },
  durationSec: 180, genres: ["pop"], popularity: 0, isVideo: true,
  dead: [], alternates: [], broken: false,
};

test("dry run checks the exact input before opening a database", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heykasa-discogs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "songs.ndjson");
  const save = (...rows) => {
    const bytes = rows.map((r) => JSON.stringify(r) + "\n").join("");
    writeFileSync(file, bytes);
    return { songsSha256: createHash("sha256").update(bytes).digest("hex"), count: rows.length };
  };
  const valid = save(song);
  const plan = await preflight(file, valid, false);
  assert.equal(plan.count, 1);
  assert.equal(plan.dated, 1);
  assert.equal(plan.extra.length, 0);
  const duplicate = save(song, song);
  await assert.rejects(preflight(file, valid, false), /checksum/);
  await assert.rejects(preflight(file, duplicate, false), /Duplicate/);
  await assert.rejects(preflight(file, save({ ...song, source: "wikidata" }), false), /Unexpected/);
  await assert.rejects(preflight(file, save({ ...song, title: "" }), false), /title/);
});

test("public credits and the optional Wikidata supplement are schema valid", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heykasa-credits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "songs.ndjson");
  writeFileSync(file, "");
  const plan = await preflight(file, { songsSha256: createHash("sha256").digest("hex"), count: 0 }, true);
  assert.equal(credits().artists.size, 7917);
  assert.equal(plan.count, 1234);
  assert.ok(plan.extra.every((row) => row.source === "wikidata" && row.album.year >= 2020));
});

test("replaying skips existing songs and alternate links, preserving playback flags", async () => {
  const previous = { _id: "1234567890A", broken: true, alternates: ["1234567890I"] };
  const records = [previous];
  const collection = {
    find(filter) {
      assert.ok(filter.$or[1].alternates.$in.length > 0);
      return records;
    },
    async insertMany(rows) {
      records.push(...rows);
      return { insertedCount: rows.length };
    },
    async countDocuments(filter) {
      return records.filter((s) => filter._id.$in.includes(s._id)).length;
    },
  };
  const rows = [song, { ...song, _id: previous._id }, { ...song, _id: previous.alternates[0] }];
  const now = new Date();
  assert.equal(await insertMissing(collection, rows, true, now), 1);
  assert.equal(await insertMissing(collection, rows, true, now), 0);
  assert.equal(records.length, 2);
  assert.equal(records[1].fetchedAt, now);
  assert.equal(previous.broken, true);
});
