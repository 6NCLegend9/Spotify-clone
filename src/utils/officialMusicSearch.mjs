const POSITIVE_TITLE_PATTERNS = [
  [/\bofficial\s+music\s+video\b/i, 90],
  [/\bofficial\s+video\b/i, 75],
  [/\bofficial\s+audio\b/i, 70],
  [/\bofficial\b/i, 30],
];

const NEGATIVE_PATTERNS = [
  [/\bcover\b/i, -140],
  [/\bkaraoke\b/i, -140],
  [/\breaction\b/i, -120],
  [/\bnightcore\b/i, -110],
  [/\bslowed\b/i, -80],
  [/\breverb\b/i, -70],
  [/\b8d\b/i, -70],
  [/\bsped\s*up\b/i, -70],
  [/\blyric(?:s|\s+video)?\b/i, -45],
  [/\blive\b/i, -35],
];

const NON_MUSIC_TITLE_PATTERNS = [
  /\breaction(?:s|\s+video)?\b/i,
  /\breacts?\s+to\b/i,
  /\breacting\s+to\b/i,
  /\bpress\s+conference\b/i,
  /\binterview\b/i,
  /\bpodcast\b/i,
  /\breview\b/i,
  /\bbreakdown\b/i,
  /\bexplained\b/i,
  /\bdocumentary\b/i,
  /\bbehind\s+the\s+scenes\b/i,
  /\bmaking\s+of\b/i,
  /\b(?:official\s+)?trailer\b/i,
  /\bteaser\b/i,
  /\bannouncement\b/i,
  /\bvlog\b/i,
  /\bchallenge\b/i,
  /\btutorial\b/i,
  /\bcommentary\b/i,
  /\bfirst\s+listen\b/i,
  /\bstream\s+highlights?\b/i,
  /#shorts?\b/i,
  /\bfirst\s+time\s+(?:hearing|listening|reacting)\b/i,
  /\b(?:rapper|producer|vocal\s+coach|singer|dj|musician)s?\s+(?:hears?|listens?|analy[sz]es?|breaks?\s+down)\b/i,
  /\blistening\s+party\b/i,
  /\banaly[sz]is\b/i,
  /\bunboxing\b/i,
  /\bprank\b/i,
  /\bhow\s+to\s+(?:make|play|sing|rap)\b/i,
];

// TV and film clips. The backup search has no music-only filter, so a genre like
// "house" can return House M.D. scenes. Only suggestions skip these; a song the
// listener picked (say "Scenes from an Italian Restaurant") still plays.
const TV_CLIP_PATTERNS = [
  /\b(?:scenes|episodes?|full\s+movie)\b/i,
  /\bseason\s+\d+\b/i,
  /\bM\.\s?D\.(?=\s|$|\))/,
  /\bdiagnos\w*/i,
  /\b(?:under|in)\s+\d+\s+minutes\b/i,
  /\b\d+\s+minutes\s+of\b/i,
];
// The channel counts too: "House M.D." uploads clips whose titles don't mention the show.
export const isTvClip = (result) => [result?.title || result?.name, result?.channel || result?.channelTitle]
  .some((text) => TV_CLIP_PATTERNS.some((pattern) => pattern.test(String(text || ""))));

// Discovery (search, radio, recommendations, artist pages) is stricter than
// playback: a track the user saved or picked keeps playing, but autoplay and
// result lists show songs only. Mixes, DJ sets, radio streams, loops and
// compilations never appear, even when the search asks for them (owner's rule).
const NON_MUSIC_CHANNEL_PATTERN = /react/i;
const WANTS_SHORT_CLIP = /\b(?:shorts?|clip|snippet|intro|interlude|skit)\b/i;
const LONG_FORM_TITLE_PATTERNS = [
  /\b\d+\s*(?:hours?|hrs?)\b/i,
  /\b\d+hours?\b/i,
  /\bfull\s+album\b/i,
  /\bcompilation\b/i,
  /\bmegamix\b/i,
  /\bnon\s*stop\b/i,
  /\bbest\s+(?:songs|collection|hits)\b/i,
  /\btop\s+(?:\d+\s+)?(?:hits|songs)\b/i,
  /\b(?:19|20)\d\d\s+mix\b|\bmix\s+(?:19|20)\d\d\b/i,
  /\b\d{3}\s*hz\b/i,
  /\b24\s*\/\s*7\b/,
  /\u{1F534}/u,
  /\bradio\b.*\b(?:live|stream)\b|\b(?:live|stream)\b.*\bradio\b/i,
  /\bdaily\s+dose\b/i,
  // Producer beats are backing tracks to rap over, not songs.
  /\btype\s+beat\b|\bfree\s+(?:type|beat)\b|\b(?:boom\s*bap|rap|trap|drill|freestyle|hip\s*hop)\s+beat\b/i,
];
// "Mix", "set" and "session" name a DJ mix unless the track is song length
// ("Song (Extended Mix)", 5 minutes). With no known length they count as a mix.
// Loops, volumes and "to sleep/study" streams follow the same rule: real songs carry these words
// too ("Go to Sleep", "Sessions, Vol. 53"), so a song-length track passes.
const MIX_TITLE_PATTERN = /\bplaylist\b|\bloop(?:ed)?\b|\bvol(?:ume)?\.?\s*\d+|\b(?:to|for)\s+(?:relax|study|sleep|work|focus|chill|game|gaming)\w*\b|\bmix(?:tape|es)?\b|\b(?:dj|live|full|b2b)\s+set\b|\bset\s+(?:19|20)\d\d\b|\bsessions?\b/i;
const MAX_SONG_VERSION_SECONDS = 10 * 60;
const MIN_DISCOVERY_SECONDS = 60;
const MAX_DISCOVERY_SECONDS = 15 * 60;

const DERIVATIVE_VERSION_PATTERNS = [
  [/\bcover\b/i, /\bcover\b/i],
  [/\bkaraoke\b/i, /\bkaraoke\b/i],
  [/\bnightcore\b/i, /\bnightcore\b/i],
  [/\bslowed\b/i, /\bslowed\b/i],
  [/\breverb\b/i, /\breverb\b/i],
  [/\b8d\b/i, /\b8d\b/i],
  [/\bsped\s*up\b/i, /\bsped\s*up\b/i],
];

function words(value) {
  return String(value || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1);
}

export function sanitizeMusicSearchQuery(query) {
  return String(query || "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

export function buildOfficialMusicQuery(query) {
  // Preserve the requested song, language and version. Provider-specific OR
  // syntax and forced English release labels change what the user searched for.
  // Prefer official sources only when ranking equally relevant results below.
  return sanitizeMusicSearchQuery(query);
}

export function isMusicPlaybackCandidate(result, query = "") {
  const title = String(result?.title || result?.name || "").trim();
  if (!title) return false;
  if (NON_MUSIC_TITLE_PATTERNS.some((pattern) => pattern.test(title))) return false;
  const requested = String(query || "");
  for (const [candidatePattern, requestedPattern] of DERIVATIVE_VERSION_PATTERNS) {
    if (candidatePattern.test(title) && !requestedPattern.test(requested)) return false;
  }
  return true;
}

export function filterMusicPlaybackResults(results, query = "") {
  return (Array.isArray(results) ? results : []).filter((result) => isMusicPlaybackCandidate(result, query));
}

export function isDiscoveryMusicCandidate(result, query = "") {
  if (!isMusicPlaybackCandidate(result, query)) return false;
  const title = String(result?.title || result?.name || "");
  const channel = String(result?.channel || result?.artist || "");
  const requested = String(query || "");
  if (NON_MUSIC_CHANNEL_PATTERN.test(channel)) return false;
  if (isTvClip(result)) return false;
  if (LONG_FORM_TITLE_PATTERNS.some((pattern) => pattern.test(title))) return false;
  const seconds = Number(result?.duration);
  const known = Number.isFinite(seconds) && seconds > 0;
  if (MIX_TITLE_PATTERN.test(title) && !(known && seconds <= MAX_SONG_VERSION_SECONDS)) return false;
  if (known) {
    if (seconds < MIN_DISCOVERY_SECONDS && !WANTS_SHORT_CLIP.test(requested)) return false;
    if (seconds > MAX_DISCOVERY_SECONDS) return false;
  }
  return true;
}

export function filterDiscoveryMusicResults(results, query = "") {
  return (Array.isArray(results) ? results : []).filter((result) => isDiscoveryMusicCandidate(result, query));
}

function queryCoverage(result, query) {
  const requested = new Set(words(query));
  const candidate = new Set(words(`${result?.title || ""} ${result?.channel || ""}`));
  if (!requested.size) return 0;
  return [...requested].filter((word) => candidate.has(word)).length / requested.size;
}

export function officialMusicScore(result, query) {
  const title = String(result?.title || "");
  const channel = String(result?.channel || "");
  const description = String(result?.description || "");
  const haystack = `${title} ${channel} ${description}`;
  const normalizedChannel = channel.toLowerCase().trim();
  const requested = String(query || "");
  const wantsVideo = /\b(?:music\s+video|video|mv)\b/i.test(requested);
  const queryWords = new Set(words(query));
  const candidateWords = new Set(words(`${title} ${channel}`));
  let score = 0;

  const isTopic = /\s-\s*topic$/i.test(channel) || /\btopic$/i.test(normalizedChannel);
  const isOfficialAudio = /\bofficial\s+audio\b/i.test(title);

  if (/\bvevo\b/i.test(channel) || /vevo$/i.test(normalizedChannel)) score += 130;
  if (isTopic) score += 125;
  if (/\bofficial\b/i.test(channel)) score += 80;

  // For a plain song query, prefer the label/artist master-style upload over
  // a music-video encode when both match equally well. Respect an explicit
  // request for a video rather than forcing the audio-first preference.
  if (!wantsVideo && isTopic) score += 115;
  if (!wantsVideo && isOfficialAudio) score += 90;

  const positiveTitleScore = POSITIVE_TITLE_PATTERNS.reduce(
    (best, [pattern, points]) => (pattern.test(title) ? Math.max(best, points) : best),
    0,
  );
  score += positiveTitleScore;
  for (const [pattern, points] of NEGATIVE_PATTERNS) {
    if (pattern.test(haystack) && !pattern.test(query)) score += points;
  }

  if (queryWords.size) {
    let matched = 0;
    queryWords.forEach((word) => {
      if (candidateWords.has(word)) matched += 1;
    });
    score += Math.round((matched / queryWords.size) * 60);
  }

  return score;
}

export function rankOfficialMusicResults(results, query) {
  return filterDiscoveryMusicResults(results, query)
    .map((result, index) => ({ result, index, coverage: queryCoverage(result, query), score: officialMusicScore(result, query) }))
    .sort((left, right) => right.coverage - left.coverage || right.score - left.score || left.index - right.index)
    .map(({ result }) => result);
}
