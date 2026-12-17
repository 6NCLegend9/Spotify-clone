"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CircleCheck as FiCheckCircle, Download as FiDownload, Monitor as FiMonitor, RefreshCw as FiRefreshCw } from "lucide-react";
import { requestJson } from "@/services/http";
import useInstalledApp from "@/hooks/useInstalledApp";
import {
  getHeyKasaDesktopApi,
  getHeyKasaDesktopInfo,
  hasDesktopCapability,
} from "@/utils/desktopEnvironment";

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function updateCopy(status) {
  switch (status?.state) {
    case "checking": return "Checking for updates…";
    case "available": return `Version ${status.version || ""} is available.`.trim();
    case "downloading": return `Downloading update… ${Math.round(status.progress || 0)}%`;
    case "ready": return `Version ${status.version || ""} is ready to install.`.trim();
    case "up-to-date": return "HeyKasa Desktop is up to date.";
    case "deferred": return status.detail || "A newer version is rolling out gradually. This installation will update automatically when eligible.";
    case "error": return status.detail || "The update check failed. Your current version is still safe to use.";
    case "disabled": return status.detail || "Automatic updates are not available in this build yet.";
    default: return "Updates are checked automatically in signed desktop builds.";
  }
}

function DesktopToggle({ label, description, checked, disabled, onChange }) {
  return (
    <label className="flex min-h-14 items-center justify-between gap-4 rounded-lg border border-white/10 px-4 py-3">
      <span>
        <span className="block text-sm font-medium text-gray-200">{label}</span>
        {description ? <span className="mt-1 block text-xs leading-5 text-[#9aa8b5]">{description}</span> : null}
      </span>
      <input
        type="checkbox"
        checked={checked === true}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="h-5 w-5 shrink-0 accent-[#0E7385] disabled:opacity-40"
      />
    </label>
  );
}

export default function DesktopAppCard() {
  const installedApp = useInstalledApp();
  const [manifest, setManifest] = useState(null);
  const [manifestState, setManifestState] = useState("loading");
  const [manifestRefresh, setManifestRefresh] = useState(0);
  const [desktopInfo, setDesktopInfo] = useState(null);
  const [desktopInfoState, setDesktopInfoState] = useState("loading");
  const [updateStatus, setUpdateStatus] = useState(null);
  const updateRevision = useRef(0);
  const [startupEnabled, setStartupEnabled] = useState(null);
  const [preferences, setPreferences] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const isDesktop = installedApp === "desktop" || Boolean(desktopInfo);
  const desktopApi = typeof window !== "undefined" ? getHeyKasaDesktopApi() : null;
  const supportsUpdater = hasDesktopCapability(desktopInfo, "updaterV1");
  const supportsStartup = hasDesktopCapability(desktopInfo, "autoLaunchV1");
  const supportsPreferences = hasDesktopCapability(desktopInfo, "desktopPreferencesV1");
  const supportsTray = hasDesktopCapability(desktopInfo, "trayV1");
  const updateChannel = preferences?.updateChannel || desktopInfo?.buildChannel || "stable";
  const allowsInternal = desktopInfo?.buildChannel === "internal" || desktopInfo?.packaged === false;

  useEffect(() => {
    const controller = new AbortController();
    setManifest(null);
    setManifestState("loading");
    requestJson(`/api/desktop/manifest?channel=${encodeURIComponent(updateChannel)}`, {
      signal: controller.signal,
      useCache: false,
      fallbackTitle: "Desktop release information unavailable",
      fallbackMessage: "Could not load the current HeyKasa Desktop release.",
    }).then((value) => {
      if (controller.signal.aborted) return;
      setManifest(value);
      setManifestState("loaded");
    }).catch(() => {
      if (!controller.signal.aborted) setManifestState("error");
    });
    return () => controller.abort();
  }, [updateChannel, manifestRefresh]);

  useEffect(() => {
    let active = true;
    const api = getHeyKasaDesktopApi();
    // Subscribe before any IPC read: startup/preferences may be slow or fail,
    // and an initial snapshot must never replace a newer native status event.
    const unsubscribe = typeof api?.updates?.onStatus === "function"
      ? api.updates.onStatus((value) => {
        if (!active) return;
        updateRevision.current += 1;
        setUpdateStatus(value || null);
      })
      : null;
    const reportError = (loadError) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Desktop status could not be read.");
    };

    const load = async () => {
      const nextInfo = await getHeyKasaDesktopInfo();
      if (!active) return;
      setDesktopInfo(nextInfo);
      setDesktopInfoState(nextInfo ? "loaded" : "error");

      if (!api || !nextInfo) return;
      const revision = updateRevision.current;
      void Promise.resolve().then(() => api.updates?.getStatus?.()).then((next) => {
        if (active && revision === updateRevision.current) setUpdateStatus(next || null);
      }).catch((loadError) => {
        if (revision === updateRevision.current) reportError(loadError);
      });
      void Promise.resolve().then(() => api.startup?.get?.()).then((next) => {
        if (active) setStartupEnabled(next?.enabled === true);
      }).catch(reportError);
      void Promise.resolve().then(() => api.preferences?.get?.()).then((next) => {
        if (active) setPreferences(next || null);
      }).catch(reportError);
    };

    void load();
    return () => {
      active = false;
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);

  const manualDownload = manifest?.manualDownload;
  const availableDownload = manifest?.published ? manifest : manualDownload;
  const publishedReleaseVersion = manifest?.published && manifest?.latest ? `v${manifest.latest}` : "";
  const releaseLabel = useMemo(() => {
    if (!manifest) return manifestState === "error" ? "Release information unavailable" : "Checking release…";
    if (!manifest.published) return manualDownload
      ? [`Unsigned preview v${manualDownload.version}`, formatBytes(manualDownload.sizeBytes)].filter(Boolean).join(" · ")
      : "No installer available";
    const details = [publishedReleaseVersion, formatBytes(manifest.sizeBytes)].filter(Boolean);
    return details.join(" · ") || "Windows x64";
  }, [manifest, manifestState, manualDownload, publishedReleaseVersion]);

  const checkUpdates = async () => {
    if (!desktopApi?.updates?.check || busy) return;
    const revision = ++updateRevision.current;
    setBusy("check");
    setError("");
    try {
      const next = await desktopApi.updates.check();
      if (revision === updateRevision.current) setUpdateStatus(next || null);
    } catch (actionError) {
      if (revision === updateRevision.current) setError(actionError instanceof Error ? actionError.message : "Could not check for updates.");
    } finally {
      setManifestRefresh((value) => value + 1);
      setBusy("");
    }
  };

  const installUpdate = async () => {
    if (!desktopApi?.updates?.install || busy) return;
    setBusy("install");
    setError("");
    try {
      await desktopApi.updates.install();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not restart into the update.");
      setBusy("");
    }
  };

  const setStartup = async (enabled) => {
    if (!desktopApi?.startup?.set || busy) return;
    setBusy("startup");
    setError("");
    try {
      const next = await desktopApi.startup.set(enabled);
      setStartupEnabled(next?.enabled === true);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not change Windows startup behavior.");
    } finally {
      setBusy("");
    }
  };

  const setPreference = async (key, value) => {
    if (!desktopApi?.preferences?.set || busy) return;
    setBusy(key);
    setError("");
    try {
      const next = await desktopApi.preferences.set(key, value);
      setPreferences(next || null);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not save the desktop preference.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="eyebrow mb-2 flex items-center gap-2"><FiMonitor className="settings-app-icon" aria-hidden="true" /> HeyKasa Desktop</p>
          <h2 className="text-xl font-semibold">{isDesktop ? "Desktop app controls" : installedApp === null ? "HeyKasa Desktop" : "Get HeyKasa for Windows"}</h2>
          <p className="mt-2 max-w-2xl text-xs leading-5 text-[#9aa8b5]">
            {isDesktop
              ? "This window is running inside the secure HeyKasa desktop shell. Native Discord, Windows startup, tray behavior, and application updates are handled outside the browser sandbox."
              : installedApp === null ? "Checking desktop app availability…"
                : "Install the Windows app for native Discord Rich Presence and automatic desktop updates. The music experience still comes from the same HeyKasa account and Vercel web app."}
          </p>
        </div>
        {isDesktop ? (
          <div className="rounded-full border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-semibold text-blue-300">
            <FiCheckCircle size="1em" className="mr-1.5 inline" aria-hidden="true" /> Desktop detected
          </div>
        ) : null}
      </div>

      {desktopInfo?.safeMode ? (
        <div className="mt-5 rounded-lg border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-xs leading-5 text-amber-100">
          HeyKasa Desktop started in safe mode after repeated crashes. Discord and automatic desktop updates are temporarily disabled for this run; the web music experience remains available.
        </div>
      ) : null}
      {desktopInfo?.policy?.maintenance ? (
        <div className="mt-5 rounded-lg border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-xs leading-5 text-amber-100">
          {desktopInfo.policy.maintenanceMessage || "Some HeyKasa Desktop native features are temporarily unavailable for maintenance."}
        </div>
      ) : null}

      {installedApp === null || (isDesktop && !desktopInfo) ? (
        <p className="mt-6 text-sm text-[#9aa8b5]" role="status">
          {isDesktop && desktopInfoState === "error"
            ? "Desktop status is unavailable. Close and reopen HeyKasa to retry."
            : "Reading desktop app status…"}
        </p>
      ) : isDesktop ? (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-white/10 bg-black/10 p-4">
            <p className="text-xs uppercase tracking-[0.14em] text-[#778899]">Installed</p>
            <p className="mt-1 text-lg font-semibold">HeyKasa {desktopInfo.desktopVersion || "Desktop"}</p>
            <p className="mt-1 text-xs text-[#9aa8b5]">
              {desktopInfo.platform || "Windows"} {desktopInfo.arch || ""} · Desktop API {desktopInfo.apiVersion || "—"}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/10 p-4">
            <p className="text-xs uppercase tracking-[0.14em] text-[#778899]">Latest {updateChannel} release</p>
            <p className="mt-1 text-lg font-semibold">
              {!manifest
                ? manifestState === "error" ? "Release information unavailable" : "Checking…"
                : publishedReleaseVersion || `No ${updateChannel} release published`}
            </p>
            <p className="mt-1 text-xs text-[#9aa8b5]">{updateCopy(updateStatus)}</p>
          </div>

          {supportsStartup ? (
            <DesktopToggle
              label="Start HeyKasa with Windows"
              description="Launch the desktop app automatically after you sign in to Windows."
              checked={startupEnabled === true}
              disabled={startupEnabled === null || busy === "startup"}
              onChange={(value) => void setStartup(value)}
            />
          ) : null}

          {supportsPreferences && supportsUpdater ? (
            <DesktopToggle
              label="Automatic desktop updates"
              description="Check in the background and download eligible HeyKasa Desktop updates automatically. Stable and beta releases must be code-signed before HeyKasa will install them."
              checked={preferences?.autoUpdate !== false}
              disabled={!preferences || busy === "autoUpdate"}
              onChange={(value) => void setPreference("autoUpdate", value)}
            />
          ) : null}

          {supportsPreferences && supportsTray ? (
            <DesktopToggle
              label="Keep HeyKasa running in the system tray"
              description="Closing the window hides HeyKasa instead of stopping playback and Discord presence. Use Quit HeyKasa from the tray to fully exit."
              checked={preferences?.closeToTray !== false}
              disabled={!preferences || busy === "closeToTray"}
              onChange={(value) => void setPreference("closeToTray", value)}
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 px-4 py-3">
            <label htmlFor="desktop-update-channel" className="text-xs text-[#9aa8b5]">Update channel</label>
            {supportsPreferences && supportsUpdater ? (
              <select
                id="desktop-update-channel"
                value={updateChannel}
                disabled={!preferences || Boolean(busy)}
                onChange={(event) => void setPreference("updateChannel", event.target.value)}
                className="min-h-11 rounded-lg border border-white/10 bg-[#181818] px-3 text-sm text-gray-200 disabled:opacity-50"
              >
                <option value="stable">Stable</option>
                {/* Beta means internal test builds on an unsigned build (desktop updateChannel.mjs), so it is hidden there. */}
                {desktopInfo?.buildChannel !== "internal" ? <option value="beta">Beta</option> : null}
                {allowsInternal ? <option value="internal">Internal test builds</option> : null}
              </select>
            ) : <span className="text-xs font-semibold text-gray-200">{updateChannel}</span>}
            {desktopInfo?.buildChannel === "internal" && updateChannel === "stable" ? (
              <p className="w-full text-xs text-[#9aa8b5]">
                This test build gets internal test builds until a signed Stable release is out, then moves to Stable.
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-3 lg:col-span-2">
            {supportsUpdater ? (
              <button
                type="button"
                onClick={checkUpdates}
                disabled={Boolean(busy)}
                className="btn-ghost min-h-11 gap-2 px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FiRefreshCw size="1em" aria-hidden="true" className={busy === "check" ? "animate-spin" : ""} />
                {busy === "check" ? "Checking…" : "Check for updates"}
              </button>
            ) : null}
            {updateStatus?.state === "ready" ? (
              <button
                type="button"
                onClick={installUpdate}
                disabled={Boolean(busy)}
                className="btn-primary min-h-11 px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Restart and update
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-6 rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-gray-100">
                {manifest?.portable ? "Windows x64 portable build" : "Windows x64 installer"}
              </p>
              <p className="mt-1 text-xs text-[#9aa8b5]">{releaseLabel}</p>
              <p className="mt-2 text-xs leading-5 text-[#9aa8b5]">
                {manifest?.published
                  ? manifest.portable
                    ? "Portable fallback from the last successful Windows build. Download the ZIP, extract it, then run the app executable. GitHub may ask the repository owner to sign in before downloading."
                    : manifest.source === "github-fallback"
                      ? "Windows installer from the latest GitHub release. Open the downloaded file to install HeyKasa. GitHub may ask you to sign in before downloading."
                    : manifest.signed === false
                      ? "Windows installer. Open the downloaded file to install HeyKasa, add Start Menu and desktop shortcuts, and launch it like a normal app. Windows may show a publisher warning until the production signing certificate is configured."
                      : "Signed desktop installer. Open the downloaded file to install HeyKasa. Updates are handled by the app after setup."
                  : manualDownload?.preview
                    ? "Latest Windows build. It isn't code-signed yet, so Windows SmartScreen may say \"Windows protected your PC\" — choose More info, then Run anyway. After setup, HeyKasa updates itself to newer builds automatically."
                  : manualDownload
                    ? "Previously published Windows installer. Automatic updates are not available for this download. Windows may show a publisher warning."
                    : "A Windows installer is not available right now. Already-installed desktop apps can still use HeyKasa."}
              </p>
            </div>
            {availableDownload?.downloadUrl ? (
              <a
                href={availableDownload.downloadUrl}
                className="btn-primary min-h-11 shrink-0 gap-2 px-4"
                rel="noopener noreferrer"
                {...(manifest.portable ? {} : { download: "HeyKasa-Setup-x64.exe" })}
              >
                <FiDownload size="1em" aria-hidden="true" /> {manifest.portable ? "Download portable build" : "Download for Windows"}
              </a>
            ) : (
              <button type="button" disabled className="btn-primary min-h-11 shrink-0 gap-2 px-4 opacity-50">
                <FiDownload size="1em" aria-hidden="true" /> Installer unavailable
              </button>
            )}
          </div>
          {availableDownload?.releaseNotesUrl ? (
            <a href={availableDownload.releaseNotesUrl} className="mt-4 inline-block text-xs font-semibold text-[#3CC8D8] hover:underline" rel="noopener noreferrer">
              View release notes
            </a>
          ) : null}
        </div>
      )}

      {error ? <p className="mt-4 text-xs leading-5 text-red-300">{error}</p> : null}
    </section>
  );
}
