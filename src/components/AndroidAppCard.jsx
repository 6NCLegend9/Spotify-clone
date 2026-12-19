"use client";

import { useState } from "react";
import Link from "next/link";
import { Download, Smartphone } from "lucide-react";
import PhoneInstallRow from "@/components/PhoneInstallRow";

export default function AndroidAppCard({ release, loading, onRetry }) {
  const [installationHelpOpen, setInstallationHelpOpen] = useState(false);
  return (
    <section aria-labelledby="android-app-heading" data-testid="android-download-card" className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
      <h2 id="android-app-heading" className="flex items-center gap-3 text-xl font-semibold">
        <Smartphone className="settings-app-icon" aria-hidden="true" />HeyKasa for Android
      </h2>
      <p id="android-samsung-note" className="mt-2 mb-5 text-sm text-[var(--muted)]">Samsung Auto Blocker can prevent installation. You can also use HeyKasa in your browser.</p>
      {release?.download === "/api/mobile/android/download" ? (
        <PhoneInstallRow release={release} onDownload={() => setInstallationHelpOpen(true)} />
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
          <p role="status" className="flex-1 basis-52 text-sm text-[var(--muted)]">
            {loading ? "Checking download…" : "The Android download is temporarily unavailable. Please try again."}
          </p>
          <button type="button" disabled className="btn-primary min-h-11 gap-2 px-4 opacity-50">
            <Download aria-hidden="true" />{loading ? "Checking download…" : "Android download unavailable"}
          </button>
          {!loading && <button type="button" onClick={onRetry} className="btn-ghost min-h-11 px-4">Try again</button>}
        </div>
      )}
      <Link href="/" className="btn-ghost mt-3 min-h-11 px-4">Use web app</Link>
      <details open={installationHelpOpen} onToggle={event => setInstallationHelpOpen(event.currentTarget.open)} className="mt-3 border-t border-white/10 pt-3 text-sm">
        <summary className="disclosure flex min-h-11 cursor-pointer items-center font-medium">Samsung installation help</summary>
        <div className="space-y-3 pt-2 leading-6 text-[#9aa8b5]">
          <p>“Unknown app blocked” is a Samsung phone setting, shown before HeyKasa can run. This APK is distributed directly by HeyKasa. Signing an APK does not bypass Auto Blocker.</p>
          <p>You can keep your current phone protections and choose <strong className="text-gray-100">Use web app</strong> instead.</p>
          <p>If you choose to install this APK manually, follow these steps.</p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>Open your phone’s <strong className="text-gray-100">Settings → Security and privacy → Auto Blocker</strong>. Samsung requires Auto Blocker to be off for APK installation outside approved stores.</li>
            <li>Under <strong className="text-gray-100">Install unknown apps</strong>, allow the browser or file manager you use to open the downloaded APK. Menu names vary by phone.</li>
            <li>Open <strong className="text-gray-100">{release?.filename || "the HeyKasa APK"}</strong> from your downloads and follow Android’s installation prompt. No ZIP extraction or GitHub sign-in is needed.</li>
            <li>After installing, restore your previous installation permissions and Auto Blocker setting.</li>
          </ol>
          <p>HeyKasa cannot change these settings or promise installation on a device that blocks unknown apps.</p>
        </div>
      </details>
    </section>
  );
}
