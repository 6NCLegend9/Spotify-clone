import updaterPackage from "electron-updater";
import {
  DESKTOP_API_VERSION,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_FEED_BASE_URL,
  UPDATE_INITIAL_DELAY_JITTER_MS,
  UPDATE_INITIAL_DELAY_MIN_MS,
  UPDATE_MANIFEST_URL,
  UPDATE_PREFLIGHT_TIMEOUT_MS,
} from "./config.mjs";
import { installationEligibleForRollout } from "./policy.mjs";
import { compareReleaseVersions, versionOlderThan } from "./version.mjs";
import { effectiveUpdateChannel } from "./updateChannel.mjs";
import { DESKTOP_BUILD_CHANNEL } from "./buildInfo.mjs";

const { autoUpdater } = updaterPackage;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;

function httpsUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

export class DesktopUpdater {
  // main.mjs passes Electron's net.fetch (system proxy and certificate store), like DesktopPolicy.
  constructor({ app, store, onStatus = () => {}, rolloutPercent = () => 0, fetchImpl = (url, options) => fetch(url, options) }) {
    this.app = app;
    this.fetchImpl = fetchImpl;
    this.store = store;
    this.onStatus = onStatus;
    this.getRolloutPercent = rolloutPercent;
    this.status = { state: "idle", version: app.getVersion(), progress: 0, detail: "" };
    this.started = false;
    this.initialTimer = null;
    this.intervalTimer = null;
    this.checkingPromise = null;
    this.activeCheck = null;
    this.suspended = false;
    this.checkGeneration = 0;
    this.stableSignedPublished = false;

    this.feedBaseUrl = String(UPDATE_FEED_BASE_URL || "").trim();
    this.manifestBaseUrl = String(UPDATE_MANIFEST_URL || "").trim();

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = store.get("autoUpdate") !== false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.allowDowngrade = false;

    autoUpdater.on("checking-for-update", () => this.emit({ state: "checking", progress: 0 }));
    autoUpdater.on("update-available", (info) => this.emit({
      state: "available",
      version: info?.version || "",
      detail: "A newer HeyKasa Desktop version is available.",
    }));
    autoUpdater.on("download-progress", (progress) => this.emit({
      state: "downloading",
      progress: Math.max(0, Math.min(100, Number(progress?.percent) || 0)),
    }));
    autoUpdater.on("update-downloaded", (info) => {
      this.clearSchedule();
      this.emit({
        state: "ready",
        version: info?.version || "",
        progress: 100,
        detail: "Update downloaded. Restart HeyKasa to install it.",
      });
    });
    autoUpdater.on("error", (error) => this.emit({
      state: "error",
      detail: error instanceof Error ? error.message : "Desktop update failed.",
    }));
  }

  emit(next) {
    this.status = {
      ...this.status,
      ...next,
      checkedAt: Date.now(),
    };
    this.onStatus(this.getStatus());
  }

  getStatus() {
    return { ...this.status };
  }

  channel() {
    return effectiveUpdateChannel(this.store.get("updateChannel"), {
      isPackaged: this.app.isPackaged,
      buildChannel: DESKTOP_BUILD_CHANNEL,
      stableSignedPublished: this.stableSignedPublished,
    });
  }

  // An unsigned internal build whose choice is Stable follows internal builds until the stable
  // manifest reports a published, signed release newer than it (updateChannel.mjs).
  async refreshStableAvailability() {
    const wantsStable = DESKTOP_BUILD_CHANNEL === "internal" && effectiveUpdateChannel(this.store.get("updateChannel"), {
      isPackaged: this.app.isPackaged, buildChannel: DESKTOP_BUILD_CHANNEL, stableSignedPublished: true,
    }) === "stable";
    if (!wantsStable) return;
    try {
      const manifest = await this.releaseManifest("stable");
      this.stableSignedPublished = manifest.published === true && manifest.signed === true
        && Boolean(httpsUrl(manifest.downloadUrl))
        && compareReleaseVersions(this.app.getVersion(), manifest.latest) === -1;
    } catch {
      this.stableSignedPublished = false;
    }
  }

  configuredFeedUrl() {
    const base = httpsUrl(this.feedBaseUrl);
    if (!base) return "";
    return `${base.replace(/\/+$/, "")}/${this.channel()}`;
  }

  configuredManifestUrl(channel = this.channel()) {
    const base = httpsUrl(this.manifestBaseUrl);
    if (!base) return "";
    const url = new URL(base);
    url.searchParams.set("channel", channel);
    return url.href;
  }

  configureFeed() {
    const url = this.configuredFeedUrl();
    if (!url) return false;
    const releaseChannel = this.channel();
    autoUpdater.channel = "latest";
    // electron-updater enables downgrades when the channel is assigned. Reset
    // the flag immediately so switching release channels cannot install an
    // older binary.
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = releaseChannel !== "stable";
    autoUpdater.setFeedURL({ provider: "generic", url, channel: "latest" });
    return true;
  }

  async releaseManifest(channel = this.channel()) {
    const url = this.configuredManifestUrl(channel);
    if (!url) throw new Error("The desktop release manifest endpoint is not configured.");
    const response = await this.fetchImpl(url, {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(UPDATE_PREFLIGHT_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Desktop release manifest returned ${response.status}.`);
    const manifest = await response.json();
    if (!manifest || typeof manifest !== "object") throw new Error("Desktop release manifest is invalid.");
    if (manifest.channel !== channel) throw new Error("Desktop release manifest channel mismatch.");
    return manifest;
  }

  manifestRolloutAllows(manifest, { manual = false } = {}) {
    if (this.channel() !== "stable") return true;
    if (versionOlderThan(this.app.getVersion(), manifest?.minimum)) return true;
    if ((Number(manifest?.desktopApiVersion) || 0) > DESKTOP_API_VERSION) return true;
    let percent = 0;
    try {
      percent = this.getRolloutPercent();
    } catch {
      percent = 0;
    }
    // Explicit checks opt into an active rollout; zero remains a release pause.
    if (manual && Number(percent) > 0) return true;
    return installationEligibleForRollout(
      this.store.get("installationId"),
      percent,
    );
  }

  async runCheck(options = {}) {
    if (this.suspended || (options.generation !== undefined && options.generation !== this.checkGeneration)) return this.getStatus();
    if (!this.app.isPackaged) {
      this.emit({ state: "disabled", detail: "Updates are disabled in development builds." });
      return this.getStatus();
    }
    if (this.status.state === "ready") return this.getStatus();
    if (this.store.get("autoUpdate") === false && options.manual !== true) {
      this.emit({ state: "disabled", detail: "Automatic updates are turned off." });
      return this.getStatus();
    }

    if (DESKTOP_BUILD_CHANNEL === "internal") {
      await this.refreshStableAvailability();
      if (this.suspended || (options.generation !== undefined && options.generation !== this.checkGeneration)) return this.getStatus();
    }
    if (!this.configureFeed()) {
      this.emit({ state: "disabled", detail: "The desktop update feed is not configured." });
      return this.getStatus();
    }

    this.emit({ state: "checking", progress: 0, detail: "Checking the desktop release channel." });
    try {
      const manifest = await this.releaseManifest();
      // Policy/safe-mode suspension retires a pending network preflight, even
      // if the integration is enabled again before that response arrives.
      if (this.suspended || (options.generation !== undefined && options.generation !== this.checkGeneration)) return this.getStatus();
      if (this.store.get("autoUpdate") === false && options.manual !== true) return this.getStatus();
      if (manifest.published !== true || !httpsUrl(manifest.downloadUrl)) {
        this.emit({
          state: "disabled",
          detail: `No ${this.channel()} desktop release has been published yet.`,
        });
        return this.getStatus();
      }
      if (this.channel() !== "internal" && manifest.signed !== true) {
        this.emit({
          state: "disabled",
          detail: `The ${this.channel()} desktop release is not code-signed and will not be installed automatically.`,
        });
        return this.getStatus();
      }
      if (
        !SEMVER.test(String(manifest.latest || "").trim())
        || !SHA512_BASE64.test(String(manifest.sha512 || "").trim())
        || !Number.isSafeInteger(manifest.sizeBytes)
        || manifest.sizeBytes <= 0
      ) {
        this.emit({
          state: "error",
          detail: "The desktop release manifest is missing required integrity metadata.",
        });
        return this.getStatus();
      }
      const comparison = compareReleaseVersions(this.app.getVersion(), manifest.latest);
      if (comparison === null) throw new Error("The installed desktop version is invalid.");
      if (comparison >= 0) {
        this.emit({ state: "up-to-date", version: this.app.getVersion(), progress: 0, detail: "HeyKasa Desktop is up to date." });
        return this.getStatus();
      }
      if (!this.manifestRolloutAllows(manifest, { manual: options.manual === true })) {
        this.emit({
          state: "deferred",
          version: manifest.latest || this.app.getVersion(),
          progress: 0,
          detail: "A newer HeyKasa Desktop release is rolling out gradually. This installation will update automatically when its rollout group becomes eligible.",
        });
        return this.getStatus();
      }
      const result = await autoUpdater.checkForUpdates();
      if (this.suspended || (options.generation !== undefined && options.generation !== this.checkGeneration)) return this.getStatus();
      if (result?.isUpdateAvailable === false) {
        // Only a newer release reaches the feed check. A negative result here
        // can mean the feed and manifest came from different release snapshots.
        this.emit({
          state: "error",
          version: this.app.getVersion(),
          progress: 0,
          detail: `HeyKasa Desktop ${manifest.latest} is not available from the update feed yet. Try again later.`,
        });
      }
    } catch (error) {
      if (this.suspended || (options.generation !== undefined && options.generation !== this.checkGeneration)) return this.getStatus();
      this.emit({
        state: "error",
        detail: error instanceof Error ? error.message : "Update check failed.",
      });
    }
    return this.getStatus();
  }

  checkNow(options = {}) {
    if (this.suspended) return Promise.resolve(this.getStatus());
    if (this.checkingPromise) {
      if (this.activeCheck?.generation !== this.checkGeneration) {
        // Serialize with the retired check, but preserve this new request. Its
        // manual intent must not be consumed by a preflight that cannot act.
        const generation = this.checkGeneration;
        return this.checkingPromise.then(() => (
          generation === this.checkGeneration ? this.checkNow(options) : this.getStatus()
        ));
      }
      // Preserve an explicit user request arriving during the network preflight.
      // It shares the same check and never relaxes integrity or signing gates.
      if (options.manual === true && this.activeCheck) this.activeCheck.manual = true;
      return this.checkingPromise;
    }
    const check = { manual: options.manual === true, generation: this.checkGeneration };
    this.activeCheck = check;
    // Defer synchronous eligibility decisions so a manual check in this turn
    // can supersede a scheduled check even when automatic updates are disabled.
    this.checkingPromise = Promise.resolve().then(() => this.runCheck(check)).finally(() => {
      this.checkingPromise = null;
      this.activeCheck = null;
    });
    return this.checkingPromise;
  }

  clearSchedule() {
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initialTimer = null;
    this.intervalTimer = null;
  }

  schedule() {
    this.clearSchedule();
    if (!this.started || this.status.state === "ready") return;
    if (!this.app.isPackaged) {
      this.emit({ state: "disabled", detail: "Updates are disabled in development builds." });
      return;
    }
    if (this.store.get("autoUpdate") === false) {
      this.emit({ state: "disabled", detail: "Automatic updates are turned off." });
      return;
    }
    if (!this.configuredFeedUrl() || !this.configuredManifestUrl()) {
      this.emit({ state: "disabled", detail: "The desktop update feed is not configured." });
      return;
    }

    const initialDelay = UPDATE_INITIAL_DELAY_MIN_MS + Math.floor(Math.random() * UPDATE_INITIAL_DELAY_JITTER_MS);
    this.initialTimer = setTimeout(() => void this.checkNow(), initialDelay);
    this.intervalTimer = setInterval(() => void this.checkNow(), UPDATE_CHECK_INTERVAL_MS);
  }

  start() {
    if (this.started) return;
    this.suspended = false;
    this.configureInstallOnQuit();
    this.started = true;
    this.schedule();
  }

  preferencesChanged() {
    this.configureInstallOnQuit();
    if (!this.started) return;
    this.schedule();
  }

  configureInstallOnQuit() {
    autoUpdater.autoInstallOnAppQuit = !this.suspended && this.store.get("autoUpdate") !== false;
    // The pinned Windows BaseUpdater only registers its quit hook when this
    // flag is enabled at download completion. Re-enabling a completed download
    // must register that idempotent hook too. Covered against the real library.
    if (autoUpdater.autoInstallOnAppQuit && this.status.state === "ready") autoUpdater.addQuitHandler?.();
  }

  async installReadyUpdate() {
    if (this.suspended) throw new Error("Desktop updates are temporarily disabled.");
    if (this.status.state !== "ready") throw new Error("No downloaded desktop update is ready to install.");
    autoUpdater.quitAndInstall(false, true);
  }

  dispose({ shutdown = false } = {}) {
    this.started = false;
    this.checkGeneration++;
    // Ordinary app exit must retain a permitted install-on-quit. Policy and
    // safe-mode suspension instead revoke it, including for late downloads.
    if (!shutdown) {
      this.suspended = true;
      autoUpdater.autoInstallOnAppQuit = false;
    }
    this.clearSchedule();
  }
}
