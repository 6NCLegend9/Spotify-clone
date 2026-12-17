import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mergeUnique, planAccountRestore, RESTORE_LIMITS, RestoreFileError } from "../src/utils/accountRestore.mjs";

const id = (n) => `abcdefghij${n}`.slice(-11).padStart(11, "x");
const exportFile = (profile = {}, playlists = []) => ({ formatVersion: 2, account: { email: "victim@example.com", userName: "Someone" }, profile, playlists });

test("rejects files that are not HeyKasa exports", () => {
  for (const bad of [null, [], "x", {}, { formatVersion: 99 }]) {
    assert.throws(() => planAccountRestore(bad), RestoreFileError);
  }
});

test("keeps only valid ids and bounded, de-duplicated lists", () => {
  const plan = planAccountRestore(exportFile({
    favourites: ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "bad id", 7, "<script>", ...Array.from({ length: 600 }, (_, n) => `v${String(n).padStart(10, "0")}`)],
    searches: [" lo-fi ", "LO-FI", "x".repeat(500), 12],
    notInterested: ["dQw4w9WgXcQ", "$where"],
    followedArtistsMeta: [{ name: "Artist", channelId: "UC" + "a".repeat(22), thumbnail: "javascript:alert(1)" }, { name: "Bad", channelId: "evil" }],
  }));
  assert.equal(plan.favourites[0], "dQw4w9WgXcQ");
  assert.equal(plan.favourites.length, RESTORE_LIMITS.favourites);
  assert.ok(plan.favourites.every((v) => /^[A-Za-z0-9_-]{11}$/.test(v)));
  assert.deepEqual(plan.searches, ["lo-fi", "x".repeat(100)]);
  assert.deepEqual(plan.notInterested, ["dQw4w9WgXcQ"]);
  assert.equal(plan.followedArtistsMeta.length, 1);
  assert.equal(plan.followedArtistsMeta[0].thumbnail, "");
});

test("history is cleaned and future dates are not trusted", () => {
  const plan = planAccountRestore(exportFile({
    songHistory: [
      { id: "dQw4w9WgXcQ", title: "t".repeat(500), playedAt: "2030-01-01", thumbnail: "https://i.ytimg.com/vi/x/a.jpg", extra: "$set" },
      { id: "nope" },
    ],
  }));
  assert.equal(plan.history.length, 1);
  assert.equal(plan.history[0].title.length, 200);
  assert.equal(plan.history[0].playedAt, new Date(0).toISOString());
  assert.equal(plan.history[0].extra, undefined);
  assert.equal(plan.history[0].thumbnail, "https://i.ytimg.com/vi/x/a.jpg");
});

test("settings keep valid values and never restore consent choices", () => {
  const plan = planAccountRestore(exportFile({
    settings: { crossfadeSeconds: 4, captions: "yes", masterVolume: 9, discordPresenceConsent: true, listeningInsights: true, syncedLyrics: false },
  }));
  assert.deepEqual(plan.settings, { crossfadeSeconds: 4, syncedLyrics: false });
});

test("playlists drop ids, owners and collaborators and keep their content", () => {
  const plan = planAccountRestore(exportFile({}, [
    { id: "64b000000000000000000001", user: "someone-else", collaborators: ["x"], likedBy: ["y"], name: "  Road trip  ",
      description: "d", songs: ["dQw4w9WgXcQ", "dQw4w9WgXcQ", "bad"], visibility: "public", category: "rap",
      coverImage: "data:image/svg+xml;base64,AAAA", pinned: "yes" },
    { name: "\u0000" },
    { name: "x".repeat(200), songs: [] },
  ]));
  assert.equal(plan.playlists.length, 2);
  const [first, second] = plan.playlists;
  assert.deepEqual(Object.keys(first).sort(), ["category", "coverImage", "description", "folder", "mix", "name", "pinned", "smartShuffle", "songAddedAt", "songs", "subgenre", "visibility"]);
  assert.equal(first.name, "Road trip");
  assert.deepEqual(first.songs, ["dQw4w9WgXcQ", "dQw4w9WgXcQ"]);
  assert.equal(first.category, "Hip-Hop");
  assert.equal(first.coverImage, "");
  assert.equal(first.pinned, false);
  assert.deepEqual(first.mix, { style: "off", bars: 2 }, "a playlist without a mix restores with Mix off");
  assert.equal(second.name.length, 80);
});

test("a playlist's mix survives export and import; a bad one restores as off", () => {
  const plan = planAccountRestore(exportFile({}, [
    { name: "Mixed", songs: [], mix: { style: "rise", bars: 4, extra: 1 } },
    { name: "Broken", songs: [], mix: { style: "loud", bars: 3 } },
  ]));
  assert.deepEqual(plan.playlists[0].mix, { style: "rise", bars: 4 });
  assert.deepEqual(plan.playlists[1].mix, { style: "off", bars: 2 });
});

test("liked playlists accept only object ids; account fields are ignored", () => {
  const plan = planAccountRestore(exportFile({ likedPlaylists: ["64b000000000000000000001", { $gt: "" }, "x"] }));
  assert.deepEqual(plan.likedPlaylistIds, ["64b000000000000000000001"]);
  assert.equal(JSON.stringify(plan).includes("victim@example.com"), false);
});

test("merge keeps existing items first and respects the cap", () => {
  assert.deepEqual(mergeUnique(["a", "b"], ["b", "c", "d"], 3), ["a", "b", "c"]);
  assert.deepEqual(mergeUnique(undefined, ["A", "a"], 5, (v) => v.toLowerCase()), ["A"]);
});

test("delete needs the permanence box and DELETE on the server", () => {
  const route = readFileSync(new URL("../src/app/api/deleteAccount/route.js", import.meta.url), "utf8");
  assert.match(route, /body\.confirm !== "DELETE" \|\| body\.acknowledged !== true/);
  const form = readFileSync(new URL("../src/components/DeleteAccountForm.jsx", import.meta.url), "utf8");
  assert.match(form, /body: \{ confirm: confirmText, acknowledged \}/);
});

test("saved song transitions restore from the export, bad entries dropped", () => {
  const plan = planAccountRestore(exportFile({
    transitions: [
      { from: "dQw4w9WgXcQ", to: "hTWKbfoikeg", style: "blend", bars: 4 },
      { from: "bad", to: "hTWKbfoikeg", style: "blend", bars: 4 },
      { from: "dQw4w9WgXcQ", to: "hTWKbfoikeg", style: "loud", bars: 4 },
      { from: "dQw4w9WgXcQ", to: "hTWKbfoikeg", style: "fade", bars: 3 },
      "x",
    ],
  }));
  assert.deepEqual(plan.transitions, [{ from: "dQw4w9WgXcQ", to: "hTWKbfoikeg", style: "blend", bars: 4 }]);
  assert.deepEqual(planAccountRestore(exportFile({})).transitions, []);
});

test("not-interested: restore and the feedback write keep the same 500-song cap", async () => {
  const { RESTORE_LIMITS } = await import("../src/utils/accountRestore.mjs");
  const { MAX_NOT_INTERESTED, updateFeedback } = await import("../src/utils/recommendationFeedback.mjs");
  assert.equal(MAX_NOT_INTERESTED, 500);
  assert.equal(RESTORE_LIMITS.notInterested, MAX_NOT_INTERESTED);
  const ids = Array.from({ length: 500 }, (_, i) => `id${String(i).padStart(9, "0")}`);
  const { notInterested } = updateFeedback({ notInterested: ids }, "notInterested", "newest00001", false);
  assert.equal(notInterested.length, 500, "a restored full list is not cut to 200 by the next click");
  assert.deepEqual([notInterested[0], notInterested.at(-1)], [ids[1], "newest00001"]);
  const { snoozedTracks } = updateFeedback({ snoozedTracks: ids.slice(0, 200) }, "snoozedTracks", "newest00001", false);
  assert.equal(snoozedTracks.length, 200);
});
