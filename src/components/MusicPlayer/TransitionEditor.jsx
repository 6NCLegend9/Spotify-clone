"use client";

import { useEffect, useId, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { toast } from "react-hot-toast";
import { Check, X } from "lucide-react";
import BottomSheet from "@/components/BottomSheet";
import { deleteTransition, saveTransition } from "@/services/transitionsApi";
import { DEFAULT_CROSSFADE_SECONDS, MAX_CROSSFADE_SECONDS, canOverlapPlayback, normalizeCrossfadeSeconds } from "@/utils/crossfade.mjs";
import { formatDuration } from "@/utils/trackDuration.mjs";
import { VIDEO_ID } from "@/utils/transitionStore.mjs";
import { BAR_CHOICES, TRANSITION_STYLES, keysCompatible, resolveTransition, tempoClose, transitionGains, transitionKey } from "@/utils/transitions.mjs";
import { toUserError } from "@/utils/userError";

const DEFAULT_TRANSITION = { style: "auto", bars: 2 };
// The outgoing song's lane sits above the incoming song's, each in its own colour.
const OUT = "#2FB9CB";
const IN = "#F2B33D";
const NAMES = { auto: "Auto", fade: "Fade", rise: "Rise", blend: "Blend" };
const ABOUT = {
  auto: "Chosen for these two songs",
  fade: "One fades out as the next fades in",
  rise: "The next song comes in early",
  blend: "Both play full, then swap",
};
const CAMELOT = /^(1[0-2]|[1-9])[AB]$/;

const barsLabel = (bars) => `${bars} ${bars === 1 ? "bar" : "bars"}`;
const secondsLabel = (seconds) => `${seconds.toFixed(1)}s`;
const tempoOf = (track) => (Number(track?.bpm) > 0 ? Math.round(Number(track.bpm)) : null);
const keyOf = (track) => {
  const key = String(track?.key || "").toUpperCase();
  return CAMELOT.test(key) ? key : null;
};

function Missing() {
  return <><span aria-hidden="true">—</span><span className="sr-only">unknown</span></>;
}

function SongRow({ track, color, label }) {
  const bpm = tempoOf(track);
  const key = keyOf(track);
  const length = formatDuration(track.duration);
  return <div className="flex min-w-0 items-center gap-3 rounded-xl bg-[var(--navy-surface)] py-2 pl-3 pr-2" style={{ boxShadow: `inset 3px 0 0 ${color}` }}>
    <img src={track.thumbnail || "/icon-192x192.png"} alt="" width={48} height={48} className="h-12 w-12 shrink-0 rounded object-cover"
      onError={(event) => { if (!event.currentTarget.src.endsWith("/icon-192x192.png")) event.currentTarget.src = "/icon-192x192.png"; }} />
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-semibold text-[var(--text)]"><span className="sr-only">{label}: </span>{track.title}</p>
      <p className="truncate text-xs text-[var(--muted)]">{track.channel || "Unknown artist"}</p>
      <dl className="mt-1 flex items-center gap-3 text-xs tabular-nums text-[var(--muted)]">
        <dt className="sr-only">Tempo</dt><dd>{bpm ? `${bpm} BPM` : <>BPM <Missing /></>}</dd>
        <dt className="sr-only">Key</dt><dd className={key ? "rounded border border-[var(--hairline)] px-1.5 leading-5 text-[var(--text)]" : ""}>{key || <>Key <Missing /></>}</dd>
        <dt className="sr-only">Length</dt><dd>{length === "—" ? <Missing /> : length}</dd>
      </dl>
    </div>
  </div>;
}

const W = 320, LANE = 50, PAD = 6, GAP = 14, X0 = 44, X1 = 276;
const H = PAD * 2 + LANE * 2 + GAP;

// Flat before and after the overlap, the style's gain curve inside it.
function lanePath(style, which, top) {
  const y = (progress) => (top + (1 - transitionGains(style, progress)[which]) * LANE).toFixed(1);
  const curve = Array.from({ length: 33 }, (_, step) => `${(X0 + (step / 32) * (X1 - X0)).toFixed(1)} ${y(step / 32)}`);
  return `M0 ${y(0)} L${curve.join(" L")} L${W} ${y(1)}`;
}

function CurvePreview({ style, seconds, from, to }) {
  const lanes = [["outgoing", PAD, OUT], ["incoming", PAD + LANE + GAP, IN]];
  return <figure className="m-0">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" className="block h-auto w-full rounded-lg bg-[var(--navy-deep)]"
      aria-label={`Volume preview: ${from.title} fades out while ${to.title} comes in, over ${seconds.toFixed(1)} seconds.`}>
      <rect x={X0} y="0" width={X1 - X0} height={H} fill="rgb(255 255 255 / 5%)" />
      {[X0, X1].map((x) => <line key={x} x1={x} x2={x} y1="0" y2={H} stroke="rgb(180 191 205 / 32%)" strokeDasharray="3 4" />)}
      {lanes.map(([which, top, color]) => {
        const d = lanePath(style, which, top);
        return <g key={which}>
          <line x1="0" x2={W} y1={top + LANE} y2={top + LANE} stroke="rgb(180 191 205 / 18%)" />
          <path d={`${d} L${W} ${top + LANE} L0 ${top + LANE} Z`} fill={color} fillOpacity="0.12" />
          <path d={d} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </g>;
      })}
    </svg>
    <figcaption className="mt-1.5 text-center text-xs tabular-nums text-[var(--muted)]">{secondsLabel(seconds)} overlap</figcaption>
  </figure>;
}

function Choice({ name, checked, onChange, children }) {
  return <label className="block cursor-pointer">
    <input type="radio" name={name} checked={checked} onChange={onChange} className="peer sr-only" />
    <span className="flex h-full min-h-11 flex-col justify-center rounded-lg border border-[var(--hairline)] px-3 py-2 text-[var(--muted)] transition-colors hover:border-white/25 peer-checked:border-[var(--teal-mid)] peer-checked:bg-white/10 peer-checked:text-[var(--text)] peer-checked:shadow-[inset_0_0_0_1px_var(--teal-mid)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--teal)]">
      {children}
    </span>
  </label>;
}

export default function TransitionEditor({ open, from, to, onClose }) {
  const titleId = useId();
  const dispatch = useDispatch();
  const saved = useSelector((state) => state.transitions.byPair[transitionKey(from.id, to.id)]);
  const crossfade = useSelector((state) => state.settings.crossfadeSeconds);
  const dataSaver = useSelector((state) => state.settings.dataSaver === true);
  // Without a save, the pair plays with the style chosen in Settings.
  const globalStyle = useSelector((state) => state.settings.transitionStyle);
  const defaults = { style: TRANSITION_STYLES.includes(globalStyle) ? globalStyle : DEFAULT_TRANSITION.style, bars: DEFAULT_TRANSITION.bars };
  const [style, setStyle] = useState(saved?.style || defaults.style);
  const [bars, setBars] = useState(saved?.bars || defaults.bars);
  // Same check as the player: phones, data saver and native playback cannot overlap two songs.
  const [pointer, setPointer] = useState({ coarsePointer: false, finePointer: true });
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    setPointer({
      coarsePointer: window.matchMedia("(pointer: coarse)").matches,
      finePointer: window.matchMedia("(any-pointer: fine)").matches,
    });
  }, []);

  const resolve = (choice) => resolveTransition({
    style, bars, ...choice,
    from: { bpm: from.bpm, key: from.key },
    to: { bpm: to.bpm, key: to.key },
    fallbackSeconds: normalizeCrossfadeSeconds(crossfade) || DEFAULT_CROSSFADE_SECONDS,
    maxSeconds: MAX_CROSSFADE_SECONDS,
  });
  const current = resolve({});
  const auto = resolve({ style: "auto" }).style;
  const tempoKnown = tempoOf(from) !== null;
  const capped = tempoKnown && BAR_CHOICES.some((choice) => resolve({ bars: choice }).seconds >= MAX_CROSSFADE_SECONDS);
  const hints = [keysCompatible(from.key, to.key) && "Keys match", tempoClose(from.bpm, to.bpm) && "Tempos match"].filter(Boolean);
  const isDefault = style === defaults.style && bars === defaults.bars;
  const unchanged = Boolean(saved) && saved.style === style && saved.bars === bars;
  const pair = { from: from.id, to: to.id };
  const notify = (error) => toast.error(toUserError(error).message);

  const save = () => {
    onClose();
    dispatch(saveTransition({ ...pair, style, bars })).catch(notify);
  };
  const reset = () => {
    if (!saved) { setStyle(defaults.style); setBars(defaults.bars); return; }
    onClose();
    dispatch(deleteTransition(pair)).catch(notify);
  };

  return <BottomSheet open={open} onClose={onClose} titleId={titleId} label="Edit transition" overlayClassName="!z-[130]" className="sm:!max-w-md">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 id={titleId} className="text-xl font-bold text-[var(--text)]">Edit transition</h2>
      <button type="button" aria-label="Close" onClick={onClose} className="icon-btn text-[var(--muted)] hover:text-white"><X size={22} aria-hidden="true" /></button>
    </div>

    <div className="space-y-3">
      <SongRow track={from} color={OUT} label="Playing first" />
      <CurvePreview style={current.style} seconds={current.seconds} from={from} to={to} />

      <fieldset>
        <legend className="mb-2 text-xs text-[var(--muted)]">Length</legend>
        <div className="grid grid-cols-3 gap-2">
          {BAR_CHOICES.map((choice) => <Choice key={choice} name={`${titleId}-bars`} checked={bars === choice} onChange={() => setBars(choice)}>
            <span className="text-center text-sm font-semibold">{barsLabel(choice)}</span>
            {tempoKnown && <span className="text-center text-xs tabular-nums text-[var(--muted)]">{secondsLabel(resolve({ bars: choice }).seconds)}</span>}
          </Choice>)}
        </div>
        <p className="mt-2 text-xs text-[var(--muted)]">
          {tempoKnown
            ? `At ${tempoOf(from)} BPM.${capped ? ` Overlaps stop at ${secondsLabel(MAX_CROSSFADE_SECONDS)}.` : ""}`
            : `Tempo unknown, so this lasts ${secondsLabel(current.seconds)}.`}
        </p>
      </fieldset>

      <SongRow track={to} color={IN} label="Playing next" />

      <fieldset>
        <legend className="mb-2 text-xs text-[var(--muted)]">Style</legend>
        <div className="grid grid-cols-2 gap-2">
          {TRANSITION_STYLES.map((choice) => <Choice key={choice} name={`${titleId}-style`} checked={style === choice} onChange={() => setStyle(choice)}>
            <span className="text-sm font-semibold">{choice === "auto" ? `Auto · ${NAMES[auto]}` : NAMES[choice]}</span>
            <span className="text-xs text-[var(--muted)]">{ABOUT[choice]}</span>
          </Choice>)}
        </div>
      </fieldset>

      {hints.length > 0 && <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-[var(--teal-mid)]">
        {hints.map((hint) => <span key={hint} className="inline-flex items-center gap-1"><Check size={14} aria-hidden="true" />{hint}</span>)}
      </p>}

      {!canOverlapPlayback({ ...pointer, dataSaver }) && <p className="rounded-lg bg-white/5 p-3 text-xs leading-relaxed text-[var(--muted)]">
        On this device songs fade one after the other, so they won&apos;t overlap. Overlaps play in desktop browsers and the Windows app.
      </p>}
    </div>

    {/* Sits over the sheet's bottom padding and stays in reach while it scrolls. */}
    <div className="sticky bottom-[calc(-1rem-env(safe-area-inset-bottom,0px))] z-10 -mx-4 -mb-[calc(1rem+env(safe-area-inset-bottom,0px))] mt-4 grid grid-cols-2 gap-2 border-t border-[var(--hairline)] bg-[var(--navy-raised)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3 sm:-bottom-4 sm:-mb-4 sm:pb-4">
      <button type="button" className="btn-ghost disabled:cursor-not-allowed disabled:opacity-40" onClick={reset} disabled={!saved && isDefault}>Reset to default</button>
      <button type="button" className="btn-primary disabled:cursor-not-allowed disabled:opacity-40" onClick={save} disabled={unchanged}>Save</button>
    </div>
  </BottomSheet>;
}

function TransitionGlyph() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" strokeWidth="1.8" strokeLinecap="round">
    <path d="M1.5 4.5C6 4.5 10 11.5 14.5 11.5" stroke={OUT} />
    <path d="M1.5 11.5C6 11.5 10 4.5 14.5 4.5" stroke={IN} />
  </svg>;
}

// The "transition" button between two songs in a queue. Hidden until a
// signed-in user's transitions have loaded, so signed-out users never see it.
export function TransitionButton({ from, to, className = "" }) {
  const loaded = useSelector((state) => state.transitions.loaded);
  const saved = useSelector((state) => (from?.id && to?.id ? state.transitions.byPair[transitionKey(from.id, to.id)] : undefined));
  const [editing, setEditing] = useState(null);
  const [open, setOpen] = useState(false);
  if (!loaded) return null;
  const valid = VIDEO_ID.test(from?.id || "") && VIDEO_ID.test(to?.id || "");
  return <>
    {valid && <div className={`flex justify-center ${className}`}>
      <button type="button"
        // Keep the pair that was clicked, even if the queue moves while editing.
        onClick={() => { setEditing((last) => ({ from, to, session: (last?.session || 0) + 1 })); setOpen(true); }}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--hairline)] px-3 text-xs font-semibold text-[var(--muted)] transition-colors hover:border-white/25 hover:text-white">
        <TransitionGlyph />
        <span>{saved ? `${NAMES[saved.style] || "Custom"}, ${barsLabel(saved.bars)}` : "Transition"}</span>
        <span className="sr-only">: edit the transition from {from.title} to {to.title}</span>
      </button>
    </div>}
    {editing && <TransitionEditor key={editing.session} open={open} from={editing.from} to={editing.to} onClose={() => setOpen(false)} />}
  </>;
}
