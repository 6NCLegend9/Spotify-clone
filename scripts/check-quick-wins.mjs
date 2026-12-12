import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  SLEEP_TIMER_MINUTES, clearSleepTimer, setSleepTimerEndOfTrack, setSleepTimerMinutes, sleepTimerLabel,
  sleepTimerState, subscribeSleepTimer, takeEndOfTrackSleepTimer, takeExpiredSleepTimer,
} from "../src/utils/sleepTimer.mjs";
import { groupLibraryFolders, libraryFolderNames, sortLibraryItems } from "../src/utils/libraryPresentation.mjs";
import { isAndroidApp } from "../src/utils/saveFile.mjs";
import { songShareUrl } from "../src/utils/shareCard.mjs";

test("sleep timer counts down by the clock and fires once", () => {
  const seen = [];
  const stop = subscribeSleepTimer((state) => seen.push(state));
  setSleepTimerMinutes(15, 1_000);
  assert.equal(sleepTimerLabel(sleepTimerState(), 1_000), "Sleep timer: 15 min left");
  assert.equal(sleepTimerLabel(sleepTimerState(), 1_000 + 14 * 60_000 + 1), "Sleep timer: 1 min left");
  assert.equal(takeExpiredSleepTimer(1_000 + 15 * 60_000 - 1), false);
  assert.equal(takeExpiredSleepTimer(1_000 + 15 * 60_000), true);
  assert.equal(takeExpiredSleepTimer(1_000 + 16 * 60_000), false, "only once");
  assert.equal(sleepTimerLabel(), "Sleep timer");
  assert.throws(() => setSleepTimerMinutes(7), RangeError);
  assert.ok(SLEEP_TIMER_MINUTES.every((minutes) => minutes > 0));
  stop();
  assert.equal(seen.length, 2);
});

test("end-of-song timer is taken at the track end, and can be cancelled", () => {
  setSleepTimerEndOfTrack();
  assert.equal(sleepTimerLabel(), "Sleep timer: stops after this song");
  assert.equal(takeExpiredSleepTimer(Number.MAX_SAFE_INTEGER), false, "not a minutes timer");
  assert.equal(takeEndOfTrackSleepTimer(), true);
  assert.equal(takeEndOfTrackSleepTimer(), false);
  setSleepTimerEndOfTrack();
  clearSleepTimer();
  assert.equal(takeEndOfTrackSleepTimer(), false);
});

test("the player stops at the end of the song and skips the crossfade", () => {
  const player = readFileSync(new URL("../src/components/MusicPlayer/YouTubePlayer.jsx", import.meta.url), "utf8");
  assert.match(player, /if \(takeEndOfTrackSleepTimer\(\)\) \{\s*dispatch\(playPause\(false\)\);\s*return;/);
  assert.match(player, /if \(!nextVideo \|\| sleepTimerState\(\)\.endOfTrack\) return;/);
});

const playlist = (id, folder, updatedAt, extra = {}) => ({ id, type: "playlist", title: `List ${id}`, folder, updatedAt, createdAt: updatedAt, ...extra });

test("library folders collapse and open", () => {
  const items = [
    { id: "liked", type: "liked", title: "Liked Songs", pinned: true },
    playlist("a", "Gym", "2026-01-01"), playlist("b", "Gym", "2026-03-01", { pinned: true }),
    playlist("c", "", "2026-02-01"), playlist("d", "Chill", "2026-01-15"),
  ];
  const top = sortLibraryItems(groupLibraryFolders(items), "recents");
  assert.deepEqual(top.map((item) => item.id), ["folder:Gym", "liked", "c", "folder:Chill"]);
  const gym = top[0];
  assert.equal(gym.meta, "Folder • 2 playlists");
  assert.equal(gym.updatedAt, "2026-03-01");
  assert.equal(gym.pinned, true);
  assert.deepEqual(groupLibraryFolders(items, "Gym").map((item) => item.id), ["a", "b"]);
  assert.deepEqual(libraryFolderNames(items), ["Chill", "Gym"]);
});

test("share links and Android saving", () => {
  assert.equal(songShareUrl("dQw4w9WgXcQ").endsWith("/song/dQw4w9WgXcQ"), true);
  assert.equal(isAndroidApp("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile HayKasaAndroid/1.2.0"), true);
  assert.equal(isAndroidApp("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile"), false);
  const java = readFileSync(new URL("../android/app/src/main/java/app/haykasa/android/DataUrlDownload.java", import.meta.url), "utf8");
  assert.match(java, /data:image\/png;base64,/);
  assert.match(java, /data:application\/json;base64,/);
  assert.match(java, /MAX_BYTES = 16 \* 1024 \* 1024/);
});

test("folder names stay private and validated", () => {
  const route = readFileSync(new URL("../src/app/api/userPlaylists/route.js", import.meta.url), "utf8");
  assert.match(route, /action === "folder"/);
  assert.match(route, /displayName\(value, 40\)/);
  const serializer = readFileSync(new URL("../src/utils/playlistThemes.js", import.meta.url), "utf8");
  assert.match(serializer, /folder: userId && String\(obj\.user\?\._id \?\? obj\.user\) === String\(userId\)/);
});
