import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_YEAR_TRACKS, addToYearStats, topArtists, yearSummary } from "../src/utils/yourYear.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const at = (iso) => Date.parse(iso);
const play = (id, seconds, iso) => ({ id, listenedSeconds: seconds, endedAt: at(iso) });

test("Your Year adds up minutes, songs and months per year", () => {
  let stats = [];
  stats = addToYearStats(stats, play("aaaaaaaaaaa", 180, "2026-03-02T10:00:00Z"));
  stats = addToYearStats(stats, play("aaaaaaaaaaa", 200, "2026-03-09T10:00:00Z"));
  stats = addToYearStats(stats, play("bbbbbbbbbbb", 600, "2026-07-01T10:00:00Z"));
  stats = addToYearStats(stats, play("ccccccccccc", 60, "2025-12-31T23:00:00Z"));
  const year = yearSummary(stats, 2026);
  assert.equal(year.minutes, Math.floor(980 / 60));
  assert.equal(year.plays, 3);
  assert.equal(year.songs, 2);
  assert.equal(year.busiestMonth, 6, "July has the most minutes");
  assert.deepEqual(year.topTracks.map((track) => track.id), ["bbbbbbbbbbb", "aaaaaaaaaaa"]);
  assert.equal(yearSummary(stats, 2025).plays, 1);
  assert.equal(yearSummary(stats, 2024).plays, 0);
});

test("Your Year keeps two years and a bounded song list", () => {
  let stats = [];
  for (const year of [2023, 2024, 2025, 2026]) stats = addToYearStats(stats, play("aaaaaaaaaaa", 60, `${year}-05-05T00:00:00Z`));
  assert.deepEqual(stats.map((entry) => entry.year), [2026, 2025]);
  for (let index = 0; index < MAX_YEAR_TRACKS + 20; index += 1) stats = addToYearStats(stats, play(String(index).padStart(11, "x"), index + 1, "2026-06-06T00:00:00Z"));
  assert.equal(stats[0].tracks.length, MAX_YEAR_TRACKS);
  assert.equal(addToYearStats(stats, { id: "", endedAt: Date.now() }), stats, "bad input changes nothing");
});

test("top artists add up minutes across their songs", () => {
  const artists = topArtists([{ id: "a", minutes: 10, plays: 2 }, { id: "b", minutes: 5, plays: 1 }, { id: "c", minutes: 12, plays: 1 }],
    [{ id: "a", channel: "Nova" }, { id: "b", channel: "Nova" }, { id: "c", channel: "Kite" }]);
  assert.deepEqual(artists.map((artist) => [artist.name, artist.minutes]), [["Nova", 15], ["Kite", 12]]);
});

test("Your Year follows the listening insights switch", () => {
  assert.match(read("src/app/api/playEvent/route.js"), /changes\.yearStats = addToYearStats\(current\.yearStats, observation\)/);
  assert.match(read("src/app/api/playEvent/route.js"), /\$set: \{ listeningEvents: \[\], yearStats: \[\] \}/);
  assert.match(read("src/app/api/settings/route.js"), /listeningInsights === false \? \{ listeningEvents: \[\], yearStats: \[\] \}/);
  assert.match(read("src/app/api/your-year/route.js"), /yearSummary\(enabled \? userData\.yearStats : \[\], year\)/);
});
