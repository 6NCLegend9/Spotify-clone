"use client";

import { useState } from "react";
import { X as FiX } from "lucide-react";
import AccessibleDialog from "./AccessibleDialog";
import { updatePlaylist } from "@/services/playlistApi";
import useAccountScope from "@/hooks/useAccountScope";
import { notifyPlaylistChanged } from "@/utils/playlistEvents.mjs";

// Pick an existing folder or type a new name. Folders exist while they hold a playlist.
export default function MovePlaylistToFolder({ playlist, folders = [], onClose, onSaved }) {
  const scope = useAccountScope();
  const [name, setName] = useState(playlist.folder || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const titleId = `folder-playlist-${playlist._id}`;
  const save = async (event) => {
    event.preventDefault();
    if (busy || !name.trim() || !scope.isCurrent()) return;
    setBusy(true); setError("");
    try {
      const response = await updatePlaylist(playlist._id, "folder", name.trim());
      if (!scope.isCurrent()) return;
      if (!response?.success || !response.data?.playlist) throw new Error(response?.message || "The playlist could not be moved. Try again.");
      notifyPlaylistChanged({ owner: scope.owner, playlist: response.data.playlist });
      onSaved?.(response.data.playlist);
      onClose();
    } catch (cause) {
      if (scope.isCurrent()) setError(cause?.message || "The playlist could not be moved. Try again.");
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  };
  return <AccessibleDialog open onClose={onClose} disableClose={busy} titleId={titleId} panelClassName="w-full max-w-md rounded-xl bg-[var(--navy-panel)] p-5 text-white shadow-2xl sm:p-6">
    <form onSubmit={save}>
      <div className="mb-5 flex items-center justify-between gap-3"><h2 id={titleId} className="text-2xl font-bold">Move to folder</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Close" className="icon-btn h-11 w-11"><FiX size="1em" /></button></div>
      <label className="block text-sm font-semibold">Folder name
        <input required maxLength={40} list={`${titleId}-folders`} value={name} disabled={busy} autoFocus
          onChange={(event) => setName(event.target.value)} placeholder="For example: Workout" className="field mt-2 w-full" />
      </label>
      <datalist id={`${titleId}-folders`}>{folders.map((folder) => <option key={folder} value={folder} />)}</datalist>
      {folders.length > 0 && <div className="mt-3 flex flex-wrap gap-2" aria-label="Your folders">
        {folders.map((folder) => <button key={folder} type="button" aria-pressed={name === folder} onClick={() => setName(folder)} className={`home-chip ${name === folder ? "is-active" : ""}`}>{folder}</button>)}
      </div>}
      {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
      <div className="mt-5 flex justify-end"><button type="submit" disabled={busy || !name.trim()} className="min-h-12 rounded-full bg-white px-8 font-bold text-black disabled:opacity-40">{busy ? "Moving…" : "Move"}</button></div>
    </form>
  </AccessibleDialog>;
}
