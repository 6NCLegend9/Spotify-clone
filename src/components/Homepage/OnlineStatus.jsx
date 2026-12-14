"use client";

import { WifiOff as RiWifiOffLine } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import useOffline from "@/hooks/useOffline";
import { OFFLINE_BANNER, OFFLINE_FILES_HINT } from "@/utils/offlineLibrary.mjs";

const OnlineStatus = () => {
  const offline = useOffline();
  const pathname = usePathname();

  if (!offline) return null;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="sticky top-2 z-40 mx-3 mb-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl border border-amber-400/30 bg-[#221a08]/95 px-3 py-2 text-sm text-white shadow-xl backdrop-blur sm:mx-5"
    >
      <RiWifiOffLine size={18} aria-hidden="true" />
      {OFFLINE_BANNER}
      {pathname?.startsWith("/library") && pathname !== "/library/files" && (
        <Link href="/library/files" className="underline underline-offset-2 hover:text-amber-200">{OFFLINE_FILES_HINT}</Link>
      )}
      <button
        type="button"
        className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold hover:bg-white/20"
        onClick={() => {
          if (navigator.onLine) window.location.reload();
        }}
      >
        Check again
      </button>
    </div>
  );
};

export default OnlineStatus;
