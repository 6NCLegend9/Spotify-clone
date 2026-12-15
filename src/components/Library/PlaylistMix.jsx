"use client";

import { useId, useState } from "react";
import { useDispatch } from "react-redux";
import { toast } from "react-hot-toast";
import { Waves, X } from "lucide-react";
import BottomSheet from "@/components/BottomSheet";
import { setPlaybackContextMix } from "@/redux/features/playerSlice";
import { updatePlaylist } from "@/services/playlistApi";
import { BAR_CHOICES, DEFAULT_MIX, MIX_STYLES, parsePlaylistMix } from "@/utils/transitions.mjs";
import { toUserError } from "@/utils/userError";

const NAMES = { off: "Default", auto: "Auto", fade: "Fade", rise: "Rise", blend: "Blend" };
const ABOUT = {
  off: "Uses your Settings transition",
  auto: "Chosen for each pair of songs",
  fade: "One fades out as the next fades in",
  rise: "The next song comes in early",
  blend: "Both play full, then swap",
};

export const mixLabel = (mix) => (mix.style === "off" ? "Mix: Default" : `Mix: ${NAMES[mix.style]} · ${mix.bars} ${mix.bars === 1 ? "bar" : "bars"}`);

// Radios stay enabled while a save runs (disabling the focused one drops keyboard focus); changes are ignored instead.
function Choice({ name, checked, onChange, children }) {
  return <label className="block cursor-pointer">
    <input type="radio" name={name} checked={checked} onChange={onChange} className="peer sr-only" />
    <span className="flex h-full min-h-11 flex-col justify-center rounded-lg border border-[var(--hairline)] px-3 py-2 text-[var(--muted)] transition-colors hover:border-white/25 peer-checked:border-[var(--accent)] peer-checked:bg-[var(--accent)] peer-checked:text-[var(--navy-deep)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent)]">
      {children}
    </span>
  </label>;
}

// The owner's Mix for one playlist: a chip in the playlist header that opens a sheet of styles and bar
// lengths. Saves at once and puts the old value back with a toast if the server refuses.
export default function PlaylistMix({ playlistId, mix: saved, onSaved }) {
  const dispatch = useDispatch();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const mix = pending || parsePlaylistMix(saved) || DEFAULT_MIX;

  const save = async (next) => {
    if (busy) return;
    const previous = mix;
    setPending(next);
    setBusy(true);
    dispatch(setPlaybackContextMix({ id: String(playlistId), mix: next }));
    try {
      const response = await updatePlaylist(playlistId, "mix", next);
      if (!response?.success) throw response;
      onSaved?.(response.data?.playlist);
      setPending(null);
    } catch (failure) {
      setPending(null);
      dispatch(setPlaybackContextMix({ id: String(playlistId), mix: previous }));
      toast.error(toUserError(failure, { title: "Mix not saved", message: "We couldn’t save this mix. Please try again." }).message);
    } finally {
      setBusy(false);
    }
  };

  return <>
    {/* The home-chip capsule (36px) inside a 44px tap area. */}
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} title="How this playlist's songs change over"
      className="group inline-flex min-h-11 items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
      <span className={`inline-flex min-h-9 items-center gap-2 whitespace-nowrap rounded-full px-[15px] text-sm font-bold ${mix.style !== "off" ? "bg-[var(--accent)] text-[var(--navy-deep)]" : "bg-[rgb(255_255_255_/_9%)] text-[var(--text)] group-hover:bg-[rgb(255_255_255_/_14%)]"}`}>
        <Waves size="1em" aria-hidden="true" />{mixLabel(mix)}
      </span>
    </button>
    <BottomSheet open={open} onClose={() => setOpen(false)} titleId={titleId} label="Playlist mix" overlayClassName="!z-[130]" className="sm:!max-w-md">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-xl font-bold text-[var(--text)]">Mix</h2>
        <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="icon-btn text-[var(--muted)] hover:text-white"><X size={22} aria-hidden="true" /></button>
      </div>
      <div className="space-y-3">
        <fieldset aria-busy={busy}>
          <legend className="mb-2 text-xs text-[var(--muted)]">How songs in this playlist change over</legend>
          <div className="grid grid-cols-2 gap-2">
            {MIX_STYLES.map((choice) => <Choice key={choice} name={`${titleId}-style`} checked={mix.style === choice} onChange={() => save({ ...mix, style: choice })}>
              <span className="text-sm font-semibold">{NAMES[choice]}</span>
              <span className="text-xs">{ABOUT[choice]}</span>
            </Choice>)}
          </div>
        </fieldset>
        {mix.style !== "off" && <fieldset aria-busy={busy}>
          <legend className="mb-2 text-xs text-[var(--muted)]">Length</legend>
          <div className="grid grid-cols-3 gap-2">
            {BAR_CHOICES.map((choice) => <Choice key={choice} name={`${titleId}-bars`} checked={mix.bars === choice} onChange={() => save({ ...mix, bars: choice })}>
              <span className="text-center text-sm font-semibold">{choice} {choice === 1 ? "bar" : "bars"}</span>
            </Choice>)}
          </div>
        </fieldset>}
        <p className="text-xs leading-relaxed text-[var(--muted)]">A saved transition between two songs still wins. On phones, songs fade instead of overlapping.</p>
      </div>
    </BottomSheet>
  </>;
}
