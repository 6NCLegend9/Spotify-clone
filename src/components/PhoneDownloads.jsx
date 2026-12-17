"use client";

import { useEffect, useState } from "react";
import { Download, QrCode, Smartphone } from "lucide-react";
import { requestJson } from "@/services/http";
import AndroidAppCard from "@/components/AndroidAppCard";

function InstallCode({ url, platform }) {
  const [image, setImage] = useState("");
  useEffect(() => {
    let active = true;
    import("qrcode").then(({ toDataURL }) => toDataURL(url, {
      width: 352, margin: 4, errorCorrectionLevel: "M",
      color: { dark: "#071328", light: "#ffffff" },
    })).then(value => {
      if (active) setImage(value);
    }).catch(() => { if (active) setImage("failed"); });
    return () => { active = false; };
  }, [url]);
  if (!image || image === "failed") {
    return <p role="status" className="mt-3 text-sm">{image ? "QR code unavailable. Open the download link on your phone." : "Preparing code…"}</p>;
  }
  return <img width={176} height={176} className="mx-auto mt-4 rounded-xl" src={image} alt={`Scan to install HeyKasa for ${platform}`} />;
}

function InstallRow({ release, ios = false }) {
  const [showCode, setShowCode] = useState(false);
  const platform = ios ? "iOS" : "Android";
  const note = ios ? "ios-install-note" : "android-phone-install-note";
  const type = ios ? "IPA" : "APK";
  return (
    <div className="rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-52">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
            <span>{ios ? "iPhone · iOS 17+" : "Native app · Android 8+"}</span>
            {release.build && <span className="whitespace-nowrap text-[var(--accent)]">Build {release.build}</span>}
            {release.sizeBytes && <span className="whitespace-nowrap font-normal text-[var(--muted)]">{(release.sizeBytes / 1e6).toFixed(1)} MB</span>}
          </p>
          <p id={note} className="mt-1 text-xs leading-5 text-[var(--muted)]">
            {ios && release.download && "Download the signed IPA to save a copy. "}
            {ios && release.install && "To install on a registered iPhone, use Safari."}
            {ios && !release.install && "Installation requires a registered iPhone."}
            {!ios && "Open the APK on your phone to update the native app."}
            {release.privateNetwork && " Keep Tailscale connected for wireless installation."}
          </p>
        </div>
        <div className="flex w-full max-w-full flex-wrap items-center gap-2 sm:w-auto">
          {release.download && <a href={release.download} download={release.filename} aria-describedby={note}
            className="btn-primary min-h-11 min-w-0 grow !px-3 text-center text-sm sm:!px-5">
            <Download aria-hidden="true" />Download {type}
          </a>}
          {release.install && <a href={release.install} rel="noreferrer" aria-describedby={note}
            className={`${release.download ? "btn-ghost order-last basis-full sm:order-none sm:basis-auto" : "btn-primary"} min-h-11 grow !px-3 text-center text-sm`}>
            {ios ? "Install on iPhone" : "Install on Android"}
          </a>}
          {release.qr && <button type="button" className="btn-ghost h-11 w-11 shrink-0 !p-0"
            aria-label={`${showCode ? "Hide" : "Show"} ${platform} QR code`} aria-expanded={showCode}
            onClick={() => setShowCode(value => !value)}>
            <QrCode aria-hidden="true" />
          </button>}
        </div>
      </div>
      {showCode && release.qr && <InstallCode key={release.qr} url={release.qr} platform={platform} />}
    </div>
  );
}

export default function PhoneDownloads() {
  const [releases, setReleases] = useState(null);
  const [request, setRequest] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (/^#ios-(app-heading|invite=)/.test(window.location.hash)) {
      document.getElementById("ios-app-heading")?.scrollIntoView({ block: "center" });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    async function loadReleases() {
      const invite = /^#ios-invite=([\w-]{43})$/.exec(window.location.hash)?.[1];
      if (invite) {
        await requestJson("/api/mobile/ios/invite", {
          method: "POST", body: { invite }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        window.history.replaceState(window.history.state, "", "#ios-app-heading");
      }
      return requestJson("/api/mobile/manifest", { signal: controller.signal, useCache: false });
    }
    loadReleases()
      .then(data => { if (!controller.signal.aborted) setReleases(data); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request]);
  useEffect(() => {
    if (!releases?.ios?.refreshAfter) return;
    const timer = setTimeout(() => setRequest(value => value + 1), releases.ios.refreshAfter);
    return () => clearTimeout(timer);
  }, [releases]);
  useEffect(() => {
    const expiries = Object.values(releases || {}).map(item => item?.expiresAt).filter(Number.isFinite);
    if (!expiries.length) return;
    const delay = Math.min(2147483647, Math.max(0, Math.min(...expiries) - Date.now()));
    const timer = setTimeout(() => {
      setReleases(current => Object.fromEntries(Object.entries(current).map(([key, item]) => {
        if (!item?.expiresAt || item.expiresAt > Date.now()) return [key, item];
        // Saved local packages remain available after a wireless link expires.
        return [key, item.sizeBytes ? { ...item, expiresAt: null, privateNetwork: false, qr: null, install: null } : null];
      })));
    }, delay);
    return () => clearTimeout(timer);
  }, [releases]);
  return <>
    <section aria-labelledby="ios-app-heading" data-testid="ios-download-card" className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
      <h2 id="ios-app-heading" className="flex scroll-mt-28 items-center gap-3 text-xl font-semibold">
        <Smartphone className="settings-app-icon" aria-hidden="true" />HeyKasa for iOS
      </h2>
      <p className="mt-2 text-sm text-[var(--muted)]">Take your library with you on iPhone.</p>
      <div className="mt-5 space-y-3">
        {failed || releases?.iosUnavailable ? (
          <div role="status">
            <p className="text-sm">{failed ? "Couldn’t check for phone updates." : "Couldn’t check iPhone access."}</p>
            <button type="button" onClick={() => setRequest(value => value + 1)} className="btn-ghost mt-2 min-h-11 px-4">Try again</button>
          </div>
        ) : !releases ? <p role="status" className="text-sm">Checking downloads…</p>
          : releases.ios ? <InstallRow ios release={releases.ios} /> : (
            <div className="text-sm leading-6">
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
                <p id="ios-unavailable" className="min-w-0 flex-1 basis-52">Open your private invitation in Safari on a registered iPhone to get the app.</p>
                <button type="button" className="btn-primary min-h-11 opacity-50" disabled aria-describedby="ios-unavailable">
                  <Download aria-hidden="true" />Download for iOS
                </button>
              </div>
              <details className="mt-2">
                <summary className="disclosure min-h-11 cursor-pointer py-3 font-semibold">Add the web app to your iPhone</summary>
                <p className="text-[var(--muted)]">Open HeyKasa in Safari, tap Share, choose Add to Home Screen and tap Add.</p>
              </details>
            </div>
          )}
      </div>
    </section>
    <AndroidAppCard nativeUpdate={releases?.android && <InstallRow release={releases.android} />} />
  </>;
}
