"use client";

import { useEffect, useState } from "react";
import { Download, QrCode } from "lucide-react";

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

export default function PhoneInstallRow({ release, ios = false, onDownload }) {
  const [showCode, setShowCode] = useState(false);
  const platform = ios ? "iOS" : "Android";
  const note = ios ? "ios-install-note" : "android-install-note";
  return (
    <div className="rounded-lg border border-white/10 bg-black/10 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-52">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
            <span>{ios ? "iPhone · iOS 17+" : "Native app · Android 8.0+"}</span>
            {release.version && <span className="whitespace-nowrap">v{release.version}</span>}
            {release.build && <span className="whitespace-nowrap text-[var(--accent)]">Build {release.build}</span>}
            {release.sizeBytes && <span className="whitespace-nowrap font-normal text-[var(--muted)]">{(release.sizeBytes / 1e6).toFixed(1)} MB</span>}
          </p>
          <p id={note} className="mt-1 text-xs leading-5 text-[var(--muted)]">
            {ios && release.download && "Download the signed IPA to save a copy. "}
            {ios && release.install && "To install on a registered iPhone, use Safari."}
            {ios && !release.install && "Installation requires a registered iPhone."}
            {!ios && "Open the APK to install HeyKasa or update the native app. The older web preview can stay installed."}
            {release.privateNetwork && " Keep Tailscale connected for wireless installation."}
          </p>
        </div>
        <div className="flex w-full max-w-full flex-wrap items-center gap-2 sm:w-auto">
          {release.download && <a href={release.download} download={release.filename} onClick={onDownload}
            aria-describedby={ios ? note : note + " android-samsung-note"}
            className="btn-primary min-h-11 min-w-0 grow !px-3 text-center text-sm sm:!px-5">
            <Download aria-hidden="true" />{ios ? "Download IPA" : "Download for Android"}
          </a>}
          {release.install && <a href={release.install} onClick={onDownload} rel="noreferrer" aria-describedby={note}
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
