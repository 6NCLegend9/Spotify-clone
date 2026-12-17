import { BAR_CHOICES, TRANSITION_STYLES } from "./transitions.mjs";

export const MAX_SAVED_TRANSITIONS = 500;
import { PLAYLIST_TRACK_ID as VIDEO_ID } from "./playlistItems.mjs";
export { VIDEO_ID };

const videoId = (value) => typeof value === "string" && VIDEO_ID.test(value);

// Request bodies are untrusted: only the known fields come through.
export function parseTransitionPair(body) {
  return body && videoId(body.from) && videoId(body.to) ? { from: body.from, to: body.to } : null;
}

export function parseTransition(body) {
  const pair = parseTransitionPair(body);
  if (!pair || !TRANSITION_STYLES.includes(body.style) || !BAR_CHOICES.includes(body.bars)) return null;
  return { ...pair, style: body.style, bars: body.bars };
}

const samePair = (entry, pair) => entry?.from === pair.from && entry?.to === pair.to;

// Newest last, so the cap drops the oldest saves.
export function upsertTransition(list, entry, now = new Date()) {
  const kept = (Array.isArray(list) ? list : []).filter((item) => !samePair(item, entry));
  return [...kept, { ...entry, updatedAt: now }].slice(-MAX_SAVED_TRANSITIONS);
}

export function removeTransition(list, pair) {
  const items = Array.isArray(list) ? list : [];
  const kept = items.filter((item) => !samePair(item, pair));
  return kept.length === items.length ? null : kept;
}

export function publicTransitions(list) {
  return (Array.isArray(list) ? list : []).flatMap((item) => {
    const entry = parseTransition(item);
    return entry ? [{ ...entry, updatedAt: item.updatedAt }] : [];
  });
}
