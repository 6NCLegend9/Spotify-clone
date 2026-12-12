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
