"use client";

import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { requestJson } from "@/services/http";
import PhoneInstallRow from "@/components/PhoneInstallRow";
import IosInstallHelp from "@/components/IosInstallHelp";
import AndroidAppCard from "@/components/AndroidAppCard";

export default function PhoneDownloads() {
  const [releases, setReleases] = useState(null);
  const [request, setRequest] = useState(0);
  const [failed, setFailed] = useState(false);
  const [iosHelpOpen, setIosHelpOpen] = useState(false);
  useEffect(() => {
    function showInvitation(event) {
      if (!/^#ios-(app-heading|invite=)/.test(window.location.hash)) return;
      document.getElementById("ios-app-heading")?.scrollIntoView({ block: "center" });
      if (event && window.location.hash.startsWith("#ios-invite=")) {
        setReleases(null);
        setRequest(value => value + 1);
      }
    }
    showInvitation();
    window.addEventListener("hashchange", showInvitation);
    return () => window.removeEventListener("hashchange", showInvitation);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    async function loadReleases() {
      const invite = /^#ios-invite=([\w-]{43})$/.exec(window.location.hash)?.[1];
      let inviteFailed = false;
      if (invite) {
        const accepted = await requestJson("/api/mobile/ios/invite", {
          method: "POST", body: { invite }, signal: controller.signal,
        }).catch(() => null);
        if (controller.signal.aborted) return;
        if (accepted) window.history.replaceState(window.history.state, "", "#ios-app-heading");
        else inviteFailed = true;
      }
      const data = await requestJson("/api/mobile/manifest", { signal: controller.signal, useCache: false });
      return inviteFailed ? { ...data, ios: null, iosUnavailable: true } : data;
    }
    loadReleases()
      .then(data => { if (!controller.signal.aborted) setReleases(data); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request]);
  useEffect(() => {
    if (!releases?.ios?.refreshAfter) return;
    // Safari can suspend timers while Settings is in the background.
    const delay = releases.ios.refreshAfter;
    const refreshAt = Date.now() + delay;
    function refresh() {
      setReleases(current => current && { ...current, ios: null, refreshingIos: true });
      setRequest(value => value + 1);
    }
    const timer = setTimeout(refresh, delay);
    function resume() {
      if (!document.hidden && Date.now() >= refreshAt) {
        clearTimeout(timer);
        refresh();
      }
    }
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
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
        {releases?.iosPublic && (
          <a className="btn-primary min-h-11" href={releases.iosPublic.href} rel="noreferrer">
            {releases.iosPublic.label}
          </a>
        )}
        {failed || releases?.iosUnavailable ? (
          <div role="status">
            <p className="text-sm">{failed ? "Couldn’t check for phone updates." : "Couldn’t check iPhone access."}</p>
            <button type="button" onClick={() => setRequest(value => value + 1)} className="btn-ghost mt-2 min-h-11 px-4">Try again</button>
          </div>
        ) : !releases || releases.refreshingIos ? <p role="status" className="text-sm">Checking downloads…</p>
          : releases.ios ? <PhoneInstallRow ios release={releases.ios} onDownload={() => setIosHelpOpen(true)} /> : releases.iosPublic ? null : (
            <div className="text-sm leading-6">
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
                <p id="ios-unavailable" className="min-w-0 flex-1 basis-52">The iPhone app is by invitation only. Open your private invitation in Safari on a registered iPhone to get it.</p>
                <button type="button" className="btn-primary min-h-11" aria-expanded={iosHelpOpen}
                  onClick={() => setIosHelpOpen(value => !value)}>
                  {iosHelpOpen ? "Hide installation help" : "How to install"}
                </button>
              </div>
            </div>
          )}
      </div>
      <IosInstallHelp open={iosHelpOpen} onOpenChange={setIosHelpOpen} />
    </section>
    <AndroidAppCard release={releases?.android} loading={!releases && !failed} onRetry={() => {
      setReleases(null);
      setRequest(value => value + 1);
    }} />
  </>;
}
