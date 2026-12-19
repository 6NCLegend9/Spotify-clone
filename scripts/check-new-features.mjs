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
  // Catalog tracks join every credit in channel; minutes go to the first credited artist.
  const collab = { id: "d", channel: "Nova, Kite", artists: [{ name: "Nova", channelId: "" }, { name: "Kite", channelId: "" }] };
  assert.deepEqual(topArtists([{ id: "a", minutes: 10, plays: 2 }, { id: "d", minutes: 3, plays: 1 }], [{ id: "a", channel: "Nova" }, collab])
    .map((artist) => [artist.name, artist.minutes]), [["Nova", 13]]);
});

test("Your Year follows the listening insights switch", () => {
  assert.match(read("src/app/api/playEvent/route.js"), /changes\.yearStats = addToYearStats\(current\.yearStats, observation\)/);
  assert.match(read("src/app/api/playEvent/route.js"), /\$set: \{ listeningEvents: \[\], yearStats: \[\] \}/);
  assert.match(read("src/app/api/settings/route.js"), /listeningInsights === false \? \{ listeningEvents: \[\], yearStats: \[\] \}/);
  assert.match(read("src/app/api/your-year/route.js"), /yearSummary\(enabled \? userData\.yearStats : \[\], year\)/);
});

const { buildKasaMix, mixArtistChoices } = await import("../src/utils/kasaMix.mjs");
const { validatedSettings } = await import("../src/utils/userSettingsValidation.mjs");
const song = (id, channel) => ({ id, title: `Song ${id}`, channel });

test("Kasa Mix follows the blend, length, leave-out list and has no repeats", () => {
  const familiar = Array.from({ length: 40 }, (_, index) => song(`k${index}`, `Known ${index % 4}`));
  const fresh = Array.from({ length: 40 }, (_, index) => song(`n${index}`, `New ${index % 5}`));
  for (const [blend, share] of [["familiar", 0.25], ["balanced", 0.5], ["new", 0.75]]) {
    const mix = buildKasaMix({ familiar, fresh, blend, length: 20, seed: "x" });
    assert.equal(mix.length, 20);
    assert.equal(mix.filter((track) => track.mixReason === "new").length, Math.round(20 * share), blend);
  }
  const mix = buildKasaMix({ familiar: [...familiar, familiar[0]], fresh: [...fresh, familiar[1]], length: 100, skipArtists: ["known 0"], seed: "y" });
  assert.equal(new Set(mix.map((track) => track.id)).size, mix.length, "no song twice");
  assert.equal(mix.some((track) => track.channel === "Known 0"), false, "left-out artist is gone (any letter case)");
  assert.deepEqual(buildKasaMix({ familiar, fresh, seed: "same" }).map((track) => track.id), buildKasaMix({ familiar, fresh, seed: "same" }).map((track) => track.id), "same seed, same mix");
  assert.equal(buildKasaMix({ familiar: [], fresh: [], seed: "z" }).length, 0);
  assert.deepEqual(mixArtistChoices([song("a", "B"), song("b", "A"), song("c", "B")]), ["B", "A"]);
});

test("Kasa Mix treats a catalog collab as its first credited artist", () => {
  const collab = { ...song("w", "Rihanna, Drake"), artists: [{ name: "Rihanna", channelId: "" }, { name: "Drake", channelId: "" }] };
  const familiar = [collab, song("r", "Rihanna"), song("d", "Drake")];
  assert.deepEqual(mixArtistChoices(familiar), ["Rihanna", "Drake"]);
  assert.deepEqual(buildKasaMix({ familiar, skipArtists: ["Rihanna"], seed: "c" }).map((track) => track.id), ["d"], "leaving out Rihanna leaves out her collab");
});

test("Kasa Mix settings are validated", () => {
  const fail = (message) => { throw new Error(message); };
  assert.deepEqual(validatedSettings({ kasaMixBlend: "new", kasaMixLength: 100, kasaMixSkipArtists: [" Nova ", "Nova"] }, fail),
    { kasaMixBlend: "new", kasaMixLength: 100, kasaMixSkipArtists: ["Nova"] });
  for (const bad of [{ kasaMixBlend: "loud" }, { kasaMixLength: 30 }, { kasaMixSkipArtists: "Nova" }, { kasaMixSkipArtists: Array(21).fill("x") }, { kasaMixSkipArtists: [""] }]) {
    assert.throws(() => validatedSettings(bad, fail), Error, JSON.stringify(bad));
  }
});

const { FRIEND_CODE, friendActivity, friendInviteUrl } = await import("../src/utils/friends.mjs");

test("friends only see songs from people who share, and never in private sessions", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const history = [{ id: "aaaaaaaaaaa", title: "Song", channel: "Nova", thumbnail: "t", playedAt: "2026-12-08T11:55:00Z" }];
  assert.equal(friendActivity({ settings: {}, songHistory: history }, now), null, "off by default");
  assert.equal(friendActivity({ settings: { shareListening: true, privateSession: true }, songHistory: history }, now), null);
  assert.deepEqual(friendActivity({ settings: { shareListening: true }, songHistory: history }, now),
    { id: "aaaaaaaaaaa", title: "Song", channel: "Nova", thumbnail: "t", playedAt: "2026-12-08T11:55:00.000Z", live: true });
  assert.equal(friendActivity({ settings: { shareListening: true }, songHistory: [{ ...history[0], playedAt: "2026-12-08T10:00:00Z" }] }, now).live, false);
  assert.equal(friendActivity({ settings: { shareListening: true }, songHistory: [] }, now), null);
  assert.equal(friendInviteUrl("https://heykasa.vercel.app", "abc_DEF-123456789"), "https://heykasa.vercel.app/friends?add=abc_DEF-123456789");
  assert.ok(FRIEND_CODE.test("abcdEFGH12345_-x") && !FRIEND_CODE.test("short") && !FRIEND_CODE.test("abcdEFGH12345_-x?"));
});

test("friend links are private, mutual and cleaned up on account deletion", () => {
  const route = read("src/app/api/friends/route.js");
  assert.match(route, /if \(!isTrustedRequestOrigin\(request\)\) return apiError\("FORBIDDEN"\)/);
  assert.match(route, /isRateLimited\(`friends:\$\{email\}`/);
  assert.match(route, /inviter: \{ name: inviter\.user\.userName/, "only the inviter's name is revealed for a code");
  assert.doesNotMatch(route, /email: /, "never returns email addresses");
  assert.match(route, /\$addToSet: \{ friends: inviter\.user\._id \}/);
  assert.match(route, /\$addToSet: \{ friends: user\._id \}/);
  assert.match(read("src/app/api/deleteAccount/route.js"), /UserData\.updateMany\(\{ friends: user\._id \}, \{ \$pull: \{ friends: user\._id \}/);
  assert.match(read("src/utils/accountRestore.mjs"), /"shareListening"\]\);/, "sharing consent is never restored from a file");
});

test("account deletion removes song requests in the same transaction, as the privacy page says", () => {
  assert.match(read("src/app/api/deleteAccount/route.js"), /SongRequest\.deleteMany\(\{ user: user\._id \}, \{ session \}\)/);
  const privacy = read("src/app/privacy/page.jsx");
  assert.match(privacy, /Song requests: until 30 days after we answer them, or until you delete your account\./);
  assert.match(privacy, /searches, song requests, preferences/, "the deletion section lists song requests");
});

const {
  REMOTE_MAX_QUEUE, REMOTE_STALE_MS, deviceName, liveDevices, playbackTransfer, receivedQueue, remoteCommand, remotePosition, remotePresence,
} = await import("../src/utils/remote.mjs");

test("Remote only passes clean, small messages", () => {
  const device = "11111111-2222-3333-4444-555555555555";
  assert.deepEqual(remotePresence({ deviceId: device, name: " Kitchen ", playing: true, track: { title: "Song", channel: "Nova", thumbnail: "https://evil.example/x.png", extra: 1 }, email: "x" }),
    { deviceId: device, name: "Kitchen", playing: true, track: { id: "", title: "Song", channel: "Nova", thumbnail: "" }, position: 0, duration: 0 });
  assert.equal(remotePresence({ deviceId: "bad id!" }), null);
  assert.equal(remotePresence({ deviceId: device, track: { title: "" } }).track, null);
  const timed = remotePresence({ deviceId: device, track: { id: "dQw4w9WgXcQ", title: "Song" }, position: 61.7, duration: 1e9 });
  assert.deepEqual([timed.track.id, timed.position, timed.duration], ["dQw4w9WgXcQ", 62, 86_400], "whole seconds, at most a day");
  const odd = remotePresence({ deviceId: device, track: { id: "<script>xx", title: "Song" }, position: -5, duration: "200" });
  assert.deepEqual([odd.track.id, odd.position, odd.duration], ["", 0, 0]);
  assert.deepEqual(remoteCommand({ deviceId: device, target: "abcdefgh-1234", action: "next", url: "x" }), { deviceId: device, target: "abcdefgh-1234", action: "next" });
  for (const bad of [{ deviceId: device, target: device, action: "play" }, { deviceId: device, target: "abcdefgh-1234", action: "seek" }, { target: "abcdefgh-1234", action: "play" }]) {
    assert.equal(remoteCommand(bad), null, JSON.stringify(bad));
  }
  const now = 1_000_000;
  const devices = new Map([["me", { deviceId: "me", seenAt: now }], ["old", { deviceId: "old", seenAt: now - REMOTE_STALE_MS - 1 }], ["a", { deviceId: "a", seenAt: now - 10 }], ["b", { deviceId: "b", seenAt: now - 5 }]]);
  assert.deepEqual(liveDevices(devices, "me", now).map((item) => item.deviceId), ["b", "a"]);
  assert.equal(deviceName("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile HayKasaAndroid/1.2.0"), "Android app");
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0) HayKasa/1.1.0 Chrome/138 Electron/44.12.1"), "Windows app");
  assert.equal(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605"), "Browser on Mac");
});

test("Remote transfer and pull pass only clean, small messages", () => {
  const me = "11111111-2222-3333-4444-555555555555", other = "abcdefgh-1234";
  const ids = ["dQw4w9WgXcQ", "aaaaaaaaaaa", "b_b-b_b-b_b"];
  const transfer = (state) => remoteCommand({ deviceId: me, target: other, action: "transfer", state });
  assert.deepEqual(transfer({ queue: ids, index: 1, position: 42.5, playing: true, title: "x", url: "https://evil.example" }),
    { deviceId: me, target: other, action: "transfer", state: { queue: ids, index: 1, position: 42.5, playing: true } });
  assert.deepEqual(transfer({ queue: [ids[0]], index: 0, position: 0, playing: false }).state, { queue: [ids[0]], index: 0, position: 0, playing: false });
  assert.equal(transfer({ queue: Array(REMOTE_MAX_QUEUE).fill(ids[0]), index: REMOTE_MAX_QUEUE - 1, position: 86_400, playing: true }).state.index, REMOTE_MAX_QUEUE - 1);
  assert.deepEqual(remoteCommand({ deviceId: me, target: other, action: "pull", state: { queue: ids } }), { deviceId: me, target: other, action: "pull" }, "a pull carries nothing else");
  const ok = { queue: ids, index: 0, position: 0, playing: true };
  const bad = {
    "no state": undefined,
    "oversize queue": { ...ok, queue: Array(REMOTE_MAX_QUEUE + 1).fill(ids[0]) },
    "empty queue": { ...ok, queue: [] },
    "queue is not a list": { ...ok, queue: ids[0] },
    "short id": { ...ok, queue: [ids[0], "short"] },
    "id with a slash": { ...ok, queue: ["aaaaaaaaaa/"] },
    "track object instead of id": { ...ok, queue: [{ id: ids[0] }] },
    "index past the end": { ...ok, index: 3 },
    "negative index": { ...ok, index: -1 },
    "fractional index": { ...ok, index: 0.5 },
    "index as text": { ...ok, index: "0" },
    "negative position": { ...ok, position: -1 },
    "huge position": { ...ok, position: 86_401 },
    "position as text": { ...ok, position: "10" },
    "position not a number": { ...ok, position: NaN },
    "playing as text": { ...ok, playing: "yes" },
  };
  for (const [name, state] of Object.entries(bad)) assert.equal(transfer(state), null, name);
  assert.equal(remoteCommand({ deviceId: me, target: me, action: "transfer", state: ok }), null, "no transfer to itself");
  assert.equal(remoteCommand({ deviceId: me, target: me, action: "pull" }), null, "no pull from itself");
});

test("a handover keeps the queue order, the current song and where it is", () => {
  const track = (id, queueEntryId) => ({ id, queueEntryId, title: id });
  const queue = [track("aaaaaaaaaaa", "c:1"), track("bbbbbbbbbbb", "c:2"), track("not-an-id", "c:3"), track("aaaaaaaaaaa", "c:4")];
  assert.deepEqual(playbackTransfer({ queue, current: queue[3], position: 12.3, playing: true }),
    { queue: ["aaaaaaaaaaa", "bbbbbbbbbbb", "aaaaaaaaaaa"], index: 2, position: 12.3, playing: true }, "the second play of a song stays the current one");
  assert.deepEqual(playbackTransfer({ queue: [], current: track("ccccccccccc", "x"), position: -4, playing: "yes" }),
    { queue: ["ccccccccccc"], index: 0, position: 0, playing: false });
  assert.equal(playbackTransfer({ queue, current: null }), null, "nothing playing, nothing to hand over");
  const long = Array.from({ length: 150 }, (_, index) => track(`${String(index).padStart(3, "0")}aaaaaaaa`, `c:${index}`));
  const window = playbackTransfer({ queue: long, current: long[120], position: 0, playing: false });
  assert.equal(window.queue.length, REMOTE_MAX_QUEUE);
  assert.equal(window.queue[window.index], long[120].id);
  assert.equal(window.queue.at(-1), long[149].id, "everything after the current song fits");
  assert.ok(remoteCommand({ deviceId: "abcdefgh-1", target: "abcdefgh-2", action: "transfer", state: window }), "what a sender builds passes the server check");

  const state = { queue: ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "bbbbbbbbbbb"], index: 1, position: 30, playing: true };
  const loaded = [{ id: "aaaaaaaaaaa" }, { id: "bbbbbbbbbbb" }, { id: "ccccccccccc" }];
  assert.deepEqual(receivedQueue(state, loaded), { queue: [loaded[0], loaded[1], loaded[2], loaded[1]], index: 1, startAt: 30 }, "repeats stay");
  assert.deepEqual(receivedQueue(state, [loaded[0], loaded[2]]), { queue: [loaded[0], loaded[2]], index: 1, startAt: 0 },
    "a song that no longer loads is skipped and the next one starts from the beginning");
  assert.equal(receivedQueue(state, [loaded[0]]), null, "nothing left to play");
  assert.equal(receivedQueue(state, []), null);

  const seen = 1_000_000;
  assert.equal(remotePosition({ position: 10, duration: 200, playing: true, seenAt: seen }, seen + 5_000), 15);
  assert.equal(remotePosition({ position: 10, duration: 200, playing: false, seenAt: seen }, seen + 5_000), 10);
  assert.equal(remotePosition({ position: 198, duration: 200, playing: true, seenAt: seen }, seen + 9_000), 200, "never past the end");
});

test("Remote handover goes through the same signed path and starts once at the sent position", () => {
  assert.match(read("src/app/api/remote/route.js"), /readRequestJson\(request, \{ maxBytes: 8_192 \}\)/);
  assert.match(read("src/utils/remoteClient.mjs"), /data\?\.payload\?\.target === selfDeviceId\(\)\) onCommand\(data\.payload\)/);
  const remote = read("src/components/MusicPlayer/RemoteButton.jsx");
  assert.match(remote, /hydrateYouTubeTracks\(command\.state\.queue\)/, "songs come from our own lookup, not from the message");
  assert.match(remote, /if \(latest\.current\.jam\?\.code\) return;/, "a Jam's queue is never replaced");
  assert.match(remote, /Tap to play here/);
  const slice = read("src/redux/features/playerSlice.js");
  assert.match(slice, /state\.isPlaying = action\.payload\?\.playing !== false;\s*state\.position = startAt \|\| 0;\s*state\.restorePosition = startAt;/);
  assert.match(read("src/components/MusicPlayer/YouTubePlayer.jsx"), /const resume = store\.getState\(\)\.player\.isPlaying === true;\s*userPausedRef\.current = !resume;/);
  assert.match(read("src/components/Layout/AppShell.jsx"), /<RemoteWatcher \/>/, "every page can receive a handover");
  assert.match(read("src/app/privacy/page.jsx"), /they also share the queue and where you are in the song/);
});

test("Remote messages are signed per account and per device", () => {
  const route = read("src/app/api/remote/route.js");
  assert.match(route, /if \(!isTrustedRequestOrigin\(request\)\) return apiError\("FORBIDDEN"\)/);
  assert.match(route, /isRateLimited\(`remote:\$\{user\._id\}`/);
  assert.match(route, /createHmac\("sha256", secret\)\.update\(`heykasa:remote:v1:\$\{userId\}`\)/, "channel name can't be guessed from the account id");
  assert.match(route, /senderId: `\$\{userId\}:\$\{payload\.deviceId\}`/, "each device has its own replay stream");
  const client = read("src/utils/remoteClient.mjs");
  assert.match(client, /const data = await verify\(payload, "command"\);/, "commands are verified before use");
  assert.match(client, /data\?\.payload\?\.target === selfDeviceId\(\)/, "a device only obeys commands sent to it");
});

test("search shows one card per artist, not Topic and VEVO copies", async () => {
  const { withoutDuplicateArtistChannels } = await import("../src/utils/artistNavigation.mjs");
  const kept = withoutDuplicateArtistChannels([{ id: "a", title: "Drake" }, { id: "b", title: "Drake - Topic" }, { id: "c", title: "DrakeVEVO" }, { id: "d", title: "Comic Drake" }]);
  assert.deepEqual(kept.map((item) => item.id), ["a", "d"]);
  assert.deepEqual(withoutDuplicateArtistChannels([{ id: "b", title: "Adele - Topic" }, { id: "c", title: "AdeleVEVO" }]).map((item) => item.id), ["c"]);
});

test("suggestions skip TV clips, but a picked song with Scenes in the title still plays", async () => {
  const { isTvClip, isMusicPlaybackCandidate } = await import("../src/utils/officialMusicSearch.mjs");
  for (const title of ["Stop The Wedding | House M.D.", "Dr. House’s Most Savage Moments (Hugh Laurie Scenes)", "House Diagnosing the Impossible in Season 2"]) {
    assert.equal(isTvClip({ title }), true, title);
  }
  assert.equal(isTvClip({ title: "House Diagnosing the Impossible in Under 30 Minutes", channel: "MD TV" }), true);
  assert.equal(isTvClip({ title: "Best moments", channel: "House M.D." }), true);
  assert.equal(isTvClip({ title: "20 Min", channel: "Lil Uzi Vert" }), false);
  for (const title of ["House Music Sunset Mix in the Desert", "Flux Pavilion - I Can't Stop", "Drake - Scenery (Official Audio)"]) {
    assert.equal(isTvClip({ title }), false, title);
  }
  assert.equal(isMusicPlaybackCandidate({ title: "Billy Joel - Scenes from an Italian Restaurant" }), true);
});

test("a liked fan upload counts as the artist's song by name; another artist's channel does not", async () => {
  const { trackIsByArtist } = await import("../src/utils/artistNavigation.mjs");
  const id = "UCEJdOGwm6CNtc_kIa_Qjy6A", other = "UCaaaaaaaaaaaaaaaaaaaaaa";
  const fanUpload = { title: "BigXthaPlug ft. Dababy & That Mexican OT - Pressure (Music Video)", channel: "StreetPlayerhx", channelId: other };
  assert.equal(trackIsByArtist(fanUpload, id, "BigXthaPlug"), true);
  assert.equal(trackIsByArtist(fanUpload, id, "2Pac"), false);
  assert.equal(trackIsByArtist({ title: "Song", artists: [{ name: "BigXthaPlug", channelId: other }] }, id, "BigXthaPlug"), false);
  assert.equal(trackIsByArtist({ title: "Song", artists: [{ name: "X", channelId: id }] }, id, "BigXthaPlug"), true);
  assert.equal(trackIsByArtist(fanUpload, id, ""), false);
});

test("Discord status is a Listening activity that names the song, and the desktop keeps those fields", async () => {
  const { buildDiscordActivity } = await import("../src/utils/discordPresence.mjs");
  const { sanitizeActivity } = await import("../desktop/src/discord/ipcClient.mjs");
  const sent = sanitizeActivity(buildDiscordActivity({ track: { id: "dQw4w9WgXcQ", title: "Song", artist: "Artist", duration: 200 }, startedAt: 1_800_000_000_000 }));
  assert.equal(sent.type, 2);
  assert.equal(sent.status_display_type, 2);
  assert.equal(sent.details, "Song");
  assert.ok(sent.timestamps.end > sent.timestamps.start, "start and end give the progress bar");
  assert.equal(sanitizeActivity({ type: 0, status_display_type: 9 }).status_display_type, undefined);
});

test("Remote is visible on phones and announces itself before anything plays", () => {
  const dock = read("src/components/MusicPlayer/PlayerDock.tsx");
  assert.match(dock, /<div className=\{styles\.mobile\}>[\s\S]*?<RemoteButton className=\{styles\.mobileRemote\} \/>[\s\S]*?<\/div>/, "the phone row has the Remote button");
  assert.match(read("src/components/MusicPlayer/playerDock.module.css"), /\.mobile \.mobileRemote \{ width: 48px; height: 48px;/, "48px target on phones");
  const remote = read("src/components/MusicPlayer/RemoteButton.jsx");
  assert.match(remote, /Also open on \{where\}/, "the band shows the other device even with nothing playing");
  assert.match(remote, /!pathname\?\.startsWith\("\/jam"\)/, "no band on the Jam page");
  assert.match(remote, /document\.addEventListener\("visibilitychange", onVisible\)/, "a phone back from the background announces at once");
  assert.match(remote, /document\.removeEventListener\("visibilitychange", onVisible\)/);
  assert.match(remote, /That usually takes a few seconds\./);
  assert.match(read("src/components/MusicPlayer/remote.module.css"), /^\.quiet \{/m);
});

test("Remote v2: seek, volume and queue are checked; presence carries volume and what plays next", async () => {
  const { remoteCommand, remotePresence } = await import("../src/utils/remote.mjs");
  const me = "abcdefgh-1", other = "abcdefgh-2", id = "dQw4w9WgXcQ";
  const command = (extra) => remoteCommand({ deviceId: me, target: other, ...extra });
  assert.deepEqual(command({ action: "seek", position: 61.5 }), { deviceId: me, target: other, action: "seek", position: 61.5 });
  for (const position of [-1, 86_401, "10", NaN, undefined]) assert.equal(command({ action: "seek", position }), null, String(position));
  assert.deepEqual(command({ action: "volume", volume: 35 }), { deviceId: me, target: other, action: "volume", volume: 35 });
  for (const volume of [-1, 101, 0.5, "50", undefined]) assert.equal(command({ action: "volume", volume }), null, String(volume));
  assert.deepEqual(command({ action: "queue", ids: [id], mode: "next", extra: 1 }), { deviceId: me, target: other, action: "queue", ids: [id], mode: "next" });
  assert.equal(command({ action: "queue", ids: [], mode: "end" }), null);
  assert.equal(command({ action: "queue", ids: Array(51).fill(id), mode: "end" }), null);
  assert.equal(command({ action: "queue", ids: ["<script>xx"], mode: "end" }), null);
  assert.equal(command({ action: "queue", ids: [id], mode: "first" }), null);
  assert.equal(command({ action: "queue", ids: [id], mode: "queue" }).mode, "queue");
  const presence = remotePresence({ deviceId: me, volume: 40, upcoming: [id, "bad", ...Array(30).fill(id)] });
  assert.equal(presence.volume, 40);
  assert.equal(presence.upcoming.length, 20);
  assert.ok(presence.upcoming.every((entry) => entry === id));
  assert.equal("volume" in remotePresence({ deviceId: me, volume: 101 }), false);
});

test("Remote control: songs started or queued here go to the steered device; nothing else is rerouted", async () => {
  const { remoteControlMiddleware, routeAction, setControlSender, setControlTarget } = await import("../src/utils/remoteControl.mjs");
  const { remoteCommand } = await import("../src/utils/remote.mjs");
  const a = { id: "aaaaaaaaaaa", queueEntryId: "e1" }, b = { id: "bbbbbbbbbbb", queueEntryId: "e2" };
  assert.deepEqual(routeAction({ type: "player/startYoutubePlayback", payload: { queue: [a, b], index: 1, track: b, queueMode: "collection" } }),
    { action: "transfer", extra: { state: { queue: [a.id, b.id], index: 1, position: 0, playing: true } } });
  const radio = routeAction({ type: "player/startYoutubePlayback", payload: { track: a } });
  assert.deepEqual(radio.extra.state, { queue: [a.id], index: 0, position: 0, playing: true, radio: true }, "a single search song keeps going as radio there");
  assert.ok(remoteCommand({ deviceId: "abcdefgh-1", target: "abcdefgh-2", action: "transfer", ...radio.extra }), "the radio flag passes the server check");
  assert.equal(remoteCommand({ deviceId: "abcdefgh-1", target: "abcdefgh-2", action: "transfer", state: { ...radio.extra.state, radio: "yes" } }), null);
  assert.deepEqual(routeAction({ type: "player/addToQueue", payload: a }), { action: "queue", extra: { ids: [a.id], mode: "queue" } });
  assert.deepEqual(routeAction({ type: "player/playNextToQueue", payload: b }), { action: "queue", extra: { ids: [b.id], mode: "next" } });
  assert.deepEqual(routeAction({ type: "player/playPause", payload: true }), { action: "play", extra: {} }, "a Play press plays there, not here");
  assert.equal(routeAction({ type: "player/playPause", payload: true, meta: { intent: false } }), null, "the player's own state reports stay here");
  assert.equal(routeAction({ type: "player/playPause", payload: false }), null);
  // Radio and Jam top-ups, and what a device does on another device's orders, never bounce back.
  assert.equal(routeAction({ type: "player/appendToQueue", payload: [a, b] }), null);
  assert.equal(routeAction({ type: "player/addToQueue", payload: a, meta: { remote: true } }), null);
  assert.equal(routeAction({ type: "player/startYoutubePlayback", payload: { track: a }, meta: { remote: true } }), null);
  for (const type of ["player/setYoutubeVideo", "settings/updateSetting"]) assert.equal(routeAction({ type, payload: a }), null, type);

  const sent = [], passed = [];
  const run = remoteControlMiddleware()((action) => passed.push(action.type));
  const start = { type: "player/startYoutubePlayback", payload: { track: a } };
  run(start);
  assert.deepEqual(passed, [start.type], "with no steered device the song plays here");
  setControlTarget("abcdefgh-9");
  run(start);
  assert.deepEqual(passed, [start.type, start.type], "with no connection the song still plays here");
  setControlSender((target, action, extra) => sent.push({ target, action, extra }));
  run(start);
  run({ type: "player/playPause", payload: true });
  run({ type: "player/addToQueue", payload: b, meta: { remote: true } });
  assert.deepEqual(sent.map(({ target, action }) => `${target}:${action}`), ["abcdefgh-9:transfer", "abcdefgh-9:play"]);
  assert.deepEqual(passed, [start.type, start.type, "player/addToQueue"], "while steering, nothing starts here and remote-ordered actions pass");
  setControlTarget("");
  setControlSender(null);
});
