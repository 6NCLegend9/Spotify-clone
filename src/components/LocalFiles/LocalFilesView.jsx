"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Music, Pause, Play, SkipBack, SkipForward, Trash2, Upload } from "lucide-react";
import AccessibleDialog from "@/components/AccessibleDialog";
import EmptyState from "@/components/EmptyState";
import UserMessage from "@/components/UserMessage";
import EqualizerPanel from "@/components/Equalizer/EqualizerPanel";
import FxEq from "@/components/FxEq";
import {
  LOCAL_AUDIO_ACCEPT,
  clearLocalFiles,
  formatBytes,
  isAudioFile,
  isQuotaError,
  knownOwner,
  listLocalFiles,
  readLocalFileDetails,
  removeLocalFile,
  saveLocalFile,
} from "@/utils/localFiles.mjs";
import { getActiveAccountOwner, subscribeActiveAccountOwner } from "@/utils/accountStorage.mjs";
import { formatDuration } from "@/utils/trackDuration.mjs";
import * as localPlayer from "./localPlayerStore";

const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

function Artwork({ file, className = "" }) {
  return file?.artwork
    ? <img src={file.artwork} alt="" className={`object-cover ${className}`} />
    : <span className={`grid place-items-center bg-gradient-to-br from-[var(--navy-raised)] to-[var(--ocean)] ${className}`}><Music size="1em" aria-hidden="true" className="h-1/2 w-1/2 text-white/80" /></span>;
}

// Own component so the 4-per-second time updates don't re-render the whole list.
function SeekBar() {
  const position = localPlayer.useLocalPlayer((state) => state.position);
  const duration = localPlayer.useLocalPlayer((state) => state.duration);
  const time = (seconds) => (formatDuration(seconds) === "—" ? "0:00" : formatDuration(seconds));
  return (
    <div className="mt-3 flex items-center gap-3 text-xs tabular-nums text-[var(--muted)]">
      <span className="w-10 text-right">{time(position)}</span>
      <input
        type="range"
        min="0"
        max={duration || 0}
        step="1"
        value={Math.min(position, duration || 0)}
        disabled={!duration}
        aria-label="Seek"
        aria-valuetext={`${time(position)} of ${formatDuration(duration)}`}
        onChange={(event) => localPlayer.seek(Number(event.target.value))}
        style={{ "--fill": `${duration ? (position / duration) * 100 : 0}%` }}
        className="kasa-range h-11 min-w-0 flex-1 disabled:opacity-40"
      />
      <span className="w-10">{formatDuration(duration)}</span>
    </div>
  );
}

// "Your files": music from this device, played through HeyKasa's equalizer.
// The player itself lives in localPlayerStore (mounted app-wide by <LocalPlayer />); this page
// lists the files and tells it what to play. YouTube songs never go through it or its equalizer.
export default function LocalFilesView() {
  const [files, setFiles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [supported, setSupported] = useState(true);
  const [adding, setAdding] = useState(null);
  const [notice, setNotice] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const currentId = localPlayer.useLocalPlayer((state) => state.currentId);
  const playing = localPlayer.useLocalPlayer((state) => state.playing);
  const canSkip = localPlayer.useLocalPlayer(localPlayer.canSkipLocalFile);
  const failedId = localPlayer.useLocalPlayer((state) => state.failedId);
  const eqUnavailable = localPlayer.useLocalPlayer((state) => state.eqUnavailable);
  // The same owner localFiles.mjs opens its database for, so the list reloads on an account switch.
  const owner = useSyncExternalStore(subscribeActiveAccountOwner, getActiveAccountOwner, () => undefined);
  const inputRef = useRef(null);
  const listHeadingRef = useRef(null);

  const current = files.find((file) => file.id === currentId) || null;
  const totalBytes = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

  useEffect(() => {
    if (typeof indexedDB === "undefined") {
      setSupported(false);
      setLoaded(true);
      return undefined;
    }
    let active = true;
    setFiles([]);
    setLoaded(false);
    listLocalFiles()
      .then((list) => { if (active) setFiles(list); })
      .catch(() => { if (active) setSupported(false); }) // e.g. private browsing blocks storage
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [owner]);

  // The player keeps the list so next/previous and auto-advance work after leaving this page.
  useEffect(() => { if (loaded && supported) localPlayer.setFiles(files); }, [files, loaded, supported]);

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
    const known = new Set(files.map((file) => `${file.name}:${file.size}`));
    let added = 0;
    let duplicates = 0;
    try {
      setAdding({ done: 0, total: audioFiles.length });
      // Every file goes to the account that started adding; signing in or out midway stops the rest.
      const owner = await knownOwner();
      const switched = () => getActiveAccountOwner() !== owner;
      for (const [index, file] of audioFiles.entries()) {
        setAdding({ done: index, total: audioFiles.length });
        const key = `${file.name}:${file.size}`;
        if (known.has(key)) { duplicates += 1; continue; }
        const details = await readLocalFileDetails(file);
        if (switched()) break;
        const record = { id: newId(), name: file.name, type: file.type, size: file.size, addedAt: Date.now(), ...details, blob: file };
        await saveLocalFile(record, owner);
        if (switched()) break;
        known.add(key);
        added += 1;
        setFiles((list) => [...list, record]);
      }
      if (switched()) {
        setNotice({ tone: "warning", title: "Stopped adding files", message: "The account changed while files were being added. Add them again if you want them here." });
        return;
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
          <h1 className="mt-2">Your files</h1>
          <p className="mt-2 max-w-xl text-sm text-[var(--muted)]">Your files stay on this device. HeyKasa never uploads or shares them.</p>
        </div>
        <button type="button" onClick={() => inputRef.current?.click()} disabled={!supported || Boolean(adding)} className="btn-primary h-11 px-5 text-sm disabled:opacity-60">
          <Upload size="1em" aria-hidden="true" /> Add files
        </button>
        <input ref={inputRef} type="file" accept={LOCAL_AUDIO_ACCEPT} multiple hidden onChange={(event) => addFiles(event.target.files)} />
      </header>

      {supported ? (
        <div aria-hidden="true" className={`mb-6 hidden rounded-xl border-2 border-dashed px-5 py-5 text-center text-sm transition-colors [@media(pointer:fine)]:block ${dragging ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--ocean)_15%,transparent)] text-white" : "border-white/15 text-[var(--muted)]"}`}>
          {dragging ? "Drop to add these files" : "Drag music files anywhere onto this page to add them."}
        </div>
      ) : null}

      <div aria-live="polite" className="empty:hidden mb-6 space-y-3">
        {adding ? <p className="text-sm text-[var(--muted)]">Adding file {adding.done + 1} of {adding.total}…</p> : null}
        {notice ? <UserMessage tone={notice.tone || "error"} title={notice.title} message={notice.message} /> : null}
        {failedId ? <UserMessage title="This file can't play here" message="This browser can't play this file's format. Try an MP3 or M4A copy." /> : null}
        {eqUnavailable ? <UserMessage tone="info" title="Equalizer unavailable" message="This browser can't process audio, so your files play without the equalizer." /> : null}
      </div>

      {current ? (
        <section aria-label="Now playing" className="glass-panel mb-6 rounded-xl p-4">
          <div className="flex items-center gap-3">
            <Artwork file={current} className="hidden h-14 w-14 shrink-0 rounded sm:grid" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{current.title}</p>
              <p className="truncate text-sm text-[var(--muted)]">{current.artist || "Unknown artist"}</p>
            </div>
            <button type="button" aria-label="Previous" title="Previous" onClick={() => localPlayer.step(-1)} className="icon-btn"><SkipBack size="1em" /></button>
            <button type="button" aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} onClick={() => localPlayer.toggle(current.id)} className="btn-primary grid h-11 w-11 shrink-0 place-items-center rounded-full p-0">
              {playing ? <Pause size="1em" /> : <Play size="1em" />}
            </button>
            <button type="button" aria-label="Next" title="Next" disabled={!canSkip} onClick={() => localPlayer.step(1)} className="icon-btn disabled:opacity-40"><SkipForward size="1em" /></button>
          </div>
          <SeekBar />
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] lg:items-start">
        <section aria-labelledby="your-files-heading" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="your-files-heading" ref={listHeadingRef} tabIndex={-1} className="text-xl font-bold outline-none">On this device</h2>
              {files.length ? <p className="mt-1 text-sm text-[var(--muted)]">{plural(files.length, "file")}, {formatBytes(totalBytes)} used</p> : null}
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
                    <button type="button" aria-label={label} title={label} onClick={() => localPlayer.toggle(file.id)} className="group relative grid h-11 w-11 place-items-center overflow-hidden rounded">
                      <Artwork file={file} className="absolute inset-0 h-full w-full" />
                      <span className="relative grid h-full w-full place-items-center bg-black/35 text-white">
                        {isCurrent && playing ? (
                          <>
                            <FxEq className="!mr-0 group-hover:hidden group-focus-visible:hidden" />
                            <Pause size="1em" aria-hidden="true" className="hidden group-hover:block group-focus-visible:block" />
                          </>
                        ) : <Play size="1em" aria-hidden="true" />}
                      </span>
                    </button>
                    <div className="min-w-0">
                      <p className={`truncate text-sm font-semibold ${isCurrent ? "text-[var(--accent)]" : "text-white"}`}>{file.title}</p>
                      <p className="truncate text-xs text-[var(--muted)]">{[file.artist || "Unknown artist", file.album].filter(Boolean).join(", ")}</p>
                    </div>
                    <span className="text-xs tabular-nums text-[var(--muted)]">{formatDuration(file.duration)}</span>
                    <button type="button" aria-label={`Remove ${file.title}`} title="Remove" onClick={() => remove(file)} className="icon-btn"><Trash2 size="1em" /></button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section aria-labelledby="your-files-eq" className="glass-panel min-w-0 rounded-xl p-4 sm:p-5">
          <h2 id="your-files-eq" className="text-xl font-bold">Equalizer</h2>
          <p className="mb-3 mt-1 text-xs text-[var(--muted)]">The same equalizer as in Settings. It applies to your files; songs from YouTube play as YouTube sends them.</p>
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
