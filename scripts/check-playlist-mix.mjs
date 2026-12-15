// Playlist Mix: the saved shape, what the player resolves for a song change, and where it is wired.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_CROSSFADE_SECONDS } from "../src/utils/crossfade.mjs";
import { DEFAULT_MIX, MIX_STYLES, activeTransition, parsePlaylistMix, resolveTransition } from "../src/utils/transitions.mjs";
import { normalizePlaybackSnapshot } from "../src/utils/playbackSnapshot.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("a playlist mix is a known style and bar count; anything else is rejected", () => {
  assert.deepEqual(MIX_STYLES, ["off", "auto", "fade", "rise", "blend"]);
  assert.deepEqual(DEFAULT_MIX, { style: "off", bars: 2 });
  assert.deepEqual(parsePlaylistMix({ style: "rise", bars: 4, extra: true }), { style: "rise", bars: 4 }, "only the known fields come through");
  for (const bad of [null, "auto", { style: "auto" }, { bars: 2 }, { style: "loud", bars: 2 }, { style: "auto", bars: 3 }, { style: "auto", bars: "2" }, { style: "off" }]) {
    assert.equal(parsePlaylistMix(bad), null, JSON.stringify(bad));
  }
});

test("resolution order: per-pair override, then the playlist mix, then the global style", () => {
  const settings = { transitionStyle: "fade" };
  assert.deepEqual(activeTransition({ pair: { style: "blend", bars: 1 }, playlistMix: { style: "rise", bars: 4 }, settings }), { style: "blend", bars: 1, override: true });
  assert.deepEqual(activeTransition({ pair: null, playlistMix: { style: "rise", bars: 4 }, settings }), { style: "rise", bars: 4, override: true });
  assert.deepEqual(activeTransition({ playlistMix: { style: "off", bars: 4 }, settings }), { style: "fade", bars: undefined, override: false }, "off adds nothing");
  assert.deepEqual(activeTransition({ playlistMix: { style: "nope", bars: 2 }, settings }), { style: "fade", bars: undefined, override: false }, "a bad mix is ignored");
  assert.deepEqual(activeTransition({ settings }), { style: "fade", bars: undefined, override: false });
  assert.deepEqual(activeTransition({}), { style: undefined, bars: undefined, override: false });
});

test("a playlist mix plays even when the global crossfade is off, like a per-pair override", () => {
  const withMix = resolveTransition({ ...activeTransition({ playlistMix: { style: "blend", bars: 2 } }), from: { bpm: 120 }, to: {}, fallbackSeconds: 0 });
  assert.deepEqual(withMix, { style: "blend", seconds: 4 }, "2 bars at 120 BPM");
  const unknownTempo = resolveTransition({ ...activeTransition({ playlistMix: { style: "rise", bars: 1 } }), from: {}, to: {}, fallbackSeconds: 0 });
  assert.deepEqual(unknownTempo, { style: "rise", seconds: DEFAULT_CROSSFADE_SECONDS });
  const off = resolveTransition({ ...activeTransition({ playlistMix: { style: "off", bars: 1 }, settings: { transitionStyle: "rise" } }), from: {}, to: {}, fallbackSeconds: 0 });
  assert.equal(off.seconds, 0, "with Mix off and crossfade off, nothing overlaps");
});

test("the playing playlist's mix rides with the playback context and survives a restore", () => {
  const snapshot = normalizePlaybackSnapshot({ playbackContext: { type: "playlist", id: "abc", name: "Road trip", mix: { style: "rise", bars: 4 } } });
  assert.deepEqual(snapshot.playbackContext, { type: "playlist", id: "abc", name: "Road trip", mix: { style: "rise", bars: 4 } });
  assert.deepEqual(normalizePlaybackSnapshot({ playbackContext: { type: "playlist", id: "abc", mix: { style: "x" } } }).playbackContext, { type: "playlist", id: "abc" }, "a bad mix is dropped");
});

test("the player, the playlist page, the model and the routes carry the mix", () => {
  const player = read("src/components/MusicPlayer/YouTubePlayer.jsx");
  assert.match(player, /activeTransition\(\{ pair, playlistMix: context\?\.type === "playlist" \? context\.mix : null, settings: state\.settings \}\)/);
  const slice = read("src/redux/features/playerSlice.js");
  assert.match(slice, /const mix = parsePlaylistMix\(value\.mix\);/, "the context keeps a valid mix");
  assert.match(slice, /setPlaybackContextMix/, "a mix change while the playlist plays reaches the player");
  const page = read("src/components/Library/PlaylistDetail.jsx");
  assert.match(page, /mix: isLiked \? undefined : collection\?\.mix \}/, "starting a playlist passes its mix");
  assert.match(page, /\{isOwner && !isLiked && collection && <PlaylistMix /, "owner-only chip");
  const chip = read("src/components/Library/PlaylistMix.jsx");
  assert.match(chip, /`Mix: \$\{NAMES\[mix\.style\]\} · \$\{mix\.bars\}/);
  assert.match(chip, /On phones, songs fade instead of overlapping\./);
  assert.match(chip, /updatePlaylist\(playlistId, "mix", next\)/);
  assert.match(chip, /toast\.error\(/, "rollback tells the owner");
  assert.match(read("src/models/Playlist.js"), /mix: \{\s*style: \{ type: String, enum: MIX_STYLES, default: DEFAULT_MIX\.style \},\s*bars: \{ type: Number, enum: BAR_CHOICES, default: DEFAULT_MIX\.bars \},/);
  const route = read("src/app/api/userPlaylists/route.js");
  assert.match(route, /action === "mix"\) \{\s*const mix = parsePlaylistMix\(value\);\s*if \(!mix\) \{/, "PATCH validates the mix");
  assert.match(read("src/utils/playlistThemes.js"), /mix: parsePlaylistMix\(obj\.mix\) \|\| \{ \.\.\.DEFAULT_MIX \}/, "serialized playlists always carry a mix");
  assert.match(read("src/app/api/account/export/route.js"), /mix: playlist\.mix,/);
  assert.match(read("src/utils/accountRestore.mjs"), /mix: parsePlaylistMix\(playlist\.mix\) \|\| \{ \.\.\.DEFAULT_MIX \}/);
});

test("a snapshot saved by an older build restores without its removed player fields", async () => {
  const { readPlaybackSnapshot } = await import("../src/utils/playbackSnapshot.mjs");
  const { applyExplicitContentPolicy } = await import("../src/utils/explicitContent.mjs");
  const saved = { version: 2, owner: "guest", savedAt: 1000, position: 12,
    youtubeVideo: { id: "dQw4w9WgXcQ", title: "Song" }, youtubeQueue: [{ id: "dQw4w9WgXcQ", title: "Song" }],
    activeSong: { id: "old", name: "Explicit" }, currentSongs: [{ id: "old", name: "Explicit" }], isActive: true };
  const storage = { getItem: () => JSON.stringify(saved) };
  const snapshot = readPlaybackSnapshot(storage, "guest", 2000);
  assert.equal(snapshot.youtubeVideo.id, "dQw4w9WgXcQ");
  for (const key of ["activeSong", "currentSongs", "isActive"]) assert.equal(key in snapshot, false, key);
  // State that still carries the old keys is left alone: they no longer stop or filter anything.
  const player = { ...snapshot, isPlaying: true, activeSong: saved.activeSong, currentSongs: saved.currentSongs };
  assert.equal(applyExplicitContentPolicy(player, false), player);
});
