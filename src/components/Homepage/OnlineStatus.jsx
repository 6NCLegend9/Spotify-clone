"use client";

import { useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import useOffline from "@/hooks/useOffline";
import { OFFLINE_BANNER, OFFLINE_FILES_HINT } from "@/utils/offlineLibrary.mjs";

// The status region stays mounted, so screen readers hear the text once each time the device goes
// offline (a polite status, not an alert), and "Still offline" after a failed retry.
const OnlineStatus = () => {
  const offline = useOffline();
  const pathname = usePathname();
  const [note, setNote] = useState("");
  const checking = useRef(false);

  useEffect(() => { if (!offline) setNote(""); }, [offline]);

  const retry = async () => {
    if (checking.current) return;
    checking.current = true;
    setNote("");
    try {
      // /api/version is network-only in the service worker; /api/auth/session is cached and would answer offline.
      const response = await fetch("/api/version", { cache: "no-store" });
      if (response.ok) { window.location.reload(); return; }
    } catch { /* still offline */ }
    finally { checking.current = false; }
    setNote("Still offline.");
  };

  return (
    <div className={offline
      ? "sticky top-2 z-40 mx-3 mb-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-[14px] border border-[var(--hairline)] bg-[var(--navy-surface)] px-3 py-2 text-sm text-[var(--muted)] shadow-xl sm:mx-5"
      : "sr-only"}>
      {offline && <WifiOff size={18} aria-hidden="true" className="shrink-0" />}
      <p role="status" className="m-0">
        {offline && OFFLINE_BANNER}
        {offline && note && <span className="ml-1 font-semibold text-[var(--text)]">{note}</span>}
      </p>
      {offline && pathname?.startsWith("/library") && pathname !== "/library/files" && (
        <Link href="/library/files" className="underline underline-offset-2 hover:text-[var(--text)]">{OFFLINE_FILES_HINT}</Link>
      )}
      {offline && <button type="button" className="btn-ghost min-h-11 rounded-full px-4 text-sm" onClick={retry}>Retry</button>}
    </div>
  );
};

export default OnlineStatus;
