import assert from "node:assert/strict";
import test from "node:test";
import {
  INVITE_TTL_MS, MAX_DECLINED_INVITES, MAX_PENDING_INVITES, activeInvites, canEditPlaylist, canViewPlaylist, hasInvite,
  invitedPlaylistFilter, invitesForUser, libraryPlaylistFilter, recentlyDeclined, withDecline, withInvite, withoutInvite,
} from "../src/utils/playlistAccess.mjs";
import { NOTIFICATION_ID, buildNotificationItems } from "../src/utils/accountNotifications.mjs";
import { serializePlaylist } from "../src/utils/playlistThemes.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const invite = (user, ageMs) => ({ user, invitedAt: new Date(NOW - ageMs) });

test("invites expire after 30 days and malformed entries are ignored", () => {
  const pending = [invite("a", 0), invite("b", INVITE_TTL_MS - 1), invite("c", INVITE_TTL_MS), { user: "d" }, { invitedAt: new Date(NOW) }, null];
  assert.deepEqual(activeInvites(pending, NOW).map((entry) => entry.user), ["a", "b"]);
  assert.equal(hasInvite(pending, "b", NOW), true);
  assert.equal(hasInvite(pending, "c", NOW), false, "expired");
  assert.equal(hasInvite(pending, "", NOW), false);
  assert.deepEqual(activeInvites(undefined, NOW), []);
});

test("inviting renews a date, drops expired entries and keeps only the newest at the cap", () => {
  const renewed = withInvite([invite("a", 5 * DAY), invite("old", 31 * DAY)], "a", NOW);
  assert.deepEqual(renewed.map((entry) => [entry.user, entry.invitedAt.getTime()]), [["a", NOW]]);
  const full = Array.from({ length: MAX_PENDING_INVITES }, (_, index) => invite(`u${index}`, DAY - index));
  const next = withInvite(full, "new", NOW);
  assert.equal(next.length, MAX_PENDING_INVITES);
  assert.equal(next.some((entry) => entry.user === "u0"), false, "oldest dropped, never refused");
  assert.equal(next.at(-1).user, "new");
  assert.deepEqual(withoutInvite(next, "new", NOW).length, MAX_PENDING_INVITES - 1);
});

test("a pending invitee gets no access and the library filter only lists accepted collaborators", () => {
  const playlist = { user: "owner", collaborators: [], pendingCollaborators: [invite("guest", 0)], visibility: "private" };
  assert.equal(canViewPlaylist(playlist, "guest"), false);
  assert.equal(canEditPlaylist(playlist, "guest"), false);
  assert.doesNotMatch(JSON.stringify(libraryPlaylistFilter("guest")), /pending/);
  const filter = invitedPlaylistFilter("guest", NOW);
  assert.equal(filter.pendingCollaborators.$elemMatch.user, "guest");
  assert.equal(filter.pendingCollaborators.$elemMatch.invitedAt.$gt.getTime(), NOW - INVITE_TTL_MS);
  assert.deepEqual(invitedPlaylistFilter("", NOW), { _id: { $in: [] } });
});

test("the playlist DTO never carries pending invitees", () => {
  const dto = serializePlaylist({ _id: "p1", name: "Road trip", user: "owner", collaborators: [], pendingCollaborators: [invite("guest", 0)] }, "owner");
  assert.equal("pendingCollaborators" in dto, false);
  assert.doesNotMatch(JSON.stringify(dto), /guest/);
});

test("the invitee sees each live invite once with the inviter and playlist names", () => {
  const playlists = [
    { _id: "64b000000000000000000001", name: " Road trip ", user: { userName: "Sam" }, pendingCollaborators: [invite("x", 0), invite("me", DAY)] },
    { _id: "64b000000000000000000002", name: "Old", user: { userName: "Kai" }, pendingCollaborators: [invite("me", 31 * DAY)] },
    { _id: "64b000000000000000000003", name: "", user: null, pendingCollaborators: [invite("me", 0)] },
  ];
  const invites = invitesForUser(playlists, "me", NOW);
  assert.deepEqual(invites, [
    { playlistId: "64b000000000000000000001", playlistName: "Road trip", ownerName: "Sam", invitedAt: new Date(NOW - DAY).toISOString() },
    { playlistId: "64b000000000000000000003", playlistName: "Untitled playlist", ownerName: "A HeyKasa listener", invitedAt: new Date(NOW).toISOString() },
  ]);
  const { items } = buildNotificationItems({ authenticated: true, followedCount: 1, invites, seenIds: [], now: NOW });
  const shown = items.filter((item) => item.type === "invite");
  assert.equal(shown.length, 2);
  assert.ok(shown.every((item) => NOTIFICATION_ID.test(item.id) && item.unread && item.href === ""));
  const sam = shown.find((item) => item.invite.playlistId.endsWith("1"));
  assert.equal(sam.body, "Sam invited you to collaborate on “Road trip”.");
  assert.deepEqual(sam.invite, { playlistId: "64b000000000000000000001", playlistName: "Road trip" });
  const seen = buildNotificationItems({ authenticated: true, followedCount: 1, invites, seenIds: [sam.id], now: NOW });
  assert.equal(seen.items.find((item) => item.id === sam.id).unread, false);
  assert.equal(buildNotificationItems({ authenticated: false, invites }).items.some((item) => item.type === "invite"), false);
});

test("a decline blocks re-invites for 30 days, keeps one entry per person and the newest 50", () => {
  const declined = withDecline([{ user: "me", declinedAt: new Date(NOW - 40 * DAY) }], "me", NOW);
  assert.deepEqual(declined.map((entry) => [entry.user, entry.declinedAt.getTime()]), [["me", NOW]], "renewed, not duplicated");
  assert.equal(recentlyDeclined(declined, "me", NOW), true);
  assert.equal(recentlyDeclined(declined, "me", NOW + INVITE_TTL_MS - 1), true);
  assert.equal(recentlyDeclined(declined, "me", NOW + INVITE_TTL_MS), false, "expires after 30 days");
  assert.equal(recentlyDeclined(declined, "someone else", NOW), false);
  assert.equal(recentlyDeclined([{ user: "me" }, null], "me", NOW), false, "malformed entries are ignored");
  assert.equal(recentlyDeclined(undefined, "me", NOW), false);
  const full = Array.from({ length: MAX_DECLINED_INVITES }, (_, index) => ({ user: `u${index}`, declinedAt: new Date(NOW - DAY) }));
  const next = withDecline(full, "new", NOW);
  assert.equal(next.length, MAX_DECLINED_INVITES);
  assert.equal(next.some((entry) => entry.user === "u0"), false, "oldest dropped");
  assert.equal(next.at(-1).user, "new");
});

test("the playlist DTO never carries who declined", () => {
  const dto = serializePlaylist({ _id: "p1", name: "Road trip", user: "owner", collaborators: [], declinedInvites: [{ user: "guest", declinedAt: new Date(NOW) }] }, "owner");
  assert.doesNotMatch(JSON.stringify(dto), /declined|guest/);
});
