// Transition styles for the crossfade between two songs, in the spirit of
// Spotify's Mix. Pure, so the player, Settings and the per-pair editor share it.
import { DEFAULT_CROSSFADE_SECONDS, MAX_CROSSFADE_SECONDS, crossfadeGains } from "./crossfade.mjs";

export const TRANSITION_STYLES = ["auto", "fade", "rise", "blend"];
export const BAR_CHOICES = [1, 2, 4];
// A playlist's Mix: "off" means the playlist adds nothing over the global setting.
export const MIX_STYLES = ["off", ...TRANSITION_STYLES];

const DEFAULT_BARS = 2;
export const DEFAULT_MIX = Object.freeze({ style: "off", bars: DEFAULT_BARS });

/** A playlist's saved mix from untrusted input, or null when it is not one. */
export function parsePlaylistMix(value) {
  if (!value || typeof value !== "object" || !MIX_STYLES.includes(value.style) || !BAR_CHOICES.includes(value.bars)) return null;
  return { style: value.style, bars: value.bars };
}

/**
 * What the player feeds resolveTransition for one song change, in order of
 * precedence: the per-pair override, then the playing playlist's mix (when not
 * "off"), then the global transition style. A playlist mix is the owner's explicit
 * choice, so like a per-pair override it plays even when the global crossfade is off.
 */
export function activeTransition({ pair, playlistMix, settings } = {}) {
  if (pair) return { style: pair.style, bars: pair.bars, override: true };
  const mix = parsePlaylistMix(playlistMix);
  if (mix && mix.style !== "off") return { style: mix.style, bars: mix.bars, override: true };
  return { style: settings?.transitionStyle, bars: undefined, override: false };
}
// Rise and blend keep both songs loud at once. Capping the summed power
// (outgoing² + incoming²) keeps the overlap under ~1.8 dB above one song.
const LOUDNESS_CAP = 1.5;

const positive = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};
const clamp01 = (value) => Math.min(1, Math.max(0, Number(value) || 0));
// Smoothstep: an S-curve with flat ends, so volume never jumps.
const ease = (value) => {
  const x = clamp01(value);
  return x * x * (3 - 2 * x);
};

function camelot(value) {
  const match = /^(1[0-2]|[1-9])([AB])$/.exec(String(value ?? "").trim().toUpperCase());
  return match ? { number: Number(match[1]), letter: match[2] } : null;
}

// Camelot wheel: same key, one step round the wheel, or relative major/minor.
export function keysCompatible(a, b) {
  const x = camelot(a);
  const y = camelot(b);
  if (!x || !y) return false;
  if (x.letter !== y.letter) return x.number === y.number;
  const step = Math.abs(x.number - y.number);
  return step <= 1 || step === 11; // 12 and 1 are neighbours
}

// Within ±tolerance, also at half or double time, where the beats still line up.
export function tempoClose(a, b, tolerance = 0.06) {
  const x = positive(a);
  const y = positive(b);
  if (!x || !y) return false;
  return [0.5, 1, 2].some((ratio) => {
    const q = x / (y * ratio);
    return Math.max(q, 1 / q) - 1 <= tolerance + 1e-9; // symmetric, float-safe at the edge
  });
}

// Four beats to a bar.
export function barsToSeconds(bars, bpm) {
  const tempo = positive(bpm);
  return tempo ? (positive(bars) * 4 * 60) / tempo : 0;
}

/**
 * Picks the style and length of one transition.
 * - style: a TRANSITION_STYLES value; anything else counts as "auto".
 *   "auto" -> blend when tempo and key match, rise when only tempo does, else fade.
 * - bars: overlap length in bars of the outgoing song (default 2). Used when
 *   from.bpm is known; otherwise fallbackSeconds (the Settings slider) is used.
 * - from / to: the two tracks, `{ bpm, key }`, either may be empty.
 * - fallbackSeconds: the global crossfade length; 0 means crossfade is off.
 * - override: true for a per-pair override. Defaults to true when `bars` is
 *   given, since only per-pair overrides carry a bar count. Decision: a per-pair
 *   override is the user's explicit choice for those two songs, so it plays even
 *   when the global crossfade is off (using DEFAULT_CROSSFADE_SECONDS when the
 *   tempo is unknown).
 * Returns { style: "fade" | "rise" | "blend", seconds } with seconds clamped to
 * [1, maxSeconds], or 0 when crossfade is off and there is no override.
 */
export function resolveTransition({ style, bars, override = bars != null, from, to, fallbackSeconds, maxSeconds } = {}) {
  let resolved = TRANSITION_STYLES.includes(style) ? style : "auto";
  if (resolved === "auto") {
    const sameTempo = tempoClose(from?.bpm, to?.bpm);
    resolved = sameTempo && keysCompatible(from?.key, to?.key) ? "blend" : sameTempo ? "rise" : "fade";
  }
  const fallback = positive(fallbackSeconds);
  if (!fallback && !override) return { style: resolved, seconds: 0 };
  const seconds = barsToSeconds(positive(bars) || DEFAULT_BARS, from?.bpm) || fallback || DEFAULT_CROSSFADE_SECONDS;
  const cap = positive(maxSeconds) || MAX_CROSSFADE_SECONDS;
  return { style: resolved, seconds: Math.min(Math.max(seconds, 1), cap) };
}

// Volume of each song (0-1) at `progress` (0-1) through the transition.
export function transitionGains(style, progress) {
  const p = clamp01(progress);
  let incoming;
  let outgoing;
  if (style === "rise") {
    // The next song is at full volume by halfway; the current one leaves in the second half.
    incoming = ease(p / 0.5);
    outgoing = 1 - ease((p - 0.5) / 0.5);
  } else if (style === "blend") {
    // Both play together through the middle: the current one starts leaving at 30%,
    // the next one is full by 70%.
    incoming = ease(p / 0.7);
    outgoing = 1 - ease((p - 0.3) / 0.7);
  } else {
    return crossfadeGains(p);
  }
  // The cap only falls as incoming rises, so the lower of the two still only falls.
  return { outgoing: Math.min(outgoing, Math.sqrt(LOUDNESS_CAP - incoming ** 2)), incoming };
}

export function transitionKey(fromId, toId) {
  return `${fromId}>${toId}`;
}

const leadArtist = (track) => String(track?.artists?.[0]?.name || track?.channel || "").toLowerCase();
const sameArtist = (a, b) => Boolean(a && b && leadArtist(a) && leadArtist(a) === leadArtist(b));

/** How well b follows a: +1 compatible key, +1 close tempo. */
export function mixScore(a, b) {
  return (keysCompatible(a?.key, b?.key) ? 1 : 0) + (tempoClose(a?.bpm, b?.bpm) ? 1 : 0);
}

/** Radio order that mixes well: each next song is the best match among the next `window` in line.
 *  A song only moves up when that puts no artist back to back (beside the song before, the song it
 *  jumps, or the two it leaves), so the variety the list already has stays; ties keep the order. */
export function mixFriendlyOrder(tracks, start, window = 4) {
  const rest = [...(tracks || [])];
  const ordered = [];
  let previous = start;
  while (rest.length) {
    let best = 0;
    for (let index = 1; index < Math.min(window, rest.length); index += 1) {
      const candidate = rest[index];
      const keepsVariety = !sameArtist(previous, candidate) && !sameArtist(candidate, rest[0])
        && !sameArtist(rest[index - 1], rest[index + 1]);
      if (keepsVariety && mixScore(previous, candidate) > mixScore(previous, rest[best])) best = index;
    }
    [previous] = rest.splice(best, 1);
    ordered.push(previous);
  }
  return ordered;
}
