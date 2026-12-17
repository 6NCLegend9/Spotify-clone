// Friends see each other's latest song only when that friend turned on
// "Show what I'm playing to friends" and isn't in a private session.
export const MAX_FRIENDS = 200;
export const FRIEND_CODE = /^[A-Za-z0-9_-]{16}$/;
const LIVE_MS = 10 * 60_000;

export function friendActivity(userData, now = Date.now()) {
  if (userData?.settings?.shareListening !== true || userData?.settings?.privateSession === true) return null;
  const latest = Array.isArray(userData.songHistory) ? userData.songHistory[0] : null;
  if (!latest?.id) return null;
  const playedAt = Date.parse(latest.playedAt);
  return {
    id: String(latest.id),
    title: String(latest.title || "").slice(0, 200),
    channel: String(latest.channel || "").slice(0, 120),
    thumbnail: String(latest.thumbnail || ""),
    playedAt: Number.isFinite(playedAt) ? new Date(playedAt).toISOString() : null,
    live: Number.isFinite(playedAt) && now - playedAt < LIVE_MS,
  };
}

export function friendInviteUrl(origin, code) {
  return `${origin}/friends?add=${encodeURIComponent(code)}`;
}
