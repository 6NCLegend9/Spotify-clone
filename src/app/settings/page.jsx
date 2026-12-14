"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import { EQ_PRESETS, updateEqBands, updateSetting } from "@/redux/features/settingsSlice";
import { EQ_BAND_FREQS, bandsForPreset } from "@/utils/eqPresets";
import { signOutWithPrivacy as signOut } from "@/utils/signOut";
import Link from "next/link";
import { FaDiscord } from "react-icons/fa";
import { Check as FiCheck, LogOut as FiLogOut, Save as FiSave, Settings as FiSettings } from "lucide-react";
import { getDiscordPresenceStatus, subscribeDiscordPresenceStatus } from "@/utils/discordPresenceStatus";
import { discordPresenceTransport } from "@/lib/discordPresenceClient";
import DeleteAccountForm from "@/components/DeleteAccountForm";
import ExportDataButton from "@/components/ExportDataButton";
import RestoreDataButton from "@/components/RestoreDataButton";
import UserMessage from "@/components/UserMessage";
import { requestJson } from "@/services/http";
import { userErrorDetails } from "@/utils/userError";
import AccessibleDialog from "@/components/AccessibleDialog";
import { hasAndroidAudioBridge, getAndroidAudioProcessingSupport, getAndroidMeasuredLoudnessSupport, subscribeAndroidAudioProcessingSupport } from "@/components/MusicPlayer/media/androidAudioElement.mjs";
import useAccountScope from "@/hooks/useAccountScope";
import { browserNotificationPermission, browserNotificationsEnabled, requestBrowserNotificationPermission } from "@/utils/browserNotifications.mjs";
import { DEFAULT_CROSSFADE_SECONDS, MAX_CROSSFADE_SECONDS } from "@/utils/crossfade.mjs";

const normalizationOptions = [["quiet", "Quiet"], ["normal", "Original"], ["loud", "Loud"]];
const transitionStyleOptions = [["auto", "Auto"], ["fade", "Fade"], ["rise", "Rise"], ["blend", "Blend"]];
const eqPresetOptions = EQ_PRESETS.map((preset) => [preset, preset]);
const EQ_GAIN_LIMIT = 12;

const GenrePreferences = dynamic(() => import("@/components/GenrePreferences"), {
  loading: () => <div className="mb-8 h-72 animate-shimmer rounded-xl bg-white/[0.04]" />,
});
const FeedbackPreferences = dynamic(() => import("@/components/FeedbackPreferences"));
const SupportDiagnostics = dynamic(() => import("@/components/SupportDiagnostics"));
const EqualizerPanel = dynamic(() => import("@/components/Equalizer/EqualizerPanel"), { ssr: false });
const ListeningInsights = dynamic(() => import("@/components/ListeningInsights"));
const AppearanceSettings = dynamic(() => import("@/components/AppearanceSettings"), {
  ssr: false,
});

function formatBandFrequency(frequency) {
  return frequency >= 1000 ? `${(frequency / 1000).toFixed(frequency % 1000 === 0 ? 0 : 1)} kHz` : `${frequency} Hz`;
}

function settingsErrorDetails(error) {
  const details = userErrorDetails(error);
  if (["OFFLINE", "NETWORK_ERROR", "TIMEOUT", "RATE_LIMITED", "UNAVAILABLE"].includes(details.code)) {
    return { ...details, ...userErrorDetails({ code: details.code }) };
  }
  if (details.code === "VALIDATION_ERROR") {
    return {
      ...details,
      title: "Check your settings",
      message: "One or more settings are no longer supported. Refresh the page and try again.",
      retryable: false,
    };
  }
  return details;
}

function Toggle({ label, description, checked, disabled = false, onChange }) {
  return (
    <label className={`flex items-center justify-between gap-4 border-b border-white/10 py-4 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
      <span>
        <span className="block text-sm text-gray-200">{label}</span>
        {description ? (
          <span className="mt-1 block text-xs leading-5 text-[#9aa8b5]">
            {description}
          </span>
        ) : null}
      </span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="peer sr-only" />
      <span className="relative h-6 w-11 shrink-0 rounded-full bg-white/15 transition peer-checked:bg-[#0E7385] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#0E7385] after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-5 peer-checked:after:bg-black" />
    </label>
  );
}

function discordStatusCopy(status, transport) {
  if (transport === "desktop-unsupported") {
    return "This HeyKasa Desktop version is too old for native Discord presence. Update the desktop app first.";
  }
  if (transport === "unavailable") {
    return "Discord Rich Presence is available in HeyKasa Desktop for Windows.";
  }
  if (transport === "local-development-bridge" && status.state === "idle") {
    return "Local development bridge detected. Play a song with Discord Desktop open to test Rich Presence.";
  }
  switch (status.state) {
    case "connected":
      return status.detail ? `Showing “${status.detail}” on Discord.` : "Connected to Discord.";
    case "connecting":
      return "Connecting to Discord Desktop…";
    case "private":
      return "Private session is hiding Discord activity.";
    case "off":
      return "Discord listening activity is turned off.";
    case "unavailable":
      return "Discord Desktop is not open on this computer.";
    case "error":
      return status.detail || "Discord could not update your listening activity.";
    default:
      return "Play a song with Discord Desktop open to share what you are listening to.";
  }
}

function DiscordPresenceHint({ transport }) {
  const [status, setStatus] = useState(getDiscordPresenceStatus);
  useEffect(() => subscribeDiscordPresenceStatus(setStatus), []);
  // The toggle above already says Discord needs the Windows app; don't say it twice.
  if (transport === "unavailable") return null;
  return (
    <p className="mt-3 text-xs leading-5 text-[#9aa8b5]">
      {transport === "checking" ? "Checking Discord connection…" : discordStatusCopy(status, transport)}
    </p>
  );
}

function SelectControl({ label, description, value, options, onChange, disabled = false }) {
  return (
    <label className="flex flex-col gap-2 border-b border-white/10 py-4 text-sm text-gray-300 sm:flex-row sm:items-center sm:justify-between">
      <span>
        {label}
        {description ? <span className="mt-1 block text-xs leading-5 text-[#9aa8b5]">{description}</span> : null}
      </span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11 rounded-md border border-white/15 bg-[#101b29] px-3 py-2 text-sm text-white outline-none focus:border-[#0E7385] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}
      </select>
    </label>
  );
}

export default function SettingsPage() {
  const scope = useAccountScope();
  return <AccountSettings key={scope.key} scope={scope} />;
}

function AccountSettings({ scope }) {
  const { owner, status } = scope;
  const dispatch = useDispatch();
  const store = useStore();
  const settings = useSelector((state) => state.settings);
  const [androidAudio, setAndroidAudio] = useState(false);
  const [androidProcessing, setAndroidProcessing] = useState(false);
  const [androidLoudness, setAndroidLoudness] = useState(false);
  useEffect(() => {
    setAndroidAudio(hasAndroidAudioBridge());
    setAndroidProcessing(getAndroidAudioProcessingSupport());
    setAndroidLoudness(getAndroidMeasuredLoudnessSupport());
    return subscribeAndroidAudioProcessingSupport(() => {
      setAndroidProcessing(getAndroidAudioProcessingSupport());
      setAndroidLoudness(getAndroidMeasuredLoudnessSupport());
    });
  }, []);
  const audioProcessingUnavailable = androidAudio && !androidProcessing;
  const [saveState, setSaveState] = useState("idle");
  const [saveError, setSaveError] = useState(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signingOutHere, setSigningOutHere] = useState(false);
  const [sessionError, setSessionError] = useState(null);
  const [notificationPermission, setNotificationPermission] = useState("unsupported");
  const [notificationPending, setNotificationPending] = useState(false);
  const [notificationError, setNotificationError] = useState(null);
  const [discordTransport, setDiscordTransport] = useState("checking");
  const discordPresenceAvailable = ["desktop-native", "local-development-bridge"].includes(discordTransport);
  const live = useRef(true);
  const savedTimerRef = useRef(null);
  const set = (key, value) => dispatch(updateSetting({ key, value }));
  const eqBands = bandsForPreset(settings.eqPreset, settings.eqBands);
  const setBand = (index, value) => {
    dispatch(updateEqBands(eqBands.map((band, position) => (position === index ? value : Number(band) || 0))));
  };

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setDiscordTransport(discordPresenceTransport());
  }, []);

  useEffect(() => {
    const readPermission = () => setNotificationPermission(browserNotificationPermission());
    readPermission();
    window.addEventListener("focus", readPermission);
    return () => window.removeEventListener("focus", readPermission);
  }, []);

  const changeBrowserNotifications = async (enabled) => {
    const current = () => scope.isCurrentView() && (status !== "authenticated" || scope.isCurrent())
      && store.getState().settings.owner === owner;
    if (notificationPending || !current()) return;
    setNotificationError(null);
    if (!enabled) {
      set("browserNotifications", false);
      return;
    }
    if (browserNotificationPermission() === "unsupported") return;
    setNotificationPending(true);
    try {
      const permission = await requestBrowserNotificationPermission();
      // Browser permission is site-wide, but this preference belongs only to
      // the initiating mounted account/privacy generation.
      if (!current()) return;
      setNotificationPermission(permission);
      set("browserNotifications", permission === "granted");
      if (permission !== "granted") setNotificationError({
        title: "Notifications are off",
        message: "Allow notifications in your browser's site settings, then try again.",
      });
    } catch {
      if (current()) setNotificationError({ title: "Notifications unavailable", message: "This browser could not enable notifications. Try again or check its site settings." });
    } finally {
      if (current()) setNotificationPending(false);
    }
  };

  const saveSettings = async () => {
    if (status !== "authenticated" || settings.owner !== owner || saveState === "saving") return;
    if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    setSaveState("saving");
    setSaveError(null);
    try {
      const data = await requestJson("/api/settings", {
        method: "PUT",
        body: { settings },
        fallbackTitle: "Settings weren't saved",
        fallbackMessage: "We couldn't save your settings. Please try again.",
      });
      if (data?.success !== true) throw new Error("Settings save did not complete.");
      if (!live.current) return;
      setSaveState("saved");
      window.dispatchEvent(new Event("heykasa:preferences-changed"));
      savedTimerRef.current = window.setTimeout(() => setSaveState("idle"), 2200);
    } catch (error) {
      if (!live.current) return;
      setSaveState("error");
      setSaveError(settingsErrorDetails(error));
    }
  };

  const signOutThisDevice = async () => {
    if (signingOutHere || signingOut) return;
    setSigningOutHere(true);
    setSessionError(null);
    try {
      await signOut({ callbackUrl: "/login" });
    } catch (error) {
      if (!live.current) return;
      setSessionError(userErrorDetails(error));
      setSigningOutHere(false);
    }
  };

  const signOutAllDevices = async () => {
    if (signingOut || !confirmSignOut) return;
    setSigningOut(true);
    setSessionError(null);
    try {
      await requestJson("/api/account/sessions", {
        method: "POST", body: { confirm: true },
        fallbackTitle: "Devices could not be signed out",
        fallbackMessage: "Please try again.",
      });
      if (!live.current) return;
      await signOut({ callbackUrl: "/login" });
    } catch (error) {
      if (!live.current) return;
      setSessionError(userErrorDetails(error));
      setSigningOut(false);
    }
  };

  const saveLabel = status === "loading"
    ? "Checking account..."
    : status !== "authenticated"
      ? "Sign in to sync"
      : saveState === "saving"
        ? "Saving..."
        : saveState === "saved"
          ? "Saved"
          : "Save";

  return (
    <main className="page page-settings text-white">
      <header className="page-hero border-b border-white/10 pb-6">
        <div>
          <p className="eyebrow mb-3 flex items-center gap-2"><FiSettings size="1em" /> Settings</p>
          <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">Tune your listening.</h1>
          <p className="mt-3 max-w-2xl text-sm text-[#9aa8b5]">Playback, discovery, privacy, and audio preferences in one place.</p>
        </div>
        {status === "unauthenticated" ? (
          <Link href="/login" className="btn-primary h-10 shrink-0 px-4 text-sm">
            <FiSave size="1em" /> {saveLabel}
          </Link>
        ) : (
          <button
            type="button"
            onClick={saveSettings}
            disabled={status !== "authenticated" || saveState === "saving"}
            aria-busy={saveState === "saving"}
            className="btn-primary h-10 shrink-0 px-4 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saveState === "saved" ? <FiCheck size="1em" aria-hidden="true" /> : <FiSave size="1em" aria-hidden="true" />} {saveLabel}
          </button>
        )}
      </header>
      <p className="sr-only" role="status" aria-live="polite">
        {saveState === "saving" ? "Saving settings." : saveState === "saved" ? "Settings saved." : ""}
      </p>
      {saveError ? (
        <div className="mb-8">
          <UserMessage
            title={saveError.title}
            message={saveError.message}
            onRetry={saveError.retryable ? saveSettings : undefined}
            retryLabel="Retry save"
            busy={saveState === "saving"}
          />
        </div>
      ) : null}

      <AppearanceSettings />

      <section className="settings-grid mb-8 grid gap-6">
        <div className="glass-panel rounded-xl p-5 sm:p-7 lg:col-span-2">
          <h2 className="mb-2 text-xl font-semibold">Playback sound</h2>
          <SelectControl label="Playback level" value={settings.normalization} options={normalizationOptions} onChange={(value) => set("normalization", value)} />
          <Toggle label="Normalize track loudness" disabled={!androidAudio || !androidLoudness} checked={settings.normalizeLoudness === true} onChange={(value) => set("normalizeLoudness", value)} description={androidAudio && androidLoudness ? "Uses measured track loudness to balance supported Android audio. Peak protection can keep some tracks quieter; unmeasured tracks play unchanged. EQ and Playback level can change the final level." : "Start native audio playback in an updated Android app to check support. Your preference is kept; browser and embedded playback are unchanged."} />
          <Toggle label="Mono audio" disabled={audioProcessingUnavailable} description={audioProcessingUnavailable ? "Start native audio playback in an updated Android app to check mono support. Your saved preference is kept." : "Combines audio channels on supported HeyKasa native and Web Audio players. YouTube embedded audio is unchanged."} checked={settings.monoAudio} onChange={(value) => set("monoAudio", value)} />
          <p className="mt-4 text-xs leading-5 text-[#9aa8b5]">
            YouTube chooses stream quality automatically from the uploaded source, connection, device, and player conditions. HeyKasa&apos;s Audio-focused and Data Saver options only change HeyKasa presentation and visual work; they do not select a different YouTube stream.
          </p>
        </div>
      </section>

      {status === "authenticated" && (
        <section className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Equalizer</h2>
            <button
              type="button"
              onClick={() => set("eqPreset", "Flat / Neutral")}
              disabled={audioProcessingUnavailable}
              className="min-h-11 rounded-full border border-white/15 px-4 text-sm font-semibold text-gray-200 transition hover:border-[#0E7385] hover:text-[#3CC8D8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Reset to flat
            </button>
          </div>
          <p className="mb-4 text-xs text-gray-400">{audioProcessingUnavailable ? "Start native audio playback in an updated Android app to check equalizer support. Your saved preset is kept." : "Presets and faders apply on supported HeyKasa native and Web Audio players. Processing reserves headroom for boosts and limits sample peaks. YouTube embedded audio is unchanged."}</p>
          <SelectControl label="Preset" disabled={audioProcessingUnavailable} value={settings.eqPreset} options={eqPresetOptions} onChange={(value) => set("eqPreset", value)} />
          <div className="mt-5 overflow-x-auto pb-2" aria-label="Six-band equalizer">
            <div className="min-w-[320px] sm:min-w-[660px] rounded-lg border border-white/10 bg-black/15 px-4 py-5">
              <div className="grid grid-cols-6 gap-3">
                {EQ_BAND_FREQS.map((frequency) => (
                  <span key={`eq-max-${frequency}`} className="text-center text-[10px] text-gray-500">+{EQ_GAIN_LIMIT} dB</span>
                ))}
              </div>
              <div className="eq-faders">
                <span aria-hidden="true" className="eq-zero-line" />
                {EQ_BAND_FREQS.map((frequency, index) => {
                  const gain = Number(eqBands[index] || 0);
                  return (
                    <label key={frequency} className="eq-band">
                      <span className="eq-fader-slot">
                        <input disabled={audioProcessingUnavailable} type="range" min={-EQ_GAIN_LIMIT} max={EQ_GAIN_LIMIT} step="1" value={gain}
                          aria-label={`${formatBandFrequency(frequency)} gain`} aria-orientation="vertical"
                          aria-valuetext={`${gain > 0 ? "plus " : ""}${gain} decibels`}
                          onChange={(event) => setBand(index, Number(event.target.value))}
                          className="eq-fader" />
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="mt-3 grid grid-cols-6 gap-3">
                {EQ_BAND_FREQS.map((frequency, index) => {
                  const gain = Number(eqBands[index] || 0);
                  return (
                    <div key={`eq-meta-${frequency}`} className="flex flex-col items-center text-sm text-gray-300">
                      <span className="text-xs tabular-nums text-[#3CC8D8]">{gain > 0 ? `+${gain}` : gain} dB</span>
                      <span className="mt-2 font-semibold text-white">{formatBandFrequency(frequency)}</span>
                      <span className="mt-1 text-[10px] text-gray-500">−{EQ_GAIN_LIMIT} dB</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <p className="mt-4 text-xs text-[#9aa8b5]">On supported players, positive EQ boosts reduce preamp gain to provide headroom. This does not guarantee a peak ceiling or improve the source recording’s quality.</p>
        </section>
      )}

      <section className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">Equalizer for your files</h2>
          <Link href="/library/files" className="btn-ghost min-h-11 px-4 text-sm">Open Your files</Link>
        </div>
        <p className="mb-4 text-xs text-gray-400">Applies to your own files. Songs from YouTube play as YouTube sends them.</p>
        <EqualizerPanel />
      </section>

      <GenrePreferences status={status} />
      {status === "authenticated" && <FeedbackPreferences />}
      {status === "authenticated" && <ListeningInsights />}
      <SupportDiagnostics />

      <section className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
        <h2 className="mb-2 text-xl font-semibold">Fade transitions</h2>
        <p className="mb-4 text-xs text-gray-400">Fade the end of each song out and the next one in for a smooth transition. Skipping fades out too, just faster so the controls stay responsive. Pausing still stops instantly.</p>
        <Toggle label="Fade in and out" checked={settings.fadeEnabled !== false} onChange={(value) => set("fadeEnabled", value)} />
        <label className="mt-4 block text-sm text-gray-300">
          Fade length · {Number(settings.fadeSeconds ?? 0.8).toFixed(1)}s
          <input
            type="range"
            min="0.2"
            max="12"
            step="0.1"
            value={settings.fadeSeconds ?? 0.8}
            disabled={settings.fadeEnabled === false}
            aria-valuetext={`${Number(settings.fadeSeconds ?? 0.8).toFixed(1)} seconds`}
            onChange={(event) => set("fadeSeconds", Number(event.target.value))}
            style={{ "--fill": `${((Number(settings.fadeSeconds ?? 0.8) - 0.2) / 11.8) * 100}%` }}
            className="kasa-range mt-3 h-8 w-full accent-[#0E7385] disabled:opacity-40"
          />
        </label>
        <div className="mt-6 border-t border-white/10 pt-5">
          <Toggle
            label="Crossfade songs"
            description="The next song starts while the current one fades out, so they overlap. Works in desktop browsers and the Windows app; phones keep the fade above."
            checked={Number(settings.crossfadeSeconds) > 0}
            onChange={(value) => set("crossfadeSeconds", value ? DEFAULT_CROSSFADE_SECONDS : 0)}
          />
          {Number(settings.crossfadeSeconds) > 0 && (
            <>
              <SelectControl
                label="Transition style"
                description="Auto matches the songs' tempo and key."
                value={settings.transitionStyle ?? "auto"}
                options={transitionStyleOptions}
                onChange={(value) => set("transitionStyle", value)}
              />
              {/* Songs with a known tempo overlap by two bars instead (src/utils/transitions.mjs). */}
              <label className="mt-4 block text-sm text-gray-300">
                Crossfade length when tempo is unknown · {Number(settings.crossfadeSeconds).toFixed(1)}s
                <input
                  type="range"
                  min="1"
                  max={MAX_CROSSFADE_SECONDS}
                  step="0.5"
                  value={settings.crossfadeSeconds}
                  aria-valuetext={`${Number(settings.crossfadeSeconds).toFixed(1)} seconds`}
                  onChange={(event) => set("crossfadeSeconds", Number(event.target.value))}
                  className="mt-3 h-8 w-full accent-[#0E7385]"
                />
              </label>
            </>
          )}
        </div>
      </section>

      <section className="settings-grid mb-8 grid gap-6">
        <div className="glass-panel rounded-xl p-5 sm:p-7">
          <h2 className="mb-2 text-xl font-semibold">Playback & data</h2>
          <Toggle
            label="Data Saver mode"
            description="Reduces HeyKasa visual work and hides video surfaces. YouTube still chooses the media stream and quality."
            checked={settings.dataSaver}
            onChange={(value) => set("dataSaver", value)}
          />
          <Toggle
            label="Audio-focused mode"
            description="Hides HeyKasa video surfaces while keeping YouTube playback mounted. This is not a separate audio-only YouTube stream."
            checked={settings.audioOnly}
            onChange={(value) => set("audioOnly", value)}
          />
          <Toggle label="Captions and synced lyrics" description="Shows YouTube captions on the video when the uploader added them. In the full-screen player, shows synced lyrics instead when we have them." checked={settings.captions !== false} onChange={(value) => set("captions", value)} />
          <Toggle label="Letter keyboard shortcuts" description="Single-letter playback shortcuts such as J, L, M, F/V, and T. Turn this off if they conflict with a screen reader, browser extension, or another keyboard layout." checked={settings.keyboardShortcuts !== false} onChange={(value) => set("keyboardShortcuts", value)} />
          <Toggle label="Live synced lyrics" checked={settings.syncedLyrics !== false} onChange={(value) => set("syncedLyrics", value)} />
          <Toggle label="Floating player (desktop)" description="Opens HeyKasa controls in a separate desktop window when the browser supports Document Picture-in-Picture. This does not place the YouTube video itself into native video PiP." checked={settings.pictureInPicture !== false} onChange={(value) => set("pictureInPicture", value)} />
          <Toggle label="Wi-Fi-only downloads" description="When enabled, downloads are blocked unless the browser can confirm a Wi-Fi connection. Browsers that cannot expose network type must turn this off to download." checked={settings.wifiOnlyDownloads} onChange={(value) => set("wifiOnlyDownloads", value)} />
        </div>
        <div className="glass-panel rounded-xl p-5 sm:p-7">
          <h2 className="mb-2 text-xl font-semibold">Taste & privacy</h2>
          <Toggle label="Allow explicit content" description="When off, hides songs whose title or album says explicit. Our song data doesn't mark explicit songs yet, so some may still play." checked={settings.explicitContent} onChange={(value) => set("explicitContent", value)} />
          <Toggle label="Private session" checked={settings.privateSession} onChange={(value) => set("privateSession", value)} />
          <Toggle
            label="Browser notifications"
            description={notificationPermission === "unsupported"
              ? "Notifications are not supported in this browser."
              : notificationPermission === "denied"
                ? "Notifications are blocked. Allow them in your browser's site settings to enable alerts."
                : "Alert you when artists you follow drop a new song, even if HeyKasa is in another tab. Private session keeps these quiet."}
            checked={browserNotificationsEnabled(settings.browserNotifications, notificationPermission)}
            disabled={notificationPermission === "unsupported" || notificationPending}
            onChange={(value) => { void changeBrowserNotifications(value); }}
          />
          {notificationError && <UserMessage title={notificationError.title} message={notificationError.message} />}
          <Toggle
            label="Discord listening activity"
            description={discordPresenceAvailable
              ? "Show the current song on your Discord profile. Discord Desktop must be open on this computer."
              : "Discord Rich Presence requires HeyKasa Desktop for Windows."}
            checked={settings.discordPresence === true}
            disabled={!discordPresenceAvailable && settings.discordPresence !== true}
            onChange={(value) => {
              if (value && !discordPresenceAvailable) return;
              set("discordPresence", value);
            }}
          />
          <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-[#9aa8b5]">
            <FaDiscord className="mt-0.5 h-4 w-4 shrink-0 text-[#5865F2]" aria-hidden="true" />
            <span>Private session also hides Discord activity and recommendation history.</span>
          </p>
          <DiscordPresenceHint transport={discordTransport} />
        </div>
      </section>

      {status === "authenticated" && (
        <section className="mb-8 border-y border-[var(--hairline)] py-6">
          <h2 className="mb-2 text-xl font-semibold">Sessions</h2>
          <p className="mb-4 max-w-2xl text-xs leading-5 text-[var(--muted)]">
            Sign out only this browser, or revoke every active session on your account.
          </p>
          {sessionError && !confirmSignOut && (
            <div className="mb-4">
              <UserMessage title={sessionError.title} message={sessionError.message} />
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className="btn-primary min-h-12 gap-2 px-4"
              disabled={signingOutHere || signingOut}
              aria-busy={signingOutHere}
              onClick={signOutThisDevice}
            >
              <FiLogOut size="1em" aria-hidden="true" /> {signingOutHere ? "Signing out..." : "Sign out this device"}
            </button>
            <button
              type="button"
              className="btn-ghost min-h-12 gap-2 px-4"
              disabled={signingOutHere || signingOut}
              onClick={() => { setSessionError(null); setConfirmSignOut(true); }}
            >
              <FiLogOut size="1em" aria-hidden="true" /> Sign out all devices
            </button>
          </div>
          <AccessibleDialog open={confirmSignOut} onClose={() => setConfirmSignOut(false)} disableClose={signingOut}
            titleId="sign-out-devices-title" describedBy="sign-out-devices-description"
            panelClassName="w-full max-w-md rounded-lg border border-[var(--hairline)] bg-[var(--navy-surface)] p-6 text-[var(--text)]">
            <h2 id="sign-out-devices-title" className="text-xl font-semibold">Sign out all devices?</h2>
            <p id="sign-out-devices-description" className="mt-3 text-sm text-[var(--muted)]">This includes this browser. Your library will be kept.</p>
            {sessionError && <div className="mt-4"><UserMessage title={sessionError.title} message={sessionError.message} /></div>}
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button type="button" className="btn-ghost min-h-12 px-4" disabled={signingOut} onClick={() => setConfirmSignOut(false)}>Cancel</button>
              <button type="button" className="btn-primary min-h-12 gap-2 px-4" disabled={signingOut} aria-busy={signingOut} onClick={signOutAllDevices}>
                <FiLogOut size="1em" aria-hidden="true" /> {signingOut ? "Signing out..." : "Sign out all devices"}
              </button>
            </div>
          </AccessibleDialog>
        </section>
      )}

      {status === "authenticated" && (
        <section className="mb-8 glass-panel rounded-xl p-5 sm:p-7">
          <h2 className="mb-2 text-xl font-semibold">Your data</h2>
          <p className="mb-4 text-xs text-gray-400">Download a copy of your account, library, history, and playlists as a JSON file.</p>
          <div className="flex flex-wrap items-start gap-3">
            <ExportDataButton />
            <RestoreDataButton />
          </div>
          <p id="restore-data-description" className="mt-3 text-xs text-gray-400">Restoring adds the playlists, liked songs, artists and settings from an export file to this account. Nothing already here is removed. Privacy choices such as listening insights and Discord status stay off until you turn them on again.</p>
        </section>
      )}

      {status === "authenticated" && (
        <section className="mb-8 rounded-xl border border-red-500/30 bg-red-500/10 p-5 sm:p-7">
          <h2 className="mb-2 text-xl font-semibold text-red-500">Danger Zone</h2>
          <p className="mb-4 text-xs text-gray-400">Permanently delete your account and all associated data. This action cannot be undone.</p>
          <DeleteAccountForm />
        </section>
      )}
    </main>
  );
}
