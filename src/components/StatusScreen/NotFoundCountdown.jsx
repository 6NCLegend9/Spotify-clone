"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

const SECONDS = 10;

// Shows the address that wasn't found, then goes home after a short countdown.
// Any key press or tap (or the button) stops it, so nobody is moved while reading.
export default function NotFoundCountdown({ path }) {
  const router = useRouter();
  const current = usePathname();
  // The /error/404 page passes the address that failed (or none) instead of its own.
  const pathname = path === undefined ? current : path;
  const [left, setLeft] = useState(SECONDS);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    if (stopped) return undefined;
    const stop = () => setStopped(true);
    window.addEventListener("keydown", stop, { once: true });
    window.addEventListener("pointerdown", stop, { once: true });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setLeft((value) => value - 1);
    }, 1000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", stop);
      window.removeEventListener("pointerdown", stop);
    };
  }, [stopped]);

  useEffect(() => {
    if (!stopped && left <= 0) router.replace("/");
  }, [left, stopped, router]);

  return (
    <>
      {pathname && pathname !== "/" ? (
        <p className="status-note">
          You tried to open <span className="status-path">{decodeSafely(pathname)}</span>
        </p>
      ) : null}
      <p className="status-note" role="status">
        {stopped ? "You’ll stay on this page." : (
          <>
            Going to Home in <span aria-hidden="true">{Math.max(left, 0)}</span>
            <span className="sr-only">{SECONDS}</span> seconds.
            <button type="button" onClick={() => setStopped(true)}>Stay on this page</button>
          </>
        )}
      </p>
    </>
  );
}

function decodeSafely(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}
