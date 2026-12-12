// Kasa Mix: one personal mix from songs you know (likes, recent plays) and
// songs picked for you, tuned by the listener's Kasa Mix settings.
export const KASA_MIX_BLENDS = { familiar: 0.25, balanced: 0.5, new: 0.75 };

// Catalog tracks join every credit in channel ("Rihanna, Drake"); the first credited artist is the artist.
const artistOf = (track) => String(track?.artists?.[0]?.name || track?.channel || track?.artist || "").trim().toLocaleLowerCase();

// Small deterministic shuffle so a mix stays the same until the listener refreshes it.
function seededShuffle(list, seed) {
  let state = [...String(seed)].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0, 2166136261) || 1;
  const random = () => ((state = Math.imul(state ^ (state >>> 15), 2246822507) >>> 0) / 4294967296);
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

export function buildKasaMix({ familiar = [], fresh = [], blend = "balanced", length = 50, skipArtists = [], seed = "" }) {
  const skipped = new Set(skipArtists.map((name) => String(name).trim().toLocaleLowerCase()));
  const seen = new Set();
  const usable = (tracks) => seededShuffle(tracks, seed).filter((track) => {
    if (!track?.id || track.unavailable || seen.has(track.id) || skipped.has(artistOf(track))) return false;
    seen.add(track.id);
    return true;
  });
  const known = usable(familiar);
  const discover = usable(fresh);
  const share = KASA_MIX_BLENDS[blend] ?? KASA_MIX_BLENDS.balanced;
  const mix = [];
  let newCount = 0;
  while (mix.length < length && (known.length || discover.length)) {
    // Take whichever side is behind its target share, so the blend holds at every length.
    const wantNew = discover.length && (!known.length || newCount < Math.round((mix.length + 1) * share));
    const source = wantNew ? discover : known;
    // Avoid the same artist twice in a row when another choice exists.
    const previous = artistOf(mix.at(-1));
    const pick = Math.max(0, source.findIndex((track) => artistOf(track) !== previous));
    mix.push({ ...source.splice(pick, 1)[0], mixReason: wantNew ? "new" : "familiar" });
    if (wantNew) newCount += 1;
  }
  return mix;
}

// Your most-heard artists, for the "Leave out" choices in the editor.
export function mixArtistChoices(familiar, limit = 12) {
  const counts = new Map();
  for (const track of familiar) {
    const name = String(track?.artists?.[0]?.name || track?.channel || "").trim();
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].sort((first, second) => second[1] - first[1]).slice(0, limit).map(([name]) => name);
}
