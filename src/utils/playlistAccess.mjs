function identity(value) {
  return value == null ? "" : String(value._id ?? value);
}

export function canEditPlaylist(playlist, userId) {
  const id = identity(userId);
  return Boolean(id && playlist && (identity(playlist.user) === id
    || playlist.collaborators?.some((collaborator) => identity(collaborator) === id)));
}

export function canViewPlaylist(playlist, userId) {
  return Boolean(playlist && (playlist.visibility === "public" || canEditPlaylist(playlist, userId)));
}

export function libraryPlaylistFilter(userId, likedPlaylists = []) {
  if (!identity(userId)) return { _id: { $in: [] } };
  return {
    $or: [
      { user: userId },
      { collaborators: userId },
      { _id: { $in: Array.isArray(likedPlaylists) ? likedPlaylists : [] }, visibility: "public" },
    ],
  };
}
export const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_INVITES = 20;

// Expired invites are ignored here and dropped on the playlist's next invite write.
export function activeInvites(pending, now = Date.now()) {
  return (Array.isArray(pending) ? pending : []).filter((invite) => {
    const at = new Date(invite?.invitedAt ?? NaN).getTime();
    return Boolean(identity(invite?.user)) && Number.isFinite(at) && at <= now && now - at < INVITE_TTL_MS;
  });
}

export function hasInvite(pending, userId, now = Date.now()) {
  const id = identity(userId);
  return Boolean(id) && activeInvites(pending, now).some((invite) => identity(invite.user) === id);
}

export function withoutInvite(pending, userId, now = Date.now()) {
  const id = identity(userId);
  return activeInvites(pending, now).filter((invite) => identity(invite.user) !== id);
}

// A re-invite renews the date. At the cap the oldest invite is dropped instead of
// refusing, so the owner's answer never depends on how many emails had accounts.
export function withInvite(pending, userId, now = Date.now()) {
  return [...withoutInvite(pending, userId, now), { user: userId, invitedAt: new Date(now) }]
    .slice(-MAX_PENDING_INVITES);
}

// A decline is remembered (newest last, capped) so re-invites within the TTL are
// skipped silently instead of notifying the person again.
export const MAX_DECLINED_INVITES = 50;

export function recentlyDeclined(declined, userId, now = Date.now()) {
  const id = identity(userId);
  return Boolean(id) && (Array.isArray(declined) ? declined : []).some((entry) => {
    const at = new Date(entry?.declinedAt ?? NaN).getTime();
    return identity(entry?.user) === id && Number.isFinite(at) && at <= now && now - at < INVITE_TTL_MS;
  });
}

export function withDecline(declined, userId, now = Date.now()) {
  const id = identity(userId);
  return [...(Array.isArray(declined) ? declined : []).filter((entry) => identity(entry?.user) !== id), { user: userId, declinedAt: new Date(now) }]
    .slice(-MAX_DECLINED_INVITES);
}

// Playlists (owner populated with userName) → the invites this user can still answer.
export function invitesForUser(playlists, userId, now = Date.now()) {
  const id = identity(userId);
  const invites = [];
  for (const playlist of Array.isArray(playlists) ? playlists : []) {
    const invite = activeInvites(playlist?.pendingCollaborators, now).find((entry) => identity(entry.user) === id);
    if (!invite || !playlist?._id) continue;
    invites.push({
      playlistId: String(playlist._id),
      playlistName: typeof playlist.name === "string" && playlist.name.trim() ? playlist.name.trim() : "Untitled playlist",
      ownerName: typeof playlist.user?.userName === "string" && playlist.user.userName.trim() ? playlist.user.userName.trim() : "A HeyKasa listener",
      invitedAt: new Date(invite.invitedAt).toISOString(),
    });
  }
  return invites;
}

export function invitedPlaylistFilter(userId, now = Date.now()) {
  if (!identity(userId)) return { _id: { $in: [] } };
  return { pendingCollaborators: { $elemMatch: { user: userId, invitedAt: { $gt: new Date(now - INVITE_TTL_MS) } } } };
}
