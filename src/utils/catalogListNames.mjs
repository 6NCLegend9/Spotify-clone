// Catalog list IDs and titles, shared by pages, the Browse tiles and the nightly build (no database here).

export const LIST_ID = /^(?:top|new|genre:[a-z0-9-]{1,50}|decade:\d{4}s)$/;
const YOUTUBE_PLAYLIST_ID = /^(?:PL|RD|OL|UU|LL|FL)[A-Za-z0-9_-]{10,}$/;

/** The catalog list ID ("top", "genre:rock", "decade:1990s", "new") in a playlist ID, or "" (old YouTube IDs, junk). */
export function catalogListId(value) {
  try {
    // Page links can reach the API encoded one extra time ("genre%3Arock").
    const id = decodeURIComponent(String(value || ""));
    return LIST_ID.test(id) ? id : "";
  } catch {
    return "";
  }
}

/** A list query or genre name -> the title the nightly build stores: "top songs" -> "Top songs", "hip hop" -> "Hip Hop", "1990s" stays. */
export function listTitle(name) {
  const text = String(name || "").trim();
  if (/^top songs$/i.test(text)) return "Top songs";
  if (/^new releases$/i.test(text)) return "New releases";
  return text.replace(/(^|[\s/&-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase());
}

export const YOUTUBE_PLAYLIST_GONE = "That YouTube playlist isn’t in HeyKasa’s catalog. Search for its songs instead.";

/** An old /youtube-playlist/<YouTube id> link: the search page to send the user to and the message to show, or null for catalog lists and junk. */
export function youtubePlaylistFallback(id, title = "") {
  if (catalogListId(id) || !YOUTUBE_PLAYLIST_ID.test(String(id || ""))) return null;
  const query = String(title || "").trim();
  return { href: query && query !== "Playlist" ? `/search/${encodeURIComponent(query)}` : "/search", message: YOUTUBE_PLAYLIST_GONE };
}
