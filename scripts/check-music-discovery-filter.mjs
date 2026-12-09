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

test("mixes, sets and radio streams never show, even when the search asks for them", () => {
  assert.equal(isDiscoveryMusicCandidate(track("Drake 2025 MIX Best Collection", 6198), "drake mix"), false);
  assert.equal(isDiscoveryMusicCandidate(track("Drake - God's plan 1 hour", 3543), "god's plan 1 hour"), false);
  assert.equal(isDiscoveryMusicCandidate(track("Thriller (Full Album)", 2520), "thriller full album"), false);
  for (const title of [
    "BEST DRUM & BASS SET 2023 | Andromedik, Blaine Stranger",
    "Drum & Bass 24/7 Radio \u{1F534} Live | Non-Stop DNB",
    "Liquid Drum & Bass Sessions 2020 Vol 39",
    "Liquid Drum and Bass Mix #107",
    "PARADISE | Liquid DnB/Jungle Mix to Relax",
    "stop scrolling, your daily dose of drum and bass",
    "DnB Radio 24/7 \u2022 Jungle Radio",
  ]) assert.equal(isDiscoveryMusicCandidate(track(title, 0)), false, title);
  // Song-length versions and songs that merely contain these words stay.
  assert.equal(isDiscoveryMusicCandidate(track("Fisher - Losing It (Extended Mix)", 390)), true);
  assert.equal(isDiscoveryMusicCandidate(track("Queen - Radio Ga Ga (Official Video)", 350)), true);
  assert.equal(isDiscoveryMusicCandidate(track("Adele - Set Fire to the Rain", 242)), true);
  for (const title of ['Boom Bap Beat "STREET CLASSIC" | Free Type Beat 2026', "Instrumental HipHop - Rap Beat", "Mf Doom X Soul Boom Bap Type Beat Keep Me"])
    assert.equal(isDiscoveryMusicCandidate(track(title, 180)), false, title);
  assert.equal(isDiscoveryMusicCandidate(track("Michael Jackson - Beat It", 258)), true);
  for (const title of ["Eminem - Go To Sleep", "BZRP Music Sessions, Vol. 53", "Loop", "Beat It (Instrumental)"])
    assert.equal(isDiscoveryMusicCandidate(track(title, 220)), true, title);
  assert.equal(isDiscoveryMusicCandidate(track("Rain sounds to sleep", 0)), false);
  assert.equal(isDiscoveryMusicCandidate(track("That Ol' Boom Bap", 200, "Apathy")), true);
  assert.equal(isDiscoveryMusicCandidate(track("J. Cole - Drum n Bass (Official Audio)", 200)), true);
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

test("a YouTube Mix becomes playable similar songs without the seed", async () => {
  const { normalizeYoutubeMix } = await import("../src/utils/youtubeMix.mjs");
  const row = (videoId, title, byline, length) => ({ playlistPanelVideoRenderer: {
    videoId, title: { simpleText: title }, shortBylineText: { runs: [{ text: byline }] }, lengthText: { simpleText: length },
    thumbnail: { thumbnails: [{ url: `https://i.ytimg.com/vi/${videoId}/default.jpg` }] },
  } });
  const data = { contents: { twoColumnWatchNextResults: { playlist: { playlist: { contents: [
    row("xpVfcZ0ZcFM", "Drake - God's Plan", "Drake", "5:57"),
    row("AAAAAAAAAAA", "Sicko Mode", "Travis Scott - Topic", "5:12"),
    row("BBBBBBBBBBB", "Post Malone - Sunflower", "Post Malone", "2:42"),
    row("bad", "Broken", "Nobody", "1:00"),
    row("AAAAAAAAAAA", "Sicko Mode", "Travis Scott - Topic", "5:12"),
  ] } } } } };
  assert.deepEqual(normalizeYoutubeMix("xpVfcZ0ZcFM", data).map((item) => [item.id, item.channel, item.duration]), [
    ["AAAAAAAAAAA", "Travis Scott", 312],
    ["BBBBBBBBBBB", "Post Malone", 162],
  ]);
  assert.deepEqual(normalizeYoutubeMix("x", null), []);
});

test("YouTube Music rows become search items; rows without a video id or title are dropped", async () => {
  const { musicRowsToSearchItems } = await import("../src/utils/musicSearchRows.mjs");
  const items = musicRowsToSearchItems([
    { id: "dQw4w9WgXcQ", title: "Song", artists: [{ name: "A", channel_id: "UC1" }, { name: "B" }], duration: { seconds: 213 } },
    { id: "abcdefghijk", title: "Video row", authors: [{ name: "C" }] },
    { id: "MPREb_album_browse_id", title: "Not a video" },
    { id: "zzzzzzzzzzz", title: "" },
  ]);
  assert.deepEqual(items.map((item) => [item.id.videoId, item.snippet.channelTitle, item.snippet.channelId, item.contentDetails.duration]),
    [["dQw4w9WgXcQ", "A, B", "UC1", "PT213S"], ["abcdefghijk", "C", "", "PT0S"]]);
});
