"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Download as FiDownload, Smartphone as FiSmartphone } from "lucide-react";
import { requestJson } from "@/services/http";

// Ravxnyt's native phone app (android/phone), uploaded by hand to the public "heykasa-downloads" Blob store.
const PHONE_APK_URL = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/[\w./-]+\.apk$/i.test(process.env.NEXT_PUBLIC_ANDROID_PHONE_APK_URL || "")
  ? process.env.NEXT_PUBLIC_ANDROID_PHONE_APK_URL : "";

export default function AndroidAppCard({ nativeUpdate }) {
  const [release, setRelease] = useState(null);
  const [status, setStatus] = useState("loading");
  const [retry, setRetry] = useState(0);
  const [installationHelpOpen, setInstallationHelpOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    requestJson("/api/android/manifest", { signal: controller.signal, useCache: false }).then(value => {
      if (controller.signal.aborted) return;
      setRelease(value);
      setStatus("loaded");
    }).catch(() => {
      if (!controller.signal.aborted) { setRelease(null); setStatus("error"); }
    });
    return () => controller.abort();
  }, [retry]);
  const available = status === "loaded" && release?.available === true;
  const size = Number.isFinite(release?.sizeBytes) && release.sizeBytes > 0 ? `${(release.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : "";
  const build = typeof release?.buildCommit === "string" && /^[a-f0-9]{40}$/.test(release.buildCommit) ? release.buildCommit.slice(0, 7) : "";
  const buildDate = typeof release?.buildDate === "string" && Number.isFinite(Date.parse(release.buildDate))
    ? new Date(release.buildDate).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "";
  return (
    <section aria-labelledby="android-app-heading" data-testid="android-download-card" className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
      <h2 id="android-app-heading" className="flex items-center gap-3 text-xl font-semibold"><FiSmartphone className="settings-app-icon" aria-hidden="true" />HeyKasa for Android</h2>
      <p className="mt-2 text-sm text-[#9aa8b5]">{nativeUpdate ? "Keep the native app installed to preserve your on-device library." : "Keep HeyKasa on your phone with the Android app."}</p>
      {nativeUpdate && <div className="mt-5">{nativeUpdate}</div>}
      <div className="mt-6 rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-gray-100">Android 6.0+ · Preview{available && size ? ` · ${size}` : ""}</p>
            {available && <p className="mt-1 text-xs text-[#9aa8b5]" data-testid="android-preview-build">{build ? `Build ${build}${buildDate ? ` · ${buildDate} UTC` : ""}` : "Legacy preview · Build information unavailable"}</p>}
            <p id="android-install-note" className="mt-2 text-xs leading-5 text-[#9aa8b5]">This preview APK is installed outside an app store. Samsung Auto Blocker can prevent installation with “Unknown app blocked”. You can use the web app without installing an APK. {nativeUpdate ? "This separate preview opens the web player. Use the native Android download above to update the phone app." : "If you installed an earlier HayKasa or HeyKasa APK, uninstall it first: it was signed with a different key, so Android will not install this one over it. Your library stays in your account."}</p>
            <p role="status" className="mt-2 text-xs text-[#9aa8b5]">{status === "loading" ? "Checking download…" : !available ? "The Android download is temporarily unavailable. Please try again." : ""}</p>
          </div>
          {available ? (
            <a href="/api/android/download" download="HeyKasa-Android.apk" aria-describedby="android-install-note" onClick={() => setInstallationHelpOpen(true)} className={`${nativeUpdate ? "btn-ghost" : "btn-primary"} min-h-11 shrink-0 gap-2 px-4`}><FiDownload size="1em" aria-hidden="true" />{nativeUpdate ? "Download web preview" : "Download for Android"}</a>
          ) : (
            <button type="button" disabled className="btn-primary min-h-11 shrink-0 gap-2 px-4 opacity-50"><FiDownload size="1em" aria-hidden="true" />{status === "loading" ? "Checking download…" : "Android download unavailable"}</button>
          )}
        </div>
        {!nativeUpdate && PHONE_APK_URL ? (
          <div data-testid="android-phone-download" className="mt-4 flex flex-col gap-3 border-t border-white/10 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-gray-100">HeyKasa Phone · Android 8.0+ · Preview</p>
              <p className="mt-1 text-xs leading-5 text-[#9aa8b5]">The new native phone app. It installs next to the app above, so you can keep both. The same installation steps apply.</p>
            </div>
            <a href={PHONE_APK_URL} download="HeyKasa-Phone.apk" rel="noopener" className="btn-ghost min-h-11 shrink-0 gap-2 px-4"><FiDownload size="1em" aria-hidden="true" />Download HeyKasa Phone</a>
          </div>
        ) : null}
        {status !== "loading" && !available ? <button type="button" onClick={() => setRetry(value => value + 1)} className="btn-ghost mt-3 min-h-11 px-4">Try again</button> : null}
        <Link href="/" className="btn-ghost mt-3 min-h-11 px-4">Use web app</Link>
        <details open={installationHelpOpen} onToggle={event => setInstallationHelpOpen(event.currentTarget.open)} className="mt-3 border-t border-white/10 pt-3 text-sm">
          <summary className="disclosure flex min-h-11 cursor-pointer items-center font-medium">Samsung installation help</summary>
          <div className="space-y-3 pt-2 leading-6 text-[#9aa8b5]">
            <p>“Unknown app blocked” is a Samsung phone setting, shown before HeyKasa can run. This preview is not installed through the Play Store or Galaxy Store. Signing an APK does not bypass Auto Blocker.</p>
            <p>You can keep your current phone protections and choose <strong className="text-gray-100">Use web app</strong> instead.</p>
            <p>If you choose to install this preview manually:</p>
            <ol className="list-decimal space-y-2 pl-5">
              <li>Open your phone’s <strong className="text-gray-100">Settings → Security and privacy → Auto Blocker</strong>. Samsung requires Auto Blocker to be off for APK installation outside approved stores.</li>
              <li>Under <strong className="text-gray-100">Install unknown apps</strong>, allow the browser or file manager you use to open the downloaded APK. Menu names vary by phone.</li>
              <li>Open <strong className="text-gray-100">HeyKasa-Android.apk</strong> from your downloads and follow Android’s installation prompt. No ZIP extraction or GitHub sign-in is needed.</li>
              <li>After installing, restore your previous installation permissions and Auto Blocker setting.</li>
            </ol>
            <p>HeyKasa cannot change these settings or promise installation on a device that blocks unknown apps.</p>
          </div>
        </details>
      </div>
    </section>
  );
}
