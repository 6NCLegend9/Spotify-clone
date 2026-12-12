import assert from "node:assert/strict";
import test from "node:test";
import { dumpRow, youtubeChannel, youtubeVideoId } from "./catalog/youtubeLinks.mjs";

test("YouTube video links in every form MusicBrainz and Wikidata use", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "http://youtube.com/watch?feature=share&v=dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM",
    "https://youtu.be/dQw4w9WgXcQ?t=10",
    "https://m.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
  ]) assert.equal(youtubeVideoId(url), "dQw4w9WgXcQ", url);
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQX",
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/channel/UC1234567890123456789012",
    "https://evil.example/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "",
  ]) assert.equal(youtubeVideoId(url), "", url);
});

test("YouTube channel links keep the UC id when there is one", () => {
  assert.deepEqual(youtubeChannel("https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw"), { channelId: "UCuAXFkgsw1L7xaCfnd5JJOw" });
  assert.deepEqual(youtubeChannel("https://www.youtube.com/@rickastley"), { channelId: "" });
  assert.equal(youtubeChannel("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
});

test("MusicBrainz dump rows: tabs, nulls and escapes", () => {
  assert.deepEqual(dumpRow("1\t\\N\ta\\tb\\\\c"), ["1", null, "a\tb\\c"]);
});

test("catalog songs keep the track shape the pages already use", async () => {
  const { catalogTrack, requestQueryKey, songSearchPipeline, isMbid } = await import("../src/utils/catalogShape.mjs");
  const mbid = "5b11f4ce-a62d-471e-81fc-a69a8278c7da";
  assert.deepEqual(
    catalogTrack({ _id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", artists: [{ name: "Rick Astley", mbid }],
      album: { title: "Whenever You Need Somebody", year: 1987 }, durationSec: 213 }),
    { id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", channel: "Rick Astley", channelId: mbid,
      artists: [{ name: "Rick Astley", channelId: mbid }], description: "Whenever You Need Somebody", publishedAt: "1987",
      thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", duration: 213 },
  );
  // An alternate video keeps the ID the library asked for.
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x" }, "bbbbbbbbbbb").thumbnail, "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg");
  assert.equal(catalogTrack({ _id: "aaaaaaaaaaa", title: "x" }).channel, "");
  assert.equal(requestQueryKey("  Daft   PUNK – One More Time "), "daft punk – one more time");
  assert.equal(isMbid(mbid), true);
  assert.equal(isMbid("UCuAXFkgsw1L7xaCfnd5JJOw"), false);
  const [{ $search }, { $limit }] = songSearchPipeline("x".repeat(500), 999);
  assert.equal($search.compound.should[0].text.query.length, 100);
  assert.equal($limit, 50);
  assert.deepEqual($search.compound.mustNot, [{ equals: { path: "broken", value: true } }]);
});
