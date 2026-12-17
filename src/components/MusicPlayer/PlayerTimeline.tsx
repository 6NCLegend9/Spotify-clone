"use client";

import { formatDuration, formatElapsedTime } from "@/utils/trackDuration.mjs";
import { useRef, useState } from "react";
import type { CSSProperties, PointerEvent } from "react";
import styles from "./playerTimeline.module.css";

export const formatPlayerTime = formatElapsedTime;

// A pointer drag moves only the shown time and seeks once on release; keys seek at once (one seek per press).
export default function PlayerTimeline({ position, duration, disabled, onSeek }: {
  position: number; duration: number; disabled?: boolean; onSeek: (position: number) => void;
}) {
  const [dragValue, setDragValue] = useState<number | null>(null);
  const dragging = useRef(false);
  const maximum = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const playing = Number.isFinite(position) ? Math.min(maximum, Math.max(0, position)) : 0;
  const current = dragValue ?? playing;
  const progressStyle = { "--seek-progress": `${maximum > 0 ? (current / maximum) * 100 : 0}%` } as CSSProperties;
  const endDrag = (event: PointerEvent<HTMLInputElement>, commit: boolean) => {
    if (!dragging.current) return;
    dragging.current = false;
    setDragValue(null);
    if (commit) onSeek(Number(event.currentTarget.value));
  };
  return (
    <div className={styles.timeline}>
      <span className={styles.time}>{formatPlayerTime(dragValue ?? position)}</span>
      <input aria-label="Song progress" aria-valuetext={`${formatPlayerTime(current)} of ${formatDuration(maximum)}`}
        type="range" min={0} max={maximum} step={1} value={current} disabled={disabled || maximum === 0}
        onPointerDown={(event) => {
          // A right-click's menu can swallow pointerup, which would leave keys stuck in drag mode.
          if (event.button !== 0) return;
          dragging.current = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerUp={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
        onLostPointerCapture={(event) => endDrag(event, false)}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (dragging.current) setDragValue(value);
          else onSeek(value);
        }}
        className={styles.range} style={progressStyle} />
      <span className={styles.time}>{formatDuration(maximum)}</span>
    </div>
  );
}
