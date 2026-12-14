"use client";
/* eslint-disable jsx-a11y/media-has-caption */
import { useEffect, useRef, useState } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import { Music, Pause, Play, SkipBack, SkipForward, Trash2, Upload } from "lucide-react";
import AccessibleDialog from "@/components/AccessibleDialog";
import EmptyState from "@/components/EmptyState";
import UserMessage from "@/components/UserMessage";
import EqualizerPanel from "@/components/Equalizer/EqualizerPanel";
import { playPause } from "@/redux/features/playerSlice";
import { createEqualizerChain } from "@/utils/equalizer.mjs";
import {
  LOCAL_AUDIO_ACCEPT,
  clearLocalFiles,
  formatBytes,
  isAudioFile,
  isQuotaError,
  listLocalFiles,
  readLocalFileDetails,
  removeLocalFile,
  saveLocalFile,
} from "@/utils/localFiles.mjs";
import { formatDuration } from "@/utils/trackDuration.mjs";
import { resumeAudioContext } from "@/utils/nativeAudio.mjs";
import { publishMediaMetadata, publishMediaPlaybackState } from "@/utils/mediaSessionCompatibility.mjs";

const SESSION_ACTIONS = ["play", "pause", "stop", "previoustrack", "nexttrack", "seekto", "seekbackward", "seekforward"];
const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

function Artwork({ file, className = "" }) {
  return file?.artwork
    ? <img src={file.artwork} alt="" className={`object-cover ${className}`} />
    : <span className={`grid place-items-center bg-gradient-to-br from-[#122749] to-[#0E7385] ${className}`}><Music size="1em" aria-hidden="true" className="h-1/2 w-1/2 text-white/80" /></span>;
}

// Own component so the 4-per-second time updates don't re-render the whole list.
function SeekBar({ audioRef, fileId }) {
  const [time, setTime] = useState({ position: 0, duration: 0 });
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return undefined;
    const update = () => setTime({ position: audio.currentTime || 0, duration: Number.isFinite(audio.duration) ? audio.duration : 0 });
    update();
    for (const name of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) audio.addEventListener(name, update);
    return () => { for (const name of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) audio.removeEventListener(name, update); };
  }, [audioRef, fileId]);
  const { position, duration } = time;
  return (
    <div className="mt-3 flex items-center gap-3 text-xs tabular-nums text-[#9aa8b5]">
      <span className="w-10 text-right">{formatDuration(position) === "—" ? "0:00" : formatDuration(position)}</span>
      <input
        type="range"
        min="0"
        max={duration || 0}
        step="1"
        value={Math.min(position, duration || 0)}
        disabled={!duration}
        aria-label="Seek"
        aria-valuetext={`${formatDuration(position) === "—" ? "0:00" : formatDuration(position)} of ${formatDuration(duration)}`}
        onChange={(event) => { if (audioRef.current) audioRef.current.currentTime = Number(event.target.value); }}
        style={{ "--fill": `${duration ? (position / duration) * 100 : 0}%` }}
        className="kasa-range h-11 min-w-0 flex-1 disabled:opacity-40"
      />
      <span className="w-10">{formatDuration(duration)}</span>
    </div>
  );
}

// "Your files": music from this device, played through HeyKasa's equalizer.
// One <audio> element; YouTube songs never go through this player or its equalizer.
export default function LocalFilesView() {
  const dispatch = useDispatch();
  const store = useStore();
  const equalizer = useSelector((state) => state.settings.equalizer);
  const masterVolume = useSelector((state) => state.settings.masterVolume);
  const youtubePlaying = useSelector((state) => state.player.isPlaying);
  const [files, setFiles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [supported, setSupported] = useState(true);
  const [adding, setAdding] = useState(null);
  const [notice, setNotice] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [currentId, setCurrentId] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [eqUnavailable, setEqUnavailable] = useState(false);
  const audioRef = useRef(null);
  const inputRef = useRef(null);
  const listHeadingRef = useRef(null);
  const engineRef = useRef(null);
  if (!engineRef.current) engineRef.current = { graph: null, url: "", sessionOwned: false, files: [], currentId: null };
  const engine = engineRef.current;
  engine.files = files;
  engine.currentId = currentId;

  const current = files.find((file) => file.id === currentId) || null;
  const totalBytes = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

  useEffect(() => {
    if (typeof indexedDB === "undefined") {
      setSupported(false);
      setLoaded(true);
      return undefined;
    }
    let active = true;
    listLocalFiles()
      .then((list) => { if (active) setFiles(list); })
      .catch(() => { if (active) setSupported(false); }) // e.g. private browsing blocks storage
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => { engine.graph?.chain.apply(equalizer); }, [engine, equalizer]);
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = Number.isFinite(masterVolume) ? Math.min(1, Math.max(0, masterVolume)) : 1;
  }, [masterVolume]);
  // A YouTube song started: your files stop, so the two never play over each other.
  useEffect(() => { if (youtubePlaying) audioRef.current?.pause(); }, [youtubePlaying]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
      if (engine.graph) void engine.graph.context.close().catch(() => {});
      if (engine.url) URL.revokeObjectURL(engine.url);
      const session = globalThis.navigator?.mediaSession;
      if (engine.sessionOwned && session) {
        for (const action of SESSION_ACTIONS) { try { session.setActionHandler(action, null); } catch { /* unsupported action */ } }
        try { session.metadata = null; } catch { /* optional */ }
      }
    };
  }, [engine]);

  const ensureGraph = () => {
    if (engine.graph !== null) return engine.graph;
    let context;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      context = new AudioContext();
      const chain = createEqualizerChain(context, context.createMediaElementSource(audioRef.current));
      chain.apply(store.getState().settings.equalizer);
      engine.graph = { context, chain };
    } catch {
      void context?.close().catch(() => {});
      engine.graph = false; // play without the equalizer rather than not at all
      setEqUnavailable(true);
    }
    return engine.graph;
  };

  const playFile = (file) => {
    const audio = audioRef.current;
    if (!file || !audio) return;
    if (engine.currentId !== file.id || !engine.url) {
      if (engine.url) URL.revokeObjectURL(engine.url);
      engine.url = URL.createObjectURL(file.blob);
      audio.src = engine.url;
      engine.currentId = file.id;
      setCurrentId(file.id);
    }
    const graph = ensureGraph();
    if (store.getState().player.isPlaying) dispatch(playPause(false));
    // Unsupported files surface through the audio element's error event.
    Promise.all([graph ? resumeAudioContext(graph.context) : null, audio.play()]).catch(() => {});
  };

  const step = (offset) => {
    const audio = audioRef.current;
    const index = engine.files.findIndex((file) => file.id === engine.currentId);
    if (offset < 0 && audio && audio.currentTime > 3) { audio.currentTime = 0; return; }
    const next = engine.files[index + offset];
    if (next) playFile(next);
    else if (offset < 0 && audio) audio.currentTime = 0;
  };

  const togglePlay = (file = current || files[0]) => {
    const audio = audioRef.current;
    if (file?.id === engine.currentId && audio && !audio.paused) audio.pause();
    else playFile(file);
  };

  const claimMediaSession = () => {
    const session = navigator.mediaSession;
    const file = engine.files.find((item) => item.id === engine.currentId);
    if (!session || !file) return;
    publishMediaMetadata(session, {
      title: file.title,
      artist: file.artist,
      album: file.album,
      artwork: file.artwork ? [{ src: file.artwork, type: "image/jpeg" }] : [],
    }, window.MediaMetadata);
    publishMediaPlaybackState(session, true);
    const handlers = {
      play: () => playFile(engine.files.find((item) => item.id === engine.currentId)),
      pause: () => audioRef.current?.pause(),
      stop: () => audioRef.current?.pause(),
      previoustrack: () => step(-1),
      nexttrack: () => step(1),
      seekto: (details) => { if (audioRef.current && Number.isFinite(details?.seekTime)) audioRef.current.currentTime = details.seekTime; },
    };
    // Replaces the YouTube player's handlers while your file plays; it sets its own again when it starts.
    for (const action of SESSION_ACTIONS) { try { session.setActionHandler(action, handlers[action] || null); } catch { /* unsupported action */ } }
    engine.sessionOwned = true;
  };

  const stopPlayback = () => {
    const audio = audioRef.current;
    audio?.pause();
    audio?.removeAttribute("src");
    audio?.load();
    if (engine.url) URL.revokeObjectURL(engine.url);
    engine.url = "";
    engine.currentId = null;
    setCurrentId(null);
  };

  const addFiles = async (fileList) => {
    if (adding || !supported) return;
    const picked = Array.from(fileList || []);
    const audioFiles = picked.filter(isAudioFile);
    const skipped = picked.length - audioFiles.length;
    if (inputRef.current) inputRef.current.value = "";
    if (!audioFiles.length) {
      if (picked.length) setNotice({ tone: "warning", title: "No music files found", message: "Add MP3, M4A, AAC, FLAC, OGG, Opus or WAV files." });
      return;
    }
    setNotice(null);
    // Ask the browser not to clear these files when the device runs low on space.
    void globalThis.navigator?.storage?.persist?.().catch(() => {});
    const known = new Set(engine.files.map((file) => `${file.name}:${file.size}`));
    let added = 0;
    let duplicates = 0;
    try {
      for (const [index, file] of audioFiles.entries()) {
        setAdding({ done: index, total: audioFiles.length });
        const key = `${file.name}:${file.size}`;
        if (known.has(key)) { duplicates += 1; continue; }
        const details = await readLocalFileDetails(file);
        const record = { id: newId(), name: file.name, type: file.type, size: file.size, addedAt: Date.now(), ...details, blob: file };
        await saveLocalFile(record);
        known.add(key);
        added += 1;
        setFiles((list) => [...list, record]);
      }
      const extra = [duplicates && `${plural(duplicates, "file")} already in Your files.`, skipped && `${plural(skipped, "file")} skipped: not music.`].filter(Boolean).join(" ");
      setNotice({ tone: "success", title: added ? `Added ${plural(added, "file")}` : "Nothing new to add", message: extra || undefined });
    } catch (error) {
      setNotice(isQuotaError(error)
        ? { title: "Not enough space on this device", message: `${added} of ${audioFiles.length} added. Remove some files here or free up space on your device, then add the rest again.` }
        : { title: "Couldn't add your files", message: `${added} of ${audioFiles.length} added. Try again, or add fewer files at once.` });
    } finally {
      setAdding(null);
    }
  };

  const remove = async (file) => {
    try {
      await removeLocalFile(file.id);
      if (file.id === engine.currentId) stopPlayback();
      setFiles((list) => list.filter((item) => item.id !== file.id));
      listHeadingRef.current?.focus();
    } catch {
      setNotice({ title: "Couldn't remove this file", message: "Try again. If it keeps happening, reload the page." });
    }
  };

  const removeAll = async () => {
    setConfirmClear(false);
    try {
      await clearLocalFiles();
      stopPlayback();
      setFiles([]);
      setNotice({ tone: "success", title: "Removed all files from HeyKasa", message: "The originals on your device weren't touched." });
    } catch {
      setNotice({ title: "Couldn't remove your files", message: "Try again. If it keeps happening, reload the page." });
    }
  };

  const onDragOver = (event) => {
    if (!supported || !Array.from(event.dataTransfer?.types || []).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };

  return (
    <main
      className="page page-library text-white"
      onDragOver={onDragOver}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
      onDrop={(event) => {
        if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        addFiles(event.dataTransfer.files);
      }}
    >
      <header className="page-hero">
        <div>
          <p className="eyebrow">Your Library</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Your files</h1>
          <p className="mt-2 max-w-xl text-sm text-[#9aa8b5]">Your files stay on this device. HeyKasa never uploads or shares them.</p>
        </div>
        <button type="button" onClick={() => inputRef.current?.click()} disabled={!supported || Boolean(adding)} className="btn-primary h-11 px-5 text-sm disabled:opacity-60">
          <Upload size="1em" aria-hidden="true" /> Add files
        </button>
        <input ref={inputRef} type="file" accept={LOCAL_AUDIO_ACCEPT} multiple hidden onChange={(event) => addFiles(event.target.files)} />
      </header>

      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => { setPlaying(true); claimMediaSession(); }}
        onPause={() => { setPlaying(false); if (engine.sessionOwned) publishMediaPlaybackState(navigator.mediaSession, false); }}
        onEnded={() => step(1)}
        onError={() => { if (engine.url) setNotice({ title: "This file can't play here", message: "This browser can't play this file's format. Try an MP3 or M4A copy." }); }}
      />

      {supported ? (
        <div aria-hidden="true" className={`mb-6 hidden rounded-xl border-2 border-dashed px-5 py-5 text-center text-sm transition-colors [@media(pointer:fine)]:block ${dragging ? "border-[#3CC8D8] bg-[#0E7385]/15 text-white" : "border-white/15 text-[#9aa8b5]"}`}>
          {dragging ? "Drop to add these files" : "Drag music files anywhere onto this page to add them."}
        </div>
      ) : null}

      <div aria-live="polite" className="empty:hidden mb-6 space-y-3">
        {adding ? <p className="text-sm text-[#9aa8b5]">Adding file {adding.done + 1} of {adding.total}…</p> : null}
        {notice ? <UserMessage tone={notice.tone || "error"} title={notice.title} message={notice.message} /> : null}
        {eqUnavailable ? <UserMessage tone="info" title="Equalizer unavailable" message="This browser can't process audio, so your files play without the equalizer." /> : null}
      </div>

      {current ? (
        <section aria-label="Now playing" className="glass-panel mb-6 rounded-xl p-4">
          <div className="flex items-center gap-3">
            <Artwork file={current} className="hidden h-14 w-14 shrink-0 rounded sm:grid" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{current.title}</p>
              <p className="truncate text-sm text-[#9aa8b5]">{current.artist || "Unknown artist"}</p>
            </div>
            <button type="button" aria-label="Previous" title="Previous" onClick={() => step(-1)} className="icon-btn"><SkipBack size="1em" /></button>
            <button type="button" aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} onClick={() => togglePlay(current)} className="btn-primary grid h-11 w-11 shrink-0 place-items-center rounded-full p-0">
              {playing ? <Pause size="1em" /> : <Play size="1em" />}
            </button>
            <button type="button" aria-label="Next" title="Next" onClick={() => step(1)} className="icon-btn"><SkipForward size="1em" /></button>
          </div>
          <SeekBar audioRef={audioRef} fileId={currentId} />
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] lg:items-start">
        <section aria-labelledby="your-files-heading" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="your-files-heading" ref={listHeadingRef} tabIndex={-1} className="text-xl font-bold outline-none">On this device</h2>
              {files.length ? <p className="mt-1 text-sm text-[#9aa8b5]">{plural(files.length, "file")}, {formatBytes(totalBytes)} used</p> : null}
            </div>
            {files.length ? (
              <button type="button" onClick={() => setConfirmClear(true)} className="btn-ghost min-h-11 px-4 text-sm">
                <Trash2 size="1em" aria-hidden="true" /> Remove all
              </button>
            ) : null}
          </div>

          {!loaded ? <div className="h-40 animate-shimmer rounded-xl bg-white/[0.04]" /> : null}
          {loaded && !supported ? (
            <EmptyState title="This browser can't keep files" message="Your files need browser storage, which is turned off here (private browsing can do this). Try a regular window or another browser." />
          ) : null}
          {loaded && supported && !files.length ? (
            <EmptyState title="Add music from this device" message="Choose MP3, M4A, FLAC, OGG, Opus or WAV files. They stay on this device and play with your equalizer." actionLabel="Choose files" onAction={() => inputRef.current?.click()} />
          ) : null}
          {files.length ? (
            <ul className="space-y-1">
              {files.map((file) => {
                const isCurrent = file.id === currentId;
                const label = isCurrent && playing ? `Pause ${file.title}` : `Play ${file.title}`;
                return (
                  <li key={file.id} className={`grid min-h-[64px] grid-cols-[44px_minmax(0,1fr)_auto_44px] items-center gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-white/[0.06] ${isCurrent ? "bg-white/[0.06]" : ""}`}>
                    <button type="button" aria-label={label} title={label} onClick={() => togglePlay(file)} className="relative grid h-11 w-11 place-items-center overflow-hidden rounded">
                      <Artwork file={file} className="absolute inset-0 h-full w-full" />
                      <span className="relative grid h-full w-full place-items-center bg-black/35 text-white">
                        {isCurrent && playing ? <Pause size="1em" aria-hidden="true" /> : <Play size="1em" aria-hidden="true" />}
                      </span>
                    </button>
                    <div className="min-w-0">
                      <p className={`truncate text-sm font-semibold ${isCurrent ? "text-[#3CC8D8]" : "text-white"}`}>{file.title}</p>
                      <p className="truncate text-xs text-[#9aa8b5]">{[file.artist || "Unknown artist", file.album].filter(Boolean).join(", ")}</p>
                    </div>
                    <span className="text-xs tabular-nums text-[#9aa8b5]">{formatDuration(file.duration)}</span>
                    <button type="button" aria-label={`Remove ${file.title}`} title="Remove" onClick={() => remove(file)} className="icon-btn"><Trash2 size="1em" /></button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section aria-labelledby="your-files-eq" className="glass-panel min-w-0 rounded-xl p-4 sm:p-5">
          <h2 id="your-files-eq" className="text-xl font-bold">Equalizer</h2>
          <p className="mb-3 mt-1 text-xs text-[#9aa8b5]">Applies only to your files. Songs from YouTube play as YouTube sends them.</p>
          <EqualizerPanel />
        </section>
      </div>

      <AccessibleDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        titleId="remove-all-files-title"
        describedBy="remove-all-files-description"
        closeLabel="Keep my files"
        panelClassName="w-full max-w-sm rounded-xl border border-[var(--hairline)] bg-[var(--navy-raised)] p-5 text-white shadow-2xl"
      >
        <h2 id="remove-all-files-title" className="text-xl font-bold">Remove all files?</h2>
        <p id="remove-all-files-description" className="mt-2 text-sm text-[var(--muted)]">
          This removes {plural(files.length, "file")} ({formatBytes(totalBytes)}) from HeyKasa on this device. The originals on your device aren&apos;t touched.
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setConfirmClear(false)} className="btn-ghost min-h-11 px-4 text-sm">Cancel</button>
          <button type="button" onClick={removeAll} className="min-h-11 rounded-full bg-red-600 px-4 text-sm font-semibold text-white transition hover:bg-red-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">Remove all</button>
        </div>
      </AccessibleDialog>
    </main>
  );
}
