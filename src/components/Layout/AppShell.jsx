"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSelector } from "react-redux";
import { Toaster } from "react-hot-toast";
import Navbar from "@/components/Navbar";
import Sidebar from "@/components/Sidebar/Sidebar";
import MobileTabBar from "@/components/Layout/MobileTabBar";
import DesktopNowPlayingPanel from "@/components/Layout/DesktopNowPlayingPanel";
import EmptyPlayerDock from "@/components/Layout/EmptyPlayerDock";
import CreateHub from "@/components/Layout/CreateHub";
import Atmosphere from "@/components/Layout/Atmosphere";
import PageTransit from "@/components/Layout/PageTransit";
import ErrorBoundary from "@/components/ErrorBoundary";
import OnlineStatus from "@/components/Homepage/OnlineStatus";
import PullToRefresh from "@/components/PullToRefresh";
import { JamProvider } from "@/components/Jam/JamProvider";
import useNetworkRecovery from "@/hooks/useNetworkRecovery";
import useScrollPerformance from "@/hooks/useScrollPerformance";
import usePointerTilt from "@/hooks/usePointerTilt";
import { useIsPhoneViewport } from "@/hooks/useMediaQuery";
import PlaybackPersistence from "@/components/PlaybackPersistence";
import DiscordPresenceSync from "@/components/DiscordPresenceSync";
import AppearanceBackdrop from "@/components/AppearanceBackdrop";
import { selectAccentForeground, selectResolvedAccent } from "@/redux/features/appearanceSlice";
import { isAuthPath } from "@/utils/authPaths.mjs";
import { isEmbedPath } from "@/utils/embedPaths.mjs";
import { installAndroidNavigation } from "@/utils/androidNavigation.mjs";
import { isNativeAndroidPhone } from "@/utils/responsivePolicy.mjs";

const MusicPlayer = dynamic(
  () => import("@/components/MusicPlayer"),
  { ssr: false, loading: () => <div role="status" aria-label="Loading player" className="h-20 w-full animate-pulse bg-white/5 motion-reduce:animate-none" /> },
);

const JamController = dynamic(
  () => import("@/components/Jam/JamController"),
  { ssr: false },
);

// Remote (your other devices) runs on every page, with or without a song, so any device can take over playback.
const RemoteWatcher = dynamic(
  () => import("@/components/MusicPlayer/RemoteButton").then((module) => module.RemoteWatcher),
  { ssr: false },
);

// "Your files" playback engine runs on every page so leaving /library/files doesn't stop the music.
const LocalPlayer = dynamic(
  () => import("@/components/LocalFiles/LocalPlayer"),
  { ssr: false },
);

function AppearanceScene() {
  const resolvedAccent = useSelector(selectResolvedAccent);
  const accentForeground = useSelector(selectAccentForeground);

  useLayoutEffect(() => {
    const root = document.querySelector(".app-shell");
    if (!root) return;
    root.style.setProperty("--appearance-accent", resolvedAccent);
    root.style.setProperty("--appearance-play-ink", accentForeground);
    document.documentElement.style.setProperty("--appearance-accent", resolvedAccent);
    document.documentElement.style.setProperty("--appearance-play-ink", accentForeground);
  }, [accentForeground, resolvedAccent]);

  return null;
}

const NavContext = createContext(null);

export function useNav() {
  const context = useContext(NavContext);
  if (!context) {
    throw new Error("useNav must be used inside AppShell");
  }
  return context;
}

export default function AppShell({ children }) {
  const hasTrack = useSelector((state) => Boolean(state.player.youtubeVideo?.id));
  const fullScreen = useSelector((state) => Boolean(state.player.fullScreen));
  const pathname = usePathname();
  const router = useRouter();
  const authRoute = isAuthPath(pathname);
  const embedRoute = isEmbedPath(pathname);
  const [previewTracks, setPreviewTracks] = useState([]);
  const [showNav, setShowNav] = useState(false);
  const isPhoneViewport = useIsPhoneViewport();
  const nativePhone = isPhoneViewport && typeof window !== "undefined" && isNativeAndroidPhone({
    userAgent: window.navigator.userAgent,
    width: window.innerWidth, height: window.innerHeight,
    screenWidth: window.screen?.width, screenHeight: window.screen?.height,
  });
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("heykasa.nowPlaying.collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [rightPanelWidth, setRightPanelWidth] = useState(() => {
    if (typeof window === "undefined") return 320;
    try {
      const saved = Number(window.localStorage.getItem("heykasa.nowPlaying.width"));
      return Number.isFinite(saved) && saved >= 280 && saved <= 420 ? saved : 320;
    } catch {
      return 320;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === "undefined") return 260;
    try {
      const saved = Number(window.localStorage.getItem("heykasa.sidebar.width"));
      return Number.isFinite(saved) && saved >= 220 && saved <= 420 ? saved : 260;
    } catch {
      return 260;
    }
  });
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("heykasa.sidebar.collapsed") === "true";
    } catch {
      return false;
    }
  });
  const effectiveCollapsed = collapsed && !isPhoneViewport;

  useNetworkRecovery();
  useScrollPerformance();
  usePointerTilt();

  useEffect(() => {
    setShowNav(false);
  }, [pathname]);

  useEffect(() => installAndroidNavigation(router), [router]);

  useEffect(() => {
    router.prefetch("/login");
    router.prefetch("/signup");
  }, [router]);

  useEffect(() => {
    const focusSkipTarget = () => {
      const id = window.location.hash.replace(/^#/, "");
      if (id === "main-content" || id === "player") {
        document.getElementById(id)?.focus();
      }
    };
    focusSkipTarget();
    window.addEventListener("hashchange", focusSkipTarget);
    return () => window.removeEventListener("hashchange", focusSkipTarget);
  }, []);

  const updateSidebarWidth = (width) => {
    const next = Math.min(420, Math.max(220, Math.round(width)));
    setSidebarWidth(next);
    try {
      window.localStorage.setItem("heykasa.sidebar.width", String(next));
    } catch {
      // storage disabled or unavailable
    }
  };

  const startSidebarResize = (event) => {
    if (effectiveCollapsed || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    document.body.classList.add("is-resizing-sidebar");

    const move = (moveEvent) => {
      updateSidebarWidth(startWidth + moveEvent.clientX - startX);
    };
    const finish = () => {
      document.body.classList.remove("is-resizing-sidebar");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const resizeSidebarWithKeyboard = (event) => {
    if (effectiveCollapsed || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Home") updateSidebarWidth(220);
    else if (event.key === "End") updateSidebarWidth(420);
    else updateSidebarWidth(sidebarWidth + (event.key === "ArrowRight" ? 16 : -16));
  };

  const updateRightPanelWidth = (width) => {
    const next = Math.min(420, Math.max(280, Math.round(width)));
    setRightPanelWidth(next);
    try {
      window.localStorage.setItem("heykasa.nowPlaying.width", String(next));
    } catch {
      // storage disabled or unavailable
    }
  };

  const startRightPanelResize = (event) => {
    if (rightPanelCollapsed || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = rightPanelWidth;
    document.body.classList.add("is-resizing-panel");
    const move = (moveEvent) => updateRightPanelWidth(startWidth + startX - moveEvent.clientX);
    const finish = () => {
      document.body.classList.remove("is-resizing-panel");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const resizeRightPanelWithKeyboard = (event) => {
    if (rightPanelCollapsed || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Home") updateRightPanelWidth(280);
    else if (event.key === "End") updateRightPanelWidth(420);
    else updateRightPanelWidth(rightPanelWidth + (event.key === "ArrowLeft" ? 16 : -16));
  };

  const toggleRightPanel = () => {
    setRightPanelCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem("heykasa.nowPlaying.collapsed", String(next));
      } catch {
        // storage disabled or unavailable
      }
      return next;
    });
  };

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("heykasa.sidebar.collapsed", String(next));
      } catch {
        // storage disabled or unavailable
      }
      return next;
    });
  };

  const navModal = showNav && isPhoneViewport;

  useEffect(() => {
    if (!navModal) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") setShowNav(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navModal]);

  const value = useMemo(
    () => ({ showNav, setShowNav, setPreviewTracks, navModal, collapsed: effectiveCollapsed, toggleCollapsed, rightPanelCollapsed, toggleRightPanel }),
    [effectiveCollapsed, navModal, showNav, rightPanelCollapsed],
  );

  if (embedRoute) {
    return children;
  }

  return (
    <NavContext.Provider value={value}>
      <JamProvider>
      <PlaybackPersistence />
      <DiscordPresenceSync />
      <div
        className={`app-shell${effectiveCollapsed ? " is-sidebar-collapsed" : ""}${rightPanelCollapsed ? " is-right-panel-collapsed" : ""}`}
        style={{
          "--sidebar-live-w": `${sidebarWidth}px`,
          "--right-panel-live-w": `${rightPanelWidth}px`,
        }}
        data-route={pathname === "/" ? "home" : "app"}
        data-phone={isPhoneViewport ? "true" : "false"}
        data-native-phone={nativePhone ? "true" : "false"}
        data-has-track={hasTrack ? "true" : "false"}
        data-player={fullScreen ? "full" : "dock"}
      >
        <Navbar />
        <Sidebar />
        <div
          className="sidebar-resizer"
          role="separator"
          aria-label="Resize library sidebar"
          aria-orientation="vertical"
          aria-valuemin={220}
          aria-valuemax={420}
          aria-valuenow={sidebarWidth}
          tabIndex={effectiveCollapsed ? -1 : 0}
          title="Drag to resize; double-click to reset"
          onDoubleClick={() => updateSidebarWidth(260)}
          onPointerDown={startSidebarResize}
          onKeyDown={resizeSidebarWithKeyboard}
        />
        <button
          type="button"
          aria-label="Close navigation"
          aria-hidden={!showNav}
          tabIndex={-1}
          className={`app-overlay phone-only-block ${showNav ? "is-open" : ""}`}
          onClick={() => setShowNav(false)}
        />
        <div className="app-stage" inert={navModal}>
          <AppearanceScene />
          <AppearanceBackdrop />
          <div className="app-ghost-fibers-shade" aria-hidden="true" />
          <Atmosphere />
          <div className="app-content" id="main-content" tabIndex={-1} data-app-scroll-container>
            <PullToRefresh />
            <OnlineStatus />
            {authRoute ? children : <PageTransit pathname={pathname}>{children}</PageTransit>}
            {pathname?.startsWith("/arcade") ? null : (
              <footer className="app-footer">
                <div className="app-footer-links">
                  <Link href="/terms" className="transition hover:text-white">Terms of Service</Link>
                  <Link href="/privacy" className="transition hover:text-white">Privacy Policy</Link>
                  <Link href="/accessibility" className="transition hover:text-white">Accessibility</Link>
                  <Link href="/privacy#sources" className="transition hover:text-white">Music data sources</Link>
                </div>
                <p className="mt-4">&copy; {new Date().getFullYear()} HeyKasa Music. All rights reserved.</p>
              </footer>
            )}
          </div>
          <JamController />
        </div>
        <div
          className={`right-panel-resizer ${rightPanelCollapsed ? "is-collapsed" : ""}`}
          role="separator"
          aria-label="Resize now playing panel"
          aria-orientation="vertical"
          aria-valuemin={280}
          aria-valuemax={420}
          aria-valuenow={rightPanelWidth}
          tabIndex={rightPanelCollapsed ? -1 : 0}
          title="Drag to resize; double-click to reset"
          onDoubleClick={() => updateRightPanelWidth(320)}
          onPointerDown={startRightPanelResize}
          onKeyDown={resizeRightPanelWithKeyboard}
        />
        <DesktopNowPlayingPanel collapsed={rightPanelCollapsed} onToggle={toggleRightPanel} />
        <div className="app-player" id="player" tabIndex={-1} inert={navModal}>
          <ErrorBoundary
            name="Music player"
            title="The music player stopped"
            message="Reload the player to keep listening. Your queue and library are safe."
          >
            {hasTrack ? <MusicPlayer /> : <EmptyPlayerDock tracks={previewTracks} />}
          </ErrorBoundary>
          <RemoteWatcher />
          <LocalPlayer />
        </div>
        <MobileTabBar hidden={fullScreen} menuOpen={navModal} />
        <CreateHub />
      </div>
      </JamProvider>
      <Toaster
        // Phones show notices at the bottom, above the mini player and tab bar, as the apps do.
        position={isPhoneViewport ? "bottom-center" : "top-center"}
        containerStyle={isPhoneViewport ? {
          zIndex: 2147483647,
          bottom: "calc(var(--mobile-player-h) + var(--mobile-tabbar-h) + 12px)",
        } : {
          zIndex: 2147483647,
          top: "max(12px, env(safe-area-inset-top, 0px))",
        }}
        toastOptions={{
          duration: 4500,
          ariaProps: {
            role: "status",
            "aria-live": "polite",
          },
          // Phone notice: paper capsule, deep bold text.
          style: {
            background: "#F2EEE6",
            color: "#040A18",
            border: 0,
            borderRadius: 999,
            padding: "12px 18px",
            fontWeight: 700,
            boxShadow: "0 16px 48px rgba(4,10,24, 0.45)",
          },
        }}
      />
    </NavContext.Provider>
  );
}
