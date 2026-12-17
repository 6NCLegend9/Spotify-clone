"use client";

import { useEffect, useRef, useState } from "react";
import { Moon } from "lucide-react";
import ItemMenu from "@/components/ItemMenu";
import {
  SLEEP_TIMER_MINUTES, clearSleepTimer, setSleepTimerEndOfTrack, setSleepTimerMinutes,
  sleepTimerLabel, sleepTimerState, subscribeSleepTimer, takeExpiredSleepTimer,
} from "@/utils/sleepTimer.mjs";

function useSleepTimer() {
  const [timer, setTimer] = useState(sleepTimerState);
  const [, tick] = useState(0);
  useEffect(() => subscribeSleepTimer(setTimer), []);
  // Refresh the "min left" label while a countdown runs.
  useEffect(() => {
    if (!timer.endsAt) return undefined;
    const id = window.setInterval(() => tick((value) => value + 1), 30_000);
    return () => window.clearInterval(id);
  }, [timer.endsAt]);
  return timer;
}

// Mounted once with the player dock: pauses when a minutes timer runs out.
export function SleepTimerWatcher({ playing, onPause }) {
  const latest = useRef({ playing, onPause });
  latest.current = { playing, onPause };
  const { endsAt } = useSleepTimer();
  useEffect(() => {
    if (!endsAt) return undefined;
    const check = () => { if (takeExpiredSleepTimer() && latest.current.playing) latest.current.onPause(); };
    const id = window.setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", check); };
  }, [endsAt]);
  return null;
}

export default function SleepTimerButton({ className = "" }) {
  const timer = useSleepTimer();
  const active = Boolean(timer.endsAt || timer.endOfTrack);
  const label = sleepTimerLabel(timer);
  return (
    <ItemMenu label={label} className={`${active ? "text-[#3CC8D8]" : ""} ${className}`} actions={[
      ...SLEEP_TIMER_MINUTES.map((minutes) => ({ label: `${minutes} minutes`, onSelect: () => setSleepTimerMinutes(minutes) })),
      { label: "End of this song", onSelect: setSleepTimerEndOfTrack },
      active && { label: "Turn off sleep timer", onSelect: clearSleepTimer },
    ]}>
      <Moon size={18} aria-hidden="true" fill={active ? "currentColor" : "none"} />
    </ItemMenu>
  );
}
