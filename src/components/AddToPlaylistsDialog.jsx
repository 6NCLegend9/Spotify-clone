"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "react-hot-toast";
import AccessibleDialog from "@/components/AccessibleDialog";
import { addSongToPlaylist } from "@/services/playlistApi";
import { notifyPlaylistChanged } from "@/utils/playlistEvents.mjs";
import { toUserError } from "@/utils/userError";

// Adds one track to several editable playlists in one action. Playlists that
// already contain the track are skipped and reported instead of asking once
// per playlist; one-click adding keeps its "add another copy" prompt.
export default function AddToPlaylistsDialog({ open, onClose, track, playlists, scope }) {
  const titleId = useId();
  const descriptionId = useId();
  const [selected, setSelected] = useState(() => new Set());
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) setSelected(new Set());
  }, [open, track?.id]);

  const toggle = (id) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const submit = async () => {
    if (pending || !track?.id || selected.size === 0 || !scope.isCurrent()) return;
    setPending(true);
    const targets = (playlists || []).filter((playlist) => selected.has(playlist._id));
    const added = [];
    const skipped = [];
    const failed = [];
    // Sequential requests keep each playlist's revision handling simple and
    // give every add its own idempotency key.
    for (const playlist of targets) {
      let response;
      try {
        response = await addSongToPlaylist(playlist._id, track.id, track.duration, {
          requestId: crypto.randomUUID(),
        });
      } catch (error) {
        response = error;
      }
      if (!scope.isCurrent()) return;
      const name = playlist.name || "Untitled playlist";
      if (response?.success && response.duplicate === true && response.added === false) skipped.push(name);
      else if (response?.success) {
        added.push(name);
        if (response.data?.playlist) notifyPlaylistChanged({ owner: scope.owner, playlist: response.data.playlist });
      } else failed.push({ id: playlist._id, name, error: toUserError(response) });
    }
    setPending(false);

    if (added.length) toast.success(added.length === 1 ? `Added to ${added[0]}` : `Added to ${added.length} playlists`);
    if (skipped.length) toast(`Already in ${skipped.join(", ")}`);
    if (failed.length) {
      toast.error(failed.length === 1
        ? `Couldn’t add to ${failed[0].name}. ${failed[0].error.message}`
        : `Couldn’t add to ${failed.map((item) => item.name).join(", ")}. Please try again.`);
      // Keep only the failed playlists selected so Retry repeats just those.
      setSelected(new Set(failed.map((item) => item.id)));
      return;
    }
    onClose();
  };

  const count = selected.size;
  return <AccessibleDialog
    open={open}
    onClose={onClose}
    disableClose={pending}
    titleId={titleId}
    describedBy={descriptionId}
    closeLabel="Close add to playlists"
    panelClassName="w-full max-w-sm max-h-[min(90dvh,40rem)] flex flex-col rounded-xl border border-[var(--hairline)] bg-[var(--navy-raised)] p-5 text-white shadow-2xl"
  >
    <h2 id={titleId} className="text-xl font-bold">Add to playlists</h2>
    <p id={descriptionId} className="mt-2 break-words text-sm text-[var(--muted)]">
      Choose where to add {track?.title || "this song"}.
    </p>
    <fieldset className="mt-4 min-h-0 flex-1 overflow-y-auto" disabled={pending}>
      <legend className="sr-only">Playlists</legend>
      {(playlists || []).map((playlist) => (
        <label key={playlist._id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-[var(--navy-panel)]">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--accent)]"
            checked={selected.has(playlist._id)}
            onChange={() => toggle(playlist._id)}
          />
          <span className="truncate text-sm">{playlist.name || "Untitled playlist"}</span>
        </label>
      ))}
    </fieldset>
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" disabled={pending} onClick={onClose}
        className="min-h-11 rounded-full px-4 py-2 font-semibold hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50">Cancel</button>
      <button type="button" disabled={pending || count === 0} onClick={() => void submit()}
        className="min-h-11 rounded-full bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--play-ink)] hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">
        {pending ? "Adding…" : count > 1 ? `Add to ${count} playlists` : "Add"}
      </button>
    </div>
  </AccessibleDialog>;
}
