import { createSlice } from '@reduxjs/toolkit';
import { decodeTrackFields } from '../../utils/text.js';
import { normalizePlaybackSnapshot } from '../../utils/playbackSnapshot.mjs';
import { parsePlaylistMix } from '../../utils/transitions.mjs';
import {
  editUpcomingQueue,
  queueOccurrenceMatches,
  resolveQueueStartIndex,
  restoreQueueOccurrenceState,
  reorderContextUpcoming,
} from '../../utils/playerQueue.mjs';
import { canonicalSongIdentity, sameRadioSongFamily } from '../../utils/songIdentity.mjs';
import { isMusicPlaybackCandidate } from '../../utils/officialMusicSearch.mjs';
import {
  collectRadioArtistExclusions,
  radioArtistIdentity,
  preserveRadioReplacementMetadata,
  retargetRadioPlaybackContext,
} from '../../utils/radioSeed.mjs';

const initialState = {
  currentSongs: [],
  currentIndex: 0,
  isActive: false,
  isPlaying: false,
  activeSong: {},
  youtubeVideo: null,
  youtubeQueue: [],
  fullScreen: false,
  position: 0,
  restorePosition: null,
  playbackOwner: null,
  queueUndo: null,
  queueMode: 'radio',
  queueManualEnd: false,
  playbackContext: null,
  userQueue: [],
  history: [],
  queueSequence: 0,
  shuffleEnabled: false,
  unshuffledQueueEntryIds: [],
  playbackIntentRevision: 0,
  // A Jam guest's own pause (headphones unplugged, a call): only their speaker stops,
  // the Jam goes on. Transient, never restored.
  localHold: false,
};

// Pending asynchronous Play requests yield to newer playback commands from any
// control (including OS/native controls). Position ticks and provider replacement
// metadata do not invalidate them. This is transient, never restored from disk.
function advancePlaybackIntent(state) {
  state.playbackIntentRevision = (state.playbackIntentRevision || 0) + 1;
}

function normalizeContext(value) {
  if (!value || typeof value !== 'object') return null;
  const type = typeof value.type === 'string' ? value.type.slice(0, 40) : '';
  const id = typeof value.id === 'string' ? value.id.slice(0, 160) : '';
  const name = typeof value.name === 'string' ? value.name.slice(0, 160) : '';
  if (!type && !id && !name) return null;
  // A playlist's mix rides with its context, so the player knows how its songs should change over.
  const mix = parsePlaylistMix(value.mix);
  return { type: type || 'unknown', ...(id ? { id } : {}), ...(name ? { name } : {}), ...(mix ? { mix } : {}) };
}

function decodePlayableYoutubeTrack(rawTrack) {
  const track = decodeTrackFields(rawTrack);
  if (!track?.id) return null;
  const query = [track.seedQuery, track.genre]
    .find((value) => typeof value === 'string' && value.trim()) || '';
  return isMusicPlaybackCandidate(track, query) ? track : null;
}

function trackScopedRadioSeed(rawTrack) {
  const track = decodePlayableYoutubeTrack(rawTrack);
  if (!track?.id) return track;

  const title = typeof track.title === 'string' && track.title.trim()
    ? track.title.trim()
    : typeof track.name === 'string'
      ? track.name.trim()
      : '';
  const artist = [
    track.channel,
    track.primaryArtists,
    track.subtitle,
    track.author,
    track.author_name,
  ].find((value) => typeof value === 'string' && value.trim())?.trim() || '';
  const inheritedSeed = typeof track.seedQuery === 'string' ? track.seedQuery.trim() : '';
  const inheritedGenre = typeof track.genre === 'string' ? track.genre.trim() : '';
  const inheritedRadioArtist = typeof track.radioSeedArtist === 'string'
    ? track.radioSeedArtist.trim()
    : '';
  const seedQuery = inheritedSeed || [artist, title].filter(Boolean).join(' ');
  const radioSeedArtist = inheritedRadioArtist || radioArtistIdentity(track) || artist;

  return {
    ...track,
    ...(artist ? { channel: artist } : {}),
    ...(seedQuery ? { seedQuery } : {}),
    ...(inheritedGenre ? { genre: inheritedGenre } : {}),
    ...(radioSeedArtist ? { radioSeedArtist } : {}),
  };
}

function radioOriginContext(track) {
  if (!track?.id) return null;
  const artist = typeof track.channel === 'string' ? track.channel.trim() : '';
  const title = typeof track.title === 'string' ? track.title.trim() : '';
  const seed = typeof track.seedQuery === 'string' ? track.seedQuery.trim() : '';
  return {
    type: 'radio',
    id: String(track.id),
    name: seed || [artist, title].filter(Boolean).join(' ') || 'Radio',
  };
}

function pruneAutomaticRadioUpcoming(queue, current, { history = [] } = {}) {
  const list = Array.isArray(queue) ? queue : [];
  if (!current?.id || list.length < 2) return list;
  const currentIndex = currentOccurrenceIndex(list, current);
  if (currentIndex < 0) return list;

  const head = list.slice(0, currentIndex + 1);
  const upcoming = list.slice(currentIndex + 1);
  const recentArtists = new Set(collectRadioArtistExclusions({
    history,
    current,
    historyLimit: 6,
    upcomingLimit: 0,
  }));
  const seenAutoArtists = new Set();
  const next = [];

  for (const entry of upcoming) {
    if (!entry?.id) continue;
    const artist = radioArtistIdentity(entry);
    if (entry.queueSource === 'user') {
      next.push(entry);
      continue;
    }
    if (sameRadioSongFamily(entry, current)) continue;
    if (next.some((kept) => kept?.queueSource !== 'user' && sameRadioSongFamily(entry, kept))) continue;
    if (artist && recentArtists.has(artist)) continue;
    if (artist && seenAutoArtists.has(artist)) continue;
    if (artist) seenAutoArtists.add(artist);
    next.push(entry);
  }

  return [...head, ...next];
}

function syncLegacyQueueMode(state) {
  state.queueManualEnd = state.queueMode === 'collection';
}

function nextQueueEntry(state, rawTrack, source = 'context') {
  const decoded = decodePlayableYoutubeTrack(rawTrack);
  if (!decoded?.id) return null;
  let queueEntryId;
  // Hydrated Jam queues can carry occurrence ids without a matching counter.
  // New rows must not alias a current, queued or previously played occurrence.
  do {
    state.queueSequence = Number.isSafeInteger(state.queueSequence)
      && state.queueSequence >= 0 && state.queueSequence < Number.MAX_SAFE_INTEGER
      ? state.queueSequence + 1 : 1;
    queueEntryId = `${source}:${state.queueSequence}:${decoded.id}`;
  } while (
    state.youtubeVideo?.queueEntryId === queueEntryId
    || state.youtubeQueue.some((track) => track.queueEntryId === queueEntryId)
    || state.history.some((track) => track.queueEntryId === queueEntryId)
  );
  return {
    ...decoded,
    queueSource: decoded.queueSource === 'user' ? 'user' : source,
    queueEntryId,
  };
}

function normalizeQueueEntry(state, rawTrack, source = 'context') {
  const decoded = decodePlayableYoutubeTrack(rawTrack);
  if (!decoded?.id) return null;
  if (decoded.queueEntryId) {
    return {
      ...decoded,
      queueSource: decoded.queueSource === 'user' ? 'user' : source,
    };
  }
  return nextQueueEntry(state, decoded, source);
}

function sameOccurrence(left, right) {
  if (!left || !right) return false;
  if (left.queueEntryId && right.queueEntryId) return left.queueEntryId === right.queueEntryId;
  return left.id === right.id;
}

function currentOccurrenceIndex(queue, current) {
  if (!current?.id) return -1;
  // Content-id fallback is only for legacy current tracks without an occurrence.
  return queue.findIndex((item) => current.queueEntryId
    ? item?.queueEntryId === current.queueEntryId
    : item?.id === current.id);
}

function pushHistory(state, track) {
  if (!track?.id) return;
  const last = state.history[state.history.length - 1];
  if (last && sameOccurrence(last, track)) return;
  state.history.push({ ...track });
  if (state.history.length > 50) state.history.splice(0, state.history.length - 50);
}

function syncUserQueue(state) {
  const currentIndex = currentOccurrenceIndex(state.youtubeQueue, state.youtubeVideo);
  state.userQueue = state.youtubeQueue.slice(currentIndex + 1)
    .filter((entry) => entry?.queueSource === 'user');
}

const playerSlice = createSlice({
  name: 'player',
  initialState,
  reducers: {
    beginPlaybackRequest: advancePlaybackIntent,
    restorePlayback: (state, action) => {
      // A Play tap before the first session check wins over an older guest snapshot.
      if (action.payload?.owner === 'guest' && state.playbackOwner === null
        && (state.youtubeVideo?.id || state.activeSong?.id)) {
        state.playbackOwner = 'guest';
        return;
      }
      const snapshot = normalizePlaybackSnapshot(action.payload?.snapshot);
      const queueMode = snapshot.queueMode || (snapshot.queueManualEnd ? 'collection' : 'radio');
      const youtubeVideo = decodePlayableYoutubeTrack(snapshot.youtubeVideo);
      let youtubeQueue = (Array.isArray(snapshot.youtubeQueue) ? snapshot.youtubeQueue : [])
        .map((track) => decodePlayableYoutubeTrack(track))
        .filter(Boolean);
      youtubeQueue = restoreQueueOccurrenceState(youtubeQueue, youtubeVideo).queue;
      const history = (Array.isArray(snapshot.history) ? snapshot.history : [])
        .map((track) => decodePlayableYoutubeTrack(track))
        .filter(Boolean);
      if (queueMode === 'radio' && youtubeVideo?.id) {
        youtubeQueue = pruneAutomaticRadioUpcoming(youtubeQueue, youtubeVideo, { history });
      }
      const restoredOccurrences = restoreQueueOccurrenceState(youtubeQueue, youtubeVideo);
      youtubeQueue = restoredOccurrences.queue;
      return {
        ...initialState,
        ...snapshot,
        youtubeVideo,
        youtubeQueue,
        userQueue: restoredOccurrences.userQueue,
        history,
        playbackContext: normalizeContext(snapshot.playbackContext)
          || (queueMode === 'radio' ? radioOriginContext(youtubeQueue[0] || youtubeVideo) : null),
        isPlaying: youtubeVideo?.id || snapshot.activeSong?.id ? snapshot.isPlaying === true : false,
        queueMode,
        queueManualEnd: snapshot.queueManualEnd,
        playbackOwner: action.payload?.owner || null,
        restorePosition: youtubeVideo ? snapshot.position : null,
        playbackIntentRevision: (state.playbackIntentRevision || 0) + 1,
        localHold: false,
      };
    },

    setLocalHold: (state, action) => {
      state.localHold = action.payload === true;
    },

    // The owner changed a playlist's mix while its queue plays: the next song change uses it.
    setPlaybackContextMix: (state, action) => {
      const context = state.playbackContext;
      const mix = parsePlaylistMix(action.payload?.mix);
      if (!context || context.type !== 'playlist' || context.id !== action.payload?.id || !mix) return;
      context.mix = mix;
    },

    setPlaybackPosition: (state, action) => {
      if (!queueOccurrenceMatches(state.youtubeVideo, action.payload)) return;
      if (Number.isFinite(action.payload.position)) {
        state.position = Math.max(0, action.payload.position);
      }
    },

    setActiveSong: (state, action) => {
      advancePlaybackIntent(state);
      state.queueUndo = null;
      state.position = 0;
      state.restorePosition = null;
      state.youtubeVideo = null;
      state.youtubeQueue = [];
      state.userQueue = [];
      state.unshuffledQueueEntryIds = [];
      state.playbackContext = null;
      state.queueMode = 'collection';
      syncLegacyQueueMode(state);
      if (action.payload.song) state.activeSong = decodeTrackFields(action.payload.song);
      if (action.payload.data) state.currentSongs = action.payload.data.map((song) => decodeTrackFields(song));
      if (action.payload.i !== undefined && action.payload.i !== null) state.currentIndex = action.payload.i;
      state.isActive = true;
      state.isPlaying = true;
    },

    nextSong: (state, action) => {
      if (state.currentSongs.length > 0) {
        advancePlaybackIntent(state);
        state.activeSong = decodeTrackFields(state.currentSongs[action.payload]);
        state.currentIndex = action.payload;
        state.isActive = true;
        state.isPlaying = true;
      }
    },

    prevSong: (state, action) => {
      if (state.currentSongs.length > 0) {
        advancePlaybackIntent(state);
        state.activeSong = decodeTrackFields(state.currentSongs[action.payload]);
        state.currentIndex = action.payload;
        state.isActive = true;
        state.isPlaying = true;
      }
    },

    playPause: {
      prepare: (playing, { intent = true } = {}) => ({ payload: playing, meta: { intent } }),
      reducer: (state, action) => {
        if (action.meta?.intent !== false) advancePlaybackIntent(state);
        state.isPlaying = action.payload;
      },
    },

    setYoutubeVideo: (state, action) => {
      state.queueUndo = null;
      state.position = 0;
      state.restorePosition = null;
      let nextVideo = decodePlayableYoutubeTrack(action.payload);
      if (!nextVideo?.id) return;
      advancePlaybackIntent(state);

      if (nextVideo?.id && state.youtubeVideo?.id && state.queueMode === 'radio'
        && !state.youtubeQueue.some((item) => item?.id === nextVideo.id)
        && (
          (canonicalSongIdentity(nextVideo)
            && canonicalSongIdentity(nextVideo) === canonicalSongIdentity(state.youtubeVideo))
          || sameRadioSongFamily(nextVideo, state.youtubeVideo)
        )) {
        const currentIndex = state.youtubeQueue.findIndex((item) => sameOccurrence(item, state.youtubeVideo));
        const replacement = state.youtubeQueue
          .slice(currentIndex < 0 ? 0 : currentIndex + 1)
          .find((item) => item?.id && canonicalSongIdentity(item) !== canonicalSongIdentity(state.youtubeVideo));
        if (replacement) nextVideo = replacement;
      }

      if (state.youtubeVideo?.id && nextVideo?.id && !sameOccurrence(state.youtubeVideo, nextVideo)) {
        pushHistory(state, state.youtubeVideo);
      }

      const queuedOccurrence = state.youtubeQueue.find((item) => sameOccurrence(item, nextVideo))
        || state.youtubeQueue.find((item) => item?.id === nextVideo?.id);
      state.youtubeVideo = queuedOccurrence || nextVideo;
      if (state.queueMode === 'radio' && state.youtubeVideo?.id) {
        state.youtubeQueue = pruneAutomaticRadioUpcoming(state.youtubeQueue, state.youtubeVideo, { history: state.history });
      }
      if (state.youtubeVideo) {
        state.activeSong = {};
        state.currentSongs = [];
        state.isActive = false;
        state.isPlaying = true;
      } else {
        state.isPlaying = false;
      }
      syncUserQueue(state);
    },

    // Swap a failed upload for another recording of the same song without
    // treating it as a user skip into history.
    replaceCurrentYoutubeTrack: (state, action) => {
      const replacement = decodePlayableYoutubeTrack(action.payload);
      if (!replacement?.id || !state.youtubeVideo?.id) return;
      if (replacement.id === state.youtubeVideo.id) return;

      state.queueUndo = null;
      state.position = 0;
      state.restorePosition = null;
      const current = state.youtubeVideo;
      const currentIndex = currentOccurrenceIndex(state.youtubeQueue, current);
      const occurrence = currentIndex >= 0 ? state.youtubeQueue[currentIndex] : current;
      const replacementTrack = state.queueMode === 'radio'
        ? preserveRadioReplacementMetadata(current, replacement)
        : replacement;
      const nextEntry = nextQueueEntry(
        state,
        {
          ...replacementTrack,
          ...(current.playlistEntryId ? { playlistEntryId: current.playlistEntryId } : {}),
          queueEntryId: current.queueEntryId || occurrence.queueEntryId,
          queueSource: current.queueSource || occurrence.queueSource || 'context',
        },
        (current.queueSource || occurrence.queueSource) === 'user' ? 'user' : 'context',
      );
      if (!nextEntry) return;
      // Preserve the failed row's queue identity so membership/mode stay stable.
      nextEntry.queueEntryId = current.queueEntryId || occurrence.queueEntryId || nextEntry.queueEntryId;
      if (currentIndex >= 0) {
        state.youtubeQueue[currentIndex] = nextEntry;
      } else {
        state.youtubeQueue.unshift(nextEntry);
      }
      state.youtubeVideo = nextEntry;
      state.playbackContext = retargetRadioPlaybackContext(
        state.playbackContext,
        current.id,
        nextEntry.id,
      );
      state.activeSong = {};
      state.currentSongs = [];
      state.isActive = false;
      state.isPlaying = true;
      syncUserQueue(state);
    },

    playPreviousFromHistory: (state) => {
      const previous = state.history.pop();
      if (!previous?.id) return;
      advancePlaybackIntent(state);

      state.queueUndo = null;
      state.position = 0;
      state.restorePosition = null;
      const queuedOccurrence = state.youtubeQueue[currentOccurrenceIndex(state.youtubeQueue, previous)];
      state.youtubeVideo = queuedOccurrence || previous;
      state.activeSong = {};
      state.currentSongs = [];
      state.isActive = false;
      state.isPlaying = true;
      syncUserQueue(state);
    },

    setYoutubeQueue: (state, action) => {
      state.queueUndo = null;
      const rawQueue = Array.isArray(action.payload) ? action.payload : [];
      const nextQueue = rawQueue
        .map((track) => normalizeQueueEntry(state, track, track?.queueSource === 'user' ? 'user' : 'context'))
        .filter(Boolean);
      const currentIds = new Set(state.youtubeQueue.map((track) => track?.queueEntryId || track?.id).filter(Boolean));
      const sameMembership = nextQueue.length === state.youtubeQueue.length
        && nextQueue.every((track) => currentIds.has(track.queueEntryId || track.id));
      if (!sameMembership) {
        state.queueMode = 'collection';
        state.queueManualEnd = true;
        state.unshuffledQueueEntryIds = nextQueue.map((track) => track.queueEntryId || track.id);
      }
      state.youtubeQueue = nextQueue;
      syncUserQueue(state);
    },

    replaceUpcomingYoutubeQueue: (state, action) => {
      const { tracks, expectedCurrent, expectedOwner, expectedIntentRevision } = action.payload || {};
      const current = state.youtubeVideo;
      if (typeof expectedOwner !== 'string' || state.playbackOwner !== expectedOwner) return;
      // Async station results must not take over a newer selection, including
      // another occurrence of the same song before React has rendered it.
      if (expectedCurrent?.id) {
        if (current?.id !== expectedCurrent.id
          || (current.queueEntryId || null) !== (expectedCurrent.queueEntryId || null)) return;
      } else if (current?.id || state.activeSong?.id
        || expectedIntentRevision !== state.playbackIntentRevision) return;

      const upcoming = (Array.isArray(tracks) ? tracks : [])
        .map((track) => nextQueueEntry(state, { ...track, queueEntryId: null, queueSource: 'context' }))
        .filter(Boolean);
      if (!upcoming.length) return;
      const currentIndex = currentOccurrenceIndex(state.youtubeQueue, current);
      const prefix = current?.id
        ? currentIndex >= 0 ? state.youtubeQueue.slice(0, currentIndex + 1) : [current]
        : [];
      state.queueUndo = null;
      state.youtubeQueue = [...prefix, ...upcoming];
      state.unshuffledQueueEntryIds = state.youtubeQueue.map((track) => track.queueEntryId || track.id);
      if (state.shuffleEnabled) {
        state.youtubeQueue = reorderContextUpcoming(state.youtubeQueue, current?.id ? current : upcoming[0], {
          enabled: true,
          seed: action.payload?.shuffleSeed,
        });
      }
      state.queueMode = 'collection';
      state.queueManualEnd = true;
      if (!current?.id) {
        advancePlaybackIntent(state);
        state.youtubeVideo = upcoming[0];
        state.activeSong = {};
        state.currentSongs = [];
        state.currentIndex = 0;
        state.isActive = false;
        state.isPlaying = true;
        state.position = 0;
        state.restorePosition = null;
      }
      syncUserQueue(state);
    },

    startYoutubePlayback: {
      prepare: (payload) => ({ payload: { ...payload, shuffleSeed: Math.random() } }),
      reducer: (state, action) => {
      const requestedMode = action.payload?.queueMode;
      const queueMode = requestedMode === 'collection'
        ? 'collection'
        : requestedMode === 'radio'
          ? 'radio'
          : action.payload?.autoExtend === false
            ? 'collection'
            : 'radio';
      const autoExtend = action.payload?.autoExtend === true
        ? true
        : action.payload?.autoExtend === false
          ? false
          : queueMode === 'radio';
      let rawTrack = decodePlayableYoutubeTrack(action.payload?.track);
      if (!rawTrack?.id) return;
      if (queueMode === 'radio') rawTrack = trackScopedRadioSeed(rawTrack);
      // Remote transfer: start once at startAt seconds and keep the sender's play/pause state.
      // YouTubePlayer loads the song there through its restorePosition path.
      const startAt = Number.isFinite(action.payload?.startAt) && action.payload.startAt >= 0
        ? Math.min(86400, action.payload.startAt) : null;

      // Search/home radio callers pass only the selected track. Keeping the
      // reducer's queue contract intact is important for explicit contexts and
      // tests; discovery UI must decide what context it intends to supply.
      const rawQueue = Array.isArray(action.payload?.queue) ? action.payload.queue : [];
      const selectedRawIndex = resolveQueueStartIndex(
        rawQueue,
        action.payload?.track,
        action.payload?.index,
      );
      let selectedTrack = null;
      let queue = rawQueue
        .map((item, rawIndex) => {
          const decoded = decodePlayableYoutubeTrack(item);
          if (!decoded?.id) return null;
          const entry = queueMode === 'radio' && decoded.id === rawTrack.id
            ? nextQueueEntry(state, trackScopedRadioSeed({ ...decoded, ...rawTrack }), 'context')
            : nextQueueEntry(state, decoded, 'context');
          if (rawIndex === selectedRawIndex) selectedTrack = entry;
          return entry;
        })
        .filter(Boolean);
      let track = selectedTrack || queue.find((item) => item.id === rawTrack.id);
      if (!track) {
        track = nextQueueEntry(state, rawTrack, 'context');
        if (track) queue.unshift(track);
      }
      if (!track) return;

      advancePlaybackIntent(state);
      state.queueUndo = null;
      state.queueMode = queueMode;
      state.queueManualEnd = !autoExtend;
      state.playbackContext = normalizeContext(action.payload?.context)
        || (queueMode === 'radio' ? radioOriginContext(rawTrack) : null);
      state.userQueue = [];
      state.unshuffledQueueEntryIds = queue.map((item) => item.queueEntryId || item.id);
      if (state.shuffleEnabled) {
        // A fresh launch has no played prefix: shuffle every other occurrence,
        // including songs preceding an explicitly selected middle row.
        queue = reorderContextUpcoming([track, ...queue.filter(item => !sameOccurrence(item, track))], track,
          { enabled: true, seed: action.payload.shuffleSeed });
      }
      state.youtubeQueue = queue;
      state.youtubeVideo = track;
      state.activeSong = {};
      state.currentSongs = [];
      state.currentIndex = Math.max(0, queue.findIndex((item) => sameOccurrence(item, track)));
      state.isActive = false;
      state.isPlaying = action.payload?.playing !== false;
      state.position = startAt || 0;
      state.restorePosition = startAt;
      state.history = [];
      syncUserQueue(state);
      },
    },

    setQueueShuffle: {
      prepare: (enabled) => ({ payload: { enabled: enabled === true, seed: Math.random() } }),
      reducer: (state, action) => {
        const enabled = action.payload?.enabled === true;
        if (state.shuffleEnabled === enabled) return;
        state.queueUndo = null;
        if (enabled) {
          state.unshuffledQueueEntryIds = state.youtubeQueue.map((track) => track.queueEntryId || track.id);
        }
        state.shuffleEnabled = enabled;
        state.youtubeQueue = reorderContextUpcoming(state.youtubeQueue, state.youtubeVideo, {
          enabled,
          originalIdentities: state.unshuffledQueueEntryIds,
          seed: action.payload?.seed,
        });
        syncUserQueue(state);
      },
    },

    editQueue: (state, action) => {
      const currentId = state.youtubeVideo?.queueEntryId || state.youtubeVideo?.id;
      let next;
      if (action.payload?.kind === 'clear') {
        if (!state.userQueue.length || !Number.isFinite(action.payload.now)) return;
        const explicitEntries = new Set(state.userQueue.map((item) => item.queueEntryId).filter(Boolean));
        next = state.youtubeQueue.filter((item) => !explicitEntries.has(item.queueEntryId));
      } else {
        next = editUpcomingQueue(state.youtubeQueue, currentId, action.payload);
      }
      if (next === state.youtubeQueue || !Number.isFinite(action.payload.now)) return;
      state.queueUndo = {
        queue: state.youtubeQueue,
        userQueue: state.userQueue,
        queueMode: state.queueMode,
        queueManualEnd: state.queueManualEnd,
        currentId,
        expiresAt: action.payload.now + 10_000,
      };
      state.youtubeQueue = next;
      syncUserQueue(state);
    },

    undoQueueEdit: (state, action) => {
      const undo = state.queueUndo;
      state.queueUndo = null;
      if (!undo || !Number.isFinite(action.payload?.now) || action.payload.now >= undo.expiresAt
        || undo.currentId !== (state.youtubeVideo?.queueEntryId || state.youtubeVideo?.id)) return;
      state.youtubeQueue = undo.queue;
      state.userQueue = undo.userQueue || [];
      state.queueMode = undo.queueMode || 'collection';
      state.queueManualEnd = typeof undo.queueManualEnd === 'boolean'
        ? undo.queueManualEnd
        : state.queueMode === 'collection';
    },

    expireQueueUndo: (state) => { state.queueUndo = null; },

    addToQueue: (state, action) => {
      const track = nextQueueEntry(state, action.payload, 'user');
      if (!track?.id) return;
      state.queueUndo = null;
      const currentIndex = currentOccurrenceIndex(state.youtubeQueue, state.youtubeVideo);
      const boundary = currentIndex < 0 ? 0 : currentIndex + 1;
      const upcoming = state.youtubeQueue.slice(boundary);
      const pendingUsers = upcoming.filter((item) => item.queueSource === 'user');
      const pendingContext = upcoming.filter((item) => item.queueSource !== 'user');
      state.youtubeQueue = [...state.youtubeQueue.slice(0, boundary), ...pendingUsers, track, ...pendingContext];
      syncUserQueue(state);
    },

    appendToQueue: (state, action) => {
      const tracks = action.payload || [];
      const existingIds = new Set(state.youtubeQueue.map((item) => item.id));
      const radioMode = state.queueMode === 'radio';
      const existingSongIdentities = new Set(
        radioMode
          ? state.youtubeQueue.map((item) => canonicalSongIdentity(item)).filter(Boolean)
          : [],
      );

      tracks.forEach((track) => {
        const decoded = decodePlayableYoutubeTrack(track);
        if (!decoded?.id || existingIds.has(decoded.id)) return;
        const songIdentity = radioMode ? canonicalSongIdentity(decoded) : '';
        if (radioMode && songIdentity && existingSongIdentities.has(songIdentity)) return;
        if (radioMode && state.youtubeQueue.some((item) => sameRadioSongFamily(item, decoded))) return;
        const entry = nextQueueEntry(state, decoded, 'context');
        if (!entry) return;
        state.queueUndo = null;
        state.youtubeQueue.push(entry);
        existingIds.add(entry.id);
        if (songIdentity) existingSongIdentities.add(songIdentity);
      });
      if (radioMode && state.youtubeVideo?.id) {
        state.youtubeQueue = pruneAutomaticRadioUpcoming(state.youtubeQueue, state.youtubeVideo, { history: state.history });
      }
    },

    playNextToQueue: (state, action) => {
      const incoming = decodePlayableYoutubeTrack(action.payload);
      if (!incoming?.id) return;

      state.queueUndo = null;
      const currentIdentity = state.youtubeVideo?.queueEntryId || state.youtubeVideo?.id;
      let currentIndex = currentIdentity
        ? state.youtubeQueue.findIndex((item) => sameOccurrence(item, state.youtubeVideo)
          || item.queueEntryId === currentIdentity || item.id === currentIdentity)
        : -1;

      // Promote the selected upcoming occurrence. Playing a current/past row
      // next is an explicit replay: create a fresh entry without stealing history.
      const candidateIndex = state.youtubeQueue.findIndex((item, index) =>
        index > currentIndex && item?.id === incoming.id && (incoming.queueEntryId
          ? item.queueEntryId === incoming.queueEntryId
          : incoming.playlistEntryId ? item.playlistEntryId === incoming.playlistEntryId : true),
      );
      let track;
      if (candidateIndex >= 0) {
        [track] = state.youtubeQueue.splice(candidateIndex, 1);
        track.queueSource = 'user';
      } else {
        track = nextQueueEntry(state, incoming, 'user');
      }
      if (!track) return;

      const insertIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
      state.youtubeQueue.splice(insertIndex, 0, track);
      syncUserQueue(state);
    },

    setFullScreen: (state, action) => {
      state.fullScreen = action.payload;
    },

  },
});

export const {
  beginPlaybackRequest,
  restorePlayback,
  setPlaybackPosition,
  setActiveSong,
  nextSong,
  prevSong,
  playPause,
  setLocalHold,
  setPlaybackContextMix,
  setYoutubeVideo,
  replaceCurrentYoutubeTrack,
  playPreviousFromHistory,
  setYoutubeQueue,
  replaceUpcomingYoutubeQueue,
  startYoutubePlayback,
  setQueueShuffle,
  editQueue,
  undoQueueEdit,
  expireQueueUndo,
  addToQueue,
  appendToQueue,
  playNextToQueue,
  setFullScreen,
} = playerSlice.actions;

export default playerSlice.reducer;
