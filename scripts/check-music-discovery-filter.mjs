import assert from "node:assert/strict";
import test from "node:test";
import {
  filterDiscoveryMusicResults,
  isDiscoveryMusicCandidate,
  isMusicPlaybackCandidate,
} from "../src/utils/officialMusicSearch.mjs";

const track = (title, duration = 200, channel = "Artist") => ({ title, duration, channel });

test("discovery keeps real songs and drops mixes, loops, clips and reactions", () => {
  // Shapes taken from a live fallback search for "drake god's plan".
  const results = [
    track("God's Plan", 124, "Drake - Topic"),
    track("Drake - God's Plan (Official Music Video)", 255, "The Recordings LLC"),
    track("Drake - God's Plan (Clean)", 201, "Sir Sammy"),
    track("Drake 2025 MIX Best Collection - God's Plan, Which One, NOKIA, She Will", 6198, "LANNYA"),
    track("Drake - God's plan (clean) 1 hour", 3543, "PlaguerdocMusic"),
    track("Drake - God's Plan (1Hour/Lyrics)", 3779, "1Hour Vibes"),
    track("God's Plan Drake Live Concert #concert", 46, "Concert Hopz"),
    track("Drake - Gods Plan (432hz)", 199, "TranscedenceRealm"),
    track("Top Hits Hip Hop Songs 2024:Laugh Now Cry Later - Drake feat. Lil Durk [Lyrics]", 791, "Hits"),
    track("FIRST TIME HEARING Drake - God's Plan", 600, "Mike"),
    track("Drake - God's Plan", 210, "TheReactKings"),
    track("Producer Breaks Down Drake - God's Plan", 480, "Studio"),
  ];
  const kept = filterDiscoveryMusicResults(results, "drake god's plan").map((item) => item.title);
  assert.deepEqual(kept, [
    "God's Plan",
    "Drake - God's Plan (Official Music Video)",
    "Drake - God's Plan (Clean)",
  ]);
});

test("asking for long or short forms still finds them", () => {
  assert.equal(isDiscoveryMusicCandidate(track("Drake 2025 MIX Best Collection", 6198), "drake mix"), true);
  assert.equal(isDiscoveryMusicCandidate(track("Drake - God's plan 1 hour", 3543), "god's plan 1 hour"), true);
  assert.equal(isDiscoveryMusicCandidate(track("Thriller (Full Album)", 2520), "thriller full album"), true);
  assert.equal(isDiscoveryMusicCandidate(track("Intro", 45), "drake intro"), true);
  assert.equal(isDiscoveryMusicCandidate(track("Reacting to Drake", 300, "TheReactKings"), "drake reaction"), false);
});

test("playback stays lenient for tracks the user saved or picked", () => {
  assert.equal(isMusicPlaybackCandidate(track("Drake - God's plan (clean) 1 hour", 3543)), true);
  assert.equal(isMusicPlaybackCandidate(track("Short song", 40)), true);
  assert.equal(isMusicPlaybackCandidate(track("Drake reacts to fans")), false);
});

test("unknown durations are not dropped for length alone", () => {
  assert.equal(isDiscoveryMusicCandidate({ title: "Song", channel: "Artist" }, "song"), true);
  assert.equal(isDiscoveryMusicCandidate(track("Song", 0), "song"), true);
});

test("YouTube Music radio becomes playable similar songs without the seed", async () => {
  const { normalizeMusicUpNext } = await import("../src/utils/artistMusicCatalog.mjs");
  const panel = {
    title: { text: "God's Plan Radio" },
    contents: [
      { video_id: "mR-xguLSWmA", title: { text: "God's Plan" }, artists: [{ name: "Drake", channel_id: "UCByOQJjav0CUDwxCk-jVNRQ" }], duration: { seconds: 199 } },
      { video_id: "AAAAAAAAAAA", title: { text: "Sicko Mode" }, artists: [{ name: "Travis Scott" }], duration: { seconds: 312 } },
      { video_id: "BBBBBBBBBBB", title: { text: "Laugh Now Cry Later" }, artists: [{ name: "Drake" }, { name: "Lil Durk" }], duration: { text: "4:21" } },
      { primary: { video_id: "CCCCCCCCCCC", title: { text: "Rich Flex" }, author: { name: "Drake & 21 Savage" }, duration: { seconds: 239 } } },
      { video_id: "bad", title: { text: "Broken" } },
      { video_id: "AAAAAAAAAAA", title: { text: "Sicko Mode" }, artists: [{ name: "Travis Scott" }] },
    ],
  };
  const { upnext, tracks } = normalizeMusicUpNext("mR-xguLSWmA", panel);
  assert.equal(upnext.title, "God's Plan Radio");
  assert.deepEqual(tracks.map((item) => [item.id, item.channel, item.duration]), [
    ["AAAAAAAAAAA", "Travis Scott", 312],
    ["BBBBBBBBBBB", "Drake, Lil Durk", 261],
    ["CCCCCCCCCCC", "Drake & 21 Savage", 239],
  ]);
});
