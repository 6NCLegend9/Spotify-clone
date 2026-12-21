import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  net,
  Notification,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  Tray,
  nativeImage,
} from "electron";
import {
  DESKTOP_API_VERSION,
  DESKTOP_CAPABILITIES,
  DESKTOP_RENDERER_CACHE_SCHEMA,
  PRODUCT_NAME,
  desktopAppUrl,
} from "./config.mjs";
import {
  buildDesktopAuthorizeUrl,
  createDesktopAuthAttempt,
  desktopAuthAttemptExpired,
  isMatchingDesktopAuthState,
  normalizeDesktopSessionExchange,
  parseDesktopAuthDeepLink,
} from "./authFlow.mjs";
import { DiscordIpcClient } from "./discord/ipcClient.mjs";
import { NativeLogger } from "./nativeLogger.mjs";
import { NativeStore } from "./nativeStore.mjs";
import {
  AppearanceStore,
  MAX_BACKGROUND_BYTES,
  MAX_BACKGROUND_DIMENSION,
  appearanceAssetId,
} from "./appearanceStore.mjs";
import {
  accentFromBitmap,
  foregroundForAccent,
  isAllowedArtworkUrl,
  readArtworkBytes,
} from "./artworkPalette.mjs";
import { DesktopPolicy, effectiveUpdateRolloutPercent } from "./policy.mjs";
import {
  assertTrustedIpcEvent,
  buildTrustedOrigins,
  configureSessionPermissions,
  isSafeDesktopOpenUrl,
  isSafeExternalUrl,
  isSafeHeyKasaDeepLink,
  isTrustedRendererUrl,
  shouldAllowRendererNavigation,
} from "./security.mjs";
import { DesktopUpdater } from "./updater.mjs";
import { isPlaybackCommand, onlyProgressChanged, sanitizePlaybackState } from "./playback.mjs";
import { shouldResetRendererCache } from "./cachePolicy.mjs";
import { preferredUpdateChannel, rendererSelectableUpdateChannel, storedUpdateChannelOnStart } from "./updateChannel.mjs";
import { DESKTOP_BUILD_CHANNEL } from "./buildInfo.mjs";
import { LOCAL_UI_SCHEME, installLocalPages, localPageUrl } from "./localPages.mjs";


// The app used to be called HayKasa, and Electron names the data folder after the
// app. Keep using that folder so an upgrade keeps the sign-in, settings and cache.
{
  const legacyUserData = path.join(app.getPath("appData"), "HayKasa");
  if (fs.existsSync(legacyUserData)) app.setPath("userData", legacyUserData);
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_USER_MODEL_ID = "com.heykasa.desktop";
// HeyKasa handles media keys itself (see syncMediaKeys); stop Chromium acting on them too.
app.commandLine.appendSwitch("disable-features", "HardwareMediaKeyHandling");
const PROTOCOL = "heykasa";
const APPEARANCE_PROTOCOL = "heykasa-media";
const DESKTOP_PARTITION = "persist:heykasa";
const MINI_PARTITION = "temp:heykasa-mini";
const CAPABILITY_POLICY = Object.freeze({
  authV1: "auth",
  discordPresenceV1: "discord",
  updaterV1: "updater",
});
const appUrl = desktopAppUrl({
  isPackaged: app.isPackaged,
  overrideUrl: process.env.HEYKASA_DESKTOP_URL || "",
});
const trustedOrigins = buildTrustedOrigins({ appUrl, isPackaged: app.isPackaged });

let mainWindow = null;
let store = null;
let appearanceStore = null;
let logger = null;
let updater = null;
let policy = null;
let tray = null;
let quitting = false;
let startupCompleted = false;
let safeMode = false;
let authAttempt = null;
let authStatus = { state: "idle", detail: "" };
const discord = new DiscordIpcClient();
let miniWindow = null;
let miniUserHidden = true;
let miniReady = false;
let miniRendered = false;
let miniReadyTimer = null;
// True once the user dragged the mini player: it then stays where they put it.
let miniUserPlaced = false;
let playbackState = sanitizePlaybackState(null);
let lastNativeUpdateNotificationVersion = "";
let resolvedAccent = "#3CC8D8";
let appearanceGeneration = 0;
const artworkAccentCache = new Map();
const artworkAccentPending = new Map();
const offlineWindows = new WeakSet();
const offlineRetries = new WeakMap();
const offlineLoading = new WeakSet();

protocol.registerSchemesAsPrivileged([
  { scheme: LOCAL_UI_SCHEME, privileges: { standard: true, secure: true } },
  {
    scheme: APPEARANCE_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
    },
  },
]);

function resourceIconPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.resolve(__dirname, "../../public/icon-256x256.png");
}

function desktopSession() {
  return session.fromPartition(DESKTOP_PARTITION);
}

const appearanceProtocolSessions = new WeakSet();

function installAppearanceProtocol(ses) {
  if (!ses || appearanceProtocolSessions.has(ses)) return;
  ses.protocol.handle(APPEARANCE_PROTOCOL, async (request) => {
    const assetId = appearanceAssetId(request.url);
    const file = appearanceStore?.assetPath(assetId) || "";
    if (!assetId || !file) {
      return new Response("Not found", { status: 404 });
    }
    try {
      const bytes = await fs.promises.readFile(file);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  appearanceProtocolSessions.add(ses);
}

function resolvedAppearance() {
  const appearance = appearanceStore?.resolve() || null;
  if (!appearance) return null;
  return {
    ...appearance,
    resolvedAccent,
    accentForeground: foregroundForAccent(resolvedAccent),
  };
}

function broadcastAppearance() {
  const appearance = resolvedAppearance();
  if (!appearance) return;
  if (canMessageRenderer()) mainWindow.webContents.send("heykasa:appearance:changed", appearance);
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.webContents.send("heykasa:appearance:changed", appearance);
  }
}

async function chooseBackgroundFile() {
  const options = {
    title: "Choose a HeyKasa background",
    properties: ["openFile"],
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
  };
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths?.[0]) return { canceled: true };

  const source = result.filePaths[0];
  const extension = path.extname(source).toLowerCase();
  if (![".png", ".jpg", ".jpeg", ".webp"].includes(extension)) {
    throw new Error("Choose a PNG, JPEG, or WebP image.");
  }
  const stat = await fs.promises.stat(source);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BACKGROUND_BYTES) {
    throw new Error("Background images must be smaller than 20 MB.");
  }
  let image = nativeImage.createFromPath(source);
  if (image.isEmpty()) throw new Error("HeyKasa could not read that image.");
  const size = image.getSize();
  if (
    size.width <= 0
    || size.height <= 0
    || size.width > MAX_BACKGROUND_DIMENSION
    || size.height > MAX_BACKGROUND_DIMENSION
  ) {
    throw new Error("That image is too large. Choose one under 12,000 pixels per side.");
  }

  const scale = Math.min(1, 3840 / size.width, 2160 / size.height);
  if (scale < 1) {
    image = image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: "best",
    });
  }
  const encoded = image.toJPEG(90);
  if (!encoded.length || encoded.length > MAX_BACKGROUND_BYTES) {
    throw new Error("HeyKasa could not optimize that image.");
  }

  const id = crypto.randomUUID();
  const storedFile = path.join(appearanceStore.backgroundsDirectory, `${id}.jpg`);
  await fs.promises.mkdir(appearanceStore.backgroundsDirectory, { recursive: true });
  const tempFile = `${storedFile}.tmp`;
  try {
    await fs.promises.writeFile(tempFile, encoded, { mode: 0o600 });
    await fs.promises.rename(tempFile, storedFile);
    const asset = appearanceStore.registerAsset({ id, fileName: path.basename(source) });
    return {
      canceled: false,
      asset: {
        id: asset.id,
        fileName: asset.fileName,
        url: `${APPEARANCE_PROTOCOL}://background/${asset.id}`,
      },
    };
  } catch (error) {
    await fs.promises.rm(tempFile, { force: true }).catch(() => {});
    await fs.promises.rm(storedFile, { force: true }).catch(() => {});
    throw error;
  }
}

async function accentFromArtwork(url) {
  if (!isAllowedArtworkUrl(url)) return "";
  if (artworkAccentCache.has(url)) return artworkAccentCache.get(url);
  if (artworkAccentPending.has(url)) return artworkAccentPending.get(url);
  const pending = (async () => {
    // Only direct image requests to the approved hosts are supported. A
    // redirect must not silently move this native request outside that list.
    const response = await net.fetch(url, { signal: AbortSignal.timeout(8_000), redirect: "error" });
    const bytes = await readArtworkBytes(response);
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error("Artwork could not be decoded.");
    const sample = image.resize({ width: 32, height: 32, quality: "good" }).toBitmap();
    const accent = accentFromBitmap(sample);
    artworkAccentCache.set(url, accent);
    if (artworkAccentCache.size > 80) artworkAccentCache.delete(artworkAccentCache.keys().next().value);
    return accent;
  })();
  artworkAccentPending.set(url, pending);
  try {
    return await pending;
  } finally {
    // Failures must not poison future retries; retain only successful colors.
    artworkAccentPending.delete(url);
  }
}

async function refreshAppearanceAccent() {
  const generation = ++appearanceGeneration;
  const profile = appearanceStore?.activeProfile();
  const fallback = profile?.accent?.fixedColor || "#3CC8D8";
  if (profile?.accent?.mode !== "album" || !playbackState.artwork) {
    resolvedAccent = fallback;
    broadcastAppearance();
    return;
  }
  try {
    const accent = await accentFromArtwork(playbackState.artwork);
    if (generation !== appearanceGeneration) return;
    resolvedAccent = accent || fallback;
  } catch {
    if (generation !== appearanceGeneration) return;
    resolvedAccent = fallback;
  }
  broadcastAppearance();
}

function policyFeature(name) {
  return policy?.feature(name) !== false;
}

function runtimeFeature(name) {
  if (name === "auth" && DESKTOP_BUILD_CHANNEL === "internal") return false;
  if (safeMode && (name === "discord" || name === "updater")) return false;
  return policyFeature(name);
}

function effectiveCapabilities() {
  return DESKTOP_CAPABILITIES.filter((capability) => {
    const feature = CAPABILITY_POLICY[capability];
    return !feature || runtimeFeature(feature);
  });
}

function featureDisabledMessage(feature) {
  if (feature === "auth" && DESKTOP_BUILD_CHANNEL === "internal") {
    return "Browser sign-in is unavailable in internal test builds. Use the installed release for browser sign-in.";
  }
  if (safeMode && (feature === "discord" || feature === "updater")) {
    return "HeyKasa Desktop is running in safe mode after repeated crashes. Nonessential native integrations are temporarily disabled.";
  }
  const snapshot = policy?.snapshot();
  if (snapshot?.maintenance && snapshot.maintenanceMessage) return snapshot.maintenanceMessage;
  const labels = {
    auth: "Desktop sign-in",
    discord: "Discord Rich Presence",
    updater: "Desktop updates",
  };
  return `${labels[feature] || "This desktop feature"} is temporarily disabled.`;
}

function hideMiniPlayer() {
  miniUserHidden = true;
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.hide();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  hideMiniPlayer();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function focusMainWindow() {
  showMainWindow();
}

function canMessageRenderer() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return isTrustedRendererUrl(mainWindow.webContents.getURL(), trustedOrigins);
}

function sendAuthStatus(status) {
  if (canMessageRenderer()) mainWindow.webContents.send("heykasa:auth:status-changed", status);
}

function setAuthStatus(state, detail = "") {
  authStatus = {
    state,
    detail: typeof detail === "string" ? detail.slice(0, 240) : "",
  };
  logger?.info("auth_status", { state: authStatus.state });
  sendAuthStatus({ ...authStatus });
  return { ...authStatus };
}

async function startDesktopAuth() {
  if (!runtimeFeature("auth")) return setAuthStatus("disabled", featureDisabledMessage("auth"));
  const attempt = createDesktopAuthAttempt();
  authAttempt = attempt;
  const authorizeUrl = buildDesktopAuthorizeUrl(appUrl, attempt);
  if (!isSafeDesktopOpenUrl(authorizeUrl, { allowLoopbackHttp: !app.isPackaged })) {
    authAttempt = null;
    return setAuthStatus("error", "Desktop sign-in URL is not allowed.");
  }
  setAuthStatus("waiting", "Complete sign-in in your browser, then return to HeyKasa.");
  try {
    await shell.openExternal(authorizeUrl);
  } catch (error) {
    if (authAttempt !== attempt) return { ...authStatus };
    authAttempt = null;
    return setAuthStatus("error", error instanceof Error ? error.message : "Could not open the sign-in browser.");
  }
  return { ...authStatus };
}

async function exchangeDesktopAuth(value) {
  if (!runtimeFeature("auth")) {
    authAttempt = null;
    setAuthStatus("disabled", featureDisabledMessage("auth"));
    return false;
  }
  const deepLink = parseDesktopAuthDeepLink(value);
  if (!authAttempt) return false;
  if (desktopAuthAttemptExpired(authAttempt)) {
    authAttempt = null;
    setAuthStatus("error", "This desktop sign-in request is invalid or expired. Start sign-in again.");
    return false;
  }
  // Browser tabs and OS protocol delivery may return an older or duplicate
  // callback. Reject it without retiring the current, still-valid attempt.
  if (!deepLink || !isMatchingDesktopAuthState(authAttempt, deepLink.state)) return false;

  const attempt = authAttempt;
  if (attempt.exchangeStarted) return false;
  attempt.exchangeStarted = true;
  setAuthStatus("exchanging", "Finishing desktop sign-in…");
  try {
    const response = await net.fetch(new URL("/api/desktop/auth/exchange", appUrl).href, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Cache-Control": "no-store",
      },
      body: JSON.stringify({
        code: deepLink.code,
        state: deepLink.state,
        verifier: attempt.verifier,
      }),
    });
    const payload = await response.json().catch(() => null);
    // A new sign-in or policy revocation retires the outstanding exchange.
    // Never install its session or replace the newer attempt's status.
    if (authAttempt !== attempt || !runtimeFeature("auth")) return false;
    if (!response.ok) {
      throw new Error(payload?.error || `Desktop sign-in failed with status ${response.status}.`);
    }
    const exchange = normalizeDesktopSessionExchange(payload);
    if (!exchange) throw new Error("Desktop sign-in returned an invalid session.");

    const ses = desktopSession();
    const origin = new URL(appUrl).origin;
    const secure = origin.startsWith("https://");
    await ses.cookies.set({
      url: `${origin}/`,
      name: exchange.cookieName,
      value: exchange.sessionToken,
      httpOnly: true,
      secure,
      sameSite: "lax",
      expirationDate: exchange.expiresAt,
    });
    if (authAttempt !== attempt || !runtimeFeature("auth")) return false;
    const otherCookie = exchange.cookieName === "__Secure-next-auth.session-token"
      ? "next-auth.session-token"
      : "__Secure-next-auth.session-token";
    await ses.cookies.remove(`${origin}/`, otherCookie).catch(() => {});
    if (authAttempt !== attempt || !runtimeFeature("auth")) return false;

    authAttempt = null;
    setAuthStatus("authenticated", "Desktop sign-in completed.");
    if (mainWindow && !mainWindow.isDestroyed()) {
      // Authentication is complete once the session is installed. A renderer
      // outage needs the normal Retry screen, not a false sign-in failure.
      await loadApplication(mainWindow);
    }
    focusMainWindow();
    return true;
  } catch (error) {
    if (authAttempt !== attempt) return false;
    authAttempt = null;
    logger?.error("auth_exchange_failed", { error: error instanceof Error ? error.message : "unknown" });
    setAuthStatus("error", error instanceof Error ? error.message : "Desktop sign-in could not be completed.");
    focusMainWindow();
    return false;
  }
}

async function handleDeepLink(value) {
  if (!isSafeHeyKasaDeepLink(value)) return false;
  const url = new URL(value);
  if (url.hostname === "auth") await exchangeDesktopAuth(value);
  else focusMainWindow();
  return true;
}

function registerProtocol() {
  // Running an unpacked QA build must not take login callbacks from the
  // installed release. Internal builds are not a public authentication target.
  if (DESKTOP_BUILD_CHANNEL === "internal") return;
  // `npm start` would point heykasa:// at the dev Electron and steal the installed app's logins.
  if (!app.isPackaged && process.env.HEYKASA_REGISTER_PROTOCOL !== "1") return;
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

function registerSingleInstance() {
  const lock = app.requestSingleInstanceLock();
  if (!lock) {
    app.quit();
    return false;
  }
  app.on("second-instance", (_event, argv) => {
    const deepLink = argv.find((value) => String(value || "").startsWith(`${PROTOCOL}://`));
    if (deepLink) void handleDeepLink(deepLink);
    focusMainWindow();
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    void handleDeepLink(url);
  });
  return true;
}

function configureSession(ses) {
  configureSessionPermissions(ses, trustedOrigins);
}

async function clearDesktopWebCaches(ses) {
  const origin = new URL(appUrl).origin;
  const results = await Promise.allSettled([
    ses.clearCache(),
    ses.clearStorageData({
      origin,
      storages: ["serviceworkers", "cachestorage"],
    }),
  ]);
  return results.every((result) => result.status === "fulfilled");
}

async function resetDesktopWebCachesIfNeeded(ses) {
  if (!store) return false;
  if (!shouldResetRendererCache({
    storedSchema: store.get("rendererCacheSchema"),
    currentSchema: DESKTOP_RENDERER_CACHE_SCHEMA,
  })) {
    return false;
  }

  const cleared = await clearDesktopWebCaches(ses);
  if (cleared) {
    store.set("rendererCacheSchema", DESKTOP_RENDERER_CACHE_SCHEMA);
    logger?.info("renderer_cache_reset", { schema: DESKTOP_RENDERER_CACHE_SCHEMA });
  } else {
    logger?.warn("renderer_cache_reset_failed", { schema: DESKTOP_RENDERER_CACHE_SCHEMA });
  }
  return cleared;
}

function navigationUrl(event, deprecatedUrl) {
  return String(event?.url || deprecatedUrl || "");
}

function isMainFrameNavigation(event, deprecatedIsMainFrame) {
  if (typeof event?.isMainFrame === "boolean") return event.isMainFrame;
  if (typeof deprecatedIsMainFrame === "boolean") return deprecatedIsMainFrame;
  return true;
}

function denyGuestContents(contents) {
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}

function installPopupGuard(contents, { allowTrustedInApp = false } = {}) {
  contents.setWindowOpenHandler(({ url }) => {
    if (allowTrustedInApp && isTrustedRendererUrl(url, trustedOrigins) && mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadURL(url);
      return { action: "deny" };
    }
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function guardRendererNavigation(event, deprecatedUrl, deprecatedIsMainFrame, window) {
  const url = navigationUrl(event, deprecatedUrl);
  const isMainFrame = isMainFrameNavigation(event, deprecatedIsMainFrame);
  // offline.html's Retry hard-codes production; load the configured app URL (loopback in dev) instead.
  if (isMainFrame && window && !window.isDestroyed() && window.webContents.getURL() === localPageUrl("offline.html")) {
    event.preventDefault();
    void loadApplication(window);
    return;
  }
  if (shouldAllowRendererNavigation(url, trustedOrigins, { isMainFrame })) return;
  event.preventDefault();
  if (isSafeExternalUrl(url)) void shell.openExternal(url);
}

function installNavigationGuards(window) {
  const contents = window.webContents;
  denyGuestContents(contents);
  installPopupGuard(contents, { allowTrustedInApp: true });
  const guard = (event, url, isMainFrame) => guardRendererNavigation(event, url, isMainFrame, window);
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
}

// While the offline screen is up, retry the web app on its own (5s, 10s, 20s,
// 40s, then every 60s) so a brief outage at launch or after an update restart
// recovers without the user pressing Retry.
function scheduleOfflineRetry(window) {
  const state = offlineRetries.get(window) || { attempt: 0, timer: null };
  if (state.timer) return;
  const delay = Math.min(60_000, 5_000 * 2 ** state.attempt);
  state.attempt += 1;
  state.timer = setTimeout(() => {
    state.timer = null;
    if (window.isDestroyed() || quitting || !offlineWindows.has(window)) return;
    offlineWindows.delete(window);
    void loadApplication(window);
  }, delay);
  state.timer.unref?.();
  offlineRetries.set(window, state);
}

async function showOfflineScreen(window) {
  if (!window || window.isDestroyed()) return;
  // A failure while loading the fallback must not recursively load it again.
  // A successful remote navigation below permits recovery on a later outage.
  if (offlineLoading.has(window)) return;
  if (offlineWindows.has(window) && window.webContents.getURL() === localPageUrl("offline.html")) return;
  offlineWindows.add(window);
  offlineLoading.add(window);
  scheduleOfflineRetry(window);
  try {
    await window.loadURL(localPageUrl("offline.html"));
  } catch {
    logger?.error("offline_screen_failed");
  } finally {
    offlineLoading.delete(window);
  }
}

async function loadApplication(window) {
  // A load that hangs (slow server, stuck connection) never fails, so the window stayed
  // blank. After this long, show the offline screen, which keeps retrying on its own.
  const APP_LOAD_TIMEOUT_MS = 20_000;
  const watchdog = globalThis.setTimeout?.(() => {
    if (window.isDestroyed() || !window.webContents.isLoading()) return;
    logger?.warn("renderer_load_timeout", { timeoutMs: APP_LOAD_TIMEOUT_MS });
    window.webContents.stop();
    void showOfflineScreen(window);
  }, APP_LOAD_TIMEOUT_MS);
  watchdog?.unref?.();
  try {
    await window.loadURL(appUrl, { extraHeaders: "Cache-Control: no-cache\n" });
  } catch (error) {
    logger?.warn("renderer_load_failed", { error: error instanceof Error ? error.message : "unknown" });
    await showOfflineScreen(window);
  } finally {
    globalThis.clearTimeout?.(watchdog);
  }
}

async function enterSafeMode() {
  if (safeMode) return;
  safeMode = true;
  logger?.warn("safe_mode_entered", {
    crashStreak: store?.get("crashStreak") || 0,
    rendererCrashCount: store?.get("rendererCrashCount") || 0,
  });
  updateTrayMenu();
  await discord.clearActivity().catch(() => {});
  discord.disconnect();
  updater?.dispose();
}

async function createMainWindow() {
  const ses = desktopSession();
  configureSession(ses);
  installLocalPages(ses);
  installAppearanceProtocol(ses);
  await resetDesktopWebCachesIfNeeded(ses);

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 520,
    show: false,
    backgroundColor: "#0C1C38",
    title: PRODUCT_NAME,
    icon: resourceIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      partition: DESKTOP_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !app.isPackaged,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });

  installNavigationGuards(window);
  window.webContents.on("did-finish-load", () => {
    if (!isTrustedRendererUrl(window.webContents.getURL(), trustedOrigins)) return;
    offlineWindows.delete(window);
    const retry = offlineRetries.get(window);
    if (retry?.timer) clearTimeout(retry.timer);
    offlineRetries.delete(window);
  });
  // A new main-frame document no longer owns the previous track. Same-document
  // navigation does not emit this event and can keep playing uninterrupted.
  window.webContents.on("did-navigate", () => {
    if (window !== mainWindow || quitting || !playbackState.hasTrack) return;
    playbackState = sanitizePlaybackState(null);
    broadcastPlayback();
    syncMediaKeys();
  });

  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => {
    if (quitting || store?.get("closeToTray") === false) {
      if (miniWindow && !miniWindow.isDestroyed()) miniWindow.destroy();
      miniWindow = null;
      return;
    }
    event.preventDefault();
    window.hide();
  });
  window.webContents.on("did-fail-load", (_event, errorCode, description, _validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    logger?.warn("renderer_navigation_failed", { errorCode, description });
    void showOfflineScreen(window);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    if (window !== mainWindow || quitting) return;
    playbackState = sanitizePlaybackState(null);
    broadcastPlayback();
    syncMediaKeys();
    console.error(JSON.stringify({
      level: "error",
      event: "renderer_crash",
      reason: details?.reason || "unknown",
      exitCode: details?.exitCode,
    }));
    logger?.error("renderer_crash", {
      reason: details?.reason || "unknown",
      exitCode: details?.exitCode,
    });
    const crashState = store?.recordRendererCrash();
    if (crashState?.safeMode) void enterSafeMode();
    void showOfflineScreen(window);
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  mainWindow = window;
  await loadApplication(window);
  return window;
}

function sendPlaybackCommand(command) {
  if (!isPlaybackCommand(command) || !canMessageRenderer()) return false;
  mainWindow.webContents.send("heykasa:playback:command", command);
  return true;
}

// The song plays inside YouTube's embedded frame, and Chromium hands keyboard media keys to
// that frame, so they controlled the video instead of the HeyKasa queue. Take the keys here.
// shortcut: other apps don't get media keys while HeyKasa has a song loaded; move to a
// frame-level media session if that becomes a problem.
const MEDIA_KEYS = { MediaPlayPause: "play-pause", MediaNextTrack: "skip", MediaPreviousTrack: "prev" };
// The keys we hold. Another app may hold one when the first song starts, so each sync while a
// song is loaded retries the missing ones (register() just returns false while it is taken).
const heldMediaKeys = new Set();
function syncMediaKeys() {
  if (playbackState.hasTrack !== true) {
    for (const key of heldMediaKeys) globalShortcut.unregister(key);
    heldMediaKeys.clear();
    return;
  }
  for (const [key, command] of Object.entries(MEDIA_KEYS)) {
    if (!heldMediaKeys.has(key) && globalShortcut.register(key, () => sendPlaybackCommand(command))) heldMediaKeys.add(key);
  }
}

function broadcastPlayback() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(
      playbackState.hasTrack
        ? `${[playbackState.title, playbackState.artist].filter(Boolean).join(" — ") || PRODUCT_NAME} · HeyKasa`
        : PRODUCT_NAME,
    );
  }
  if (tray && !tray.isDestroyed()) {
    tray.setToolTip(
      playbackState.hasTrack
        ? `${playbackState.playing ? "Playing" : "Paused"} · ${[playbackState.title, playbackState.artist].filter(Boolean).join(" — ") || PRODUCT_NAME}`
        : PRODUCT_NAME,
    );
  }
  updateTrayMenu();
  updateThumbar();
  if (miniWindow && !miniWindow.isDestroyed()) {
    if (!playbackState.hasTrack && !miniUserHidden) hideMiniPlayer();
    miniWindow.webContents.send("heykasa:playback:state", playbackState);
  }
  // The mini player is opt-in. Starting playback must not create another
  // always-on-top HeyKasa window over the main application.
  void refreshAppearanceAccent();
}

function positionMiniPlayer() {
  if (!miniWindow || miniWindow.isDestroyed()) return;
  const bounds = miniWindow.getBounds();
  const { width, height } = bounds;
  const trayBounds = tray && !tray.isDestroyed() ? tray.getBounds() : null;
  const anchor = miniUserPlaced ? bounds : trayBounds && trayBounds.width > 0 && trayBounds.height > 0
    ? trayBounds : { ...screen.getCursorScreenPoint(), width: 0, height: 0 };
  const { workArea } = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x + anchor.width / 2),
    y: Math.round(anchor.y + anchor.height / 2),
  });
  // Electron bounds are already device-independent coordinates. Keep negative
  // monitor origins and exclude taskbars instead of clamping to the primary.
  // A window the user docked flush to an edge stays flush; by the tray it keeps 8px of air.
  const inset = miniUserPlaced ? 0 : 8;
  const insetX = Math.min(inset, Math.max(0, (workArea.width - width) / 2));
  const insetY = Math.min(inset, Math.max(0, (workArea.height - height) / 2));
  const minX = workArea.x + insetX, minY = workArea.y + insetY;
  const maxX = Math.max(minX, workArea.x + workArea.width - width - insetX);
  const maxY = Math.max(minY, workArea.y + workArea.height - height - insetY);
  // Next to the tray icon, or where the user left it; either way pulled back inside the screen.
  const x = miniUserPlaced ? bounds.x : anchor.x + anchor.width - width;
  const above = anchor.y - height - 8;
  const y = miniUserPlaced ? bounds.y : above >= minY ? above : anchor.y + anchor.height + 8;
  miniWindow.setPosition(Math.round(Math.min(maxX, Math.max(minX, x))), Math.round(Math.min(maxY, Math.max(minY, y))));
}

function showMiniPlayerIfReady(window) {
  if (window !== miniWindow || window.isDestroyed() || !miniReady || !miniRendered) return;
  clearTimeout(miniReadyTimer);
  miniReadyTimer = null;
  if (miniUserHidden || !playbackState.hasTrack) return;
  positionMiniPlayer();
  window.webContents.send("heykasa:playback:state", playbackState);
  window.show();
}

function markMiniPlayerRendered(event) {
  const window = miniWindow;
  if (!window || window.isDestroyed() || event?.sender !== window.webContents
    || event?.senderFrame !== window.webContents.mainFrame) return false;
  miniRendered = true;
  showMiniPlayerIfReady(window);
  return true;
}

function createMiniPlayer() {
  if (miniWindow && !miniWindow.isDestroyed()) return miniWindow;
  const miniSession = session.fromPartition(MINI_PARTITION);
  installLocalPages(miniSession);
  installAppearanceProtocol(miniSession);
  miniReady = false;
  miniRendered = false;
  miniUserHidden = true;
  const window = new BrowserWindow({
    // miniPlayer.html: a square cover as tall as the window, then title, controls and time.
    width: 380,
    height: 104,
    icon: resourceIconPath(),
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    backgroundColor: "#0C1C38",
    webPreferences: {
      preload: path.join(__dirname, "miniPreload.cjs"),
      partition: MINI_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      navigateOnDragDrop: false,
      devTools: !app.isPackaged,
    },
  });
  miniWindow = window;
  denyGuestContents(window.webContents);
  installPopupGuard(window.webContents);
  window.setMenu(null);
  window.setAlwaysOnTop(true, "floating");
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.on("closed", () => {
    if (miniWindow !== window) return;
    miniWindow = null;
    miniReady = false;
    miniRendered = false;
    clearTimeout(miniReadyTimer);
    miniReadyTimer = null;
    miniUserHidden = true;
    miniUserPlaced = false;
  });
  // Emitted only for a move by hand (Windows, macOS), not for positionMiniPlayer's own.
  window.on("will-move", () => { if (miniWindow === window) miniUserPlaced = true; });
  // The page is one drag region, which Windows treats as a title bar: no Move/Close menu on right-click.
  window.on("system-context-menu", (event) => event.preventDefault());
  window.once("ready-to-show", () => {
    if (miniWindow !== window || window.isDestroyed()) return;
    miniReady = true;
    showMiniPlayerIfReady(window);
  });
  window.webContents.on("did-finish-load", () => {
    if (miniWindow !== window || window.isDestroyed()) return;
    window.webContents.send("heykasa:playback:state", playbackState);
    const appearance = resolvedAppearance();
    if (appearance) window.webContents.send("heykasa:appearance:changed", appearance);
  });
  const onFailure = (error) => {
    if (miniWindow !== window || window.isDestroyed()) return;
    logger?.warn("mini_player_load_failed", { error: error instanceof Error ? error.message : "unknown" });
    const requested = !miniUserHidden;
    hideMiniPlayer();
    window.destroy();
    if (requested) dialog.showErrorBox("Mini player unavailable", "The mini player could not load. You can continue listening in the main HeyKasa window. Restart HeyKasa to try again.");
  };
  window.webContents.on("render-process-gone", (_event, details) => onFailure(new Error(details.reason || "renderer exited")));
  miniReadyTimer = setTimeout(() => onFailure(new Error("Controller rendering timed out")), 10000);
  void window.loadURL(localPageUrl("miniPlayer.html")).catch(onFailure);
  return window;
}

function toggleMiniPlayer() {
  if (!playbackState.hasTrack) return;
  const window = createMiniPlayer();
  if (window.isVisible() || !miniUserHidden) {
    hideMiniPlayer();
    return;
  }
  miniUserHidden = false;
  showMiniPlayerIfReady(window);
}

function thumbarIcon(kind) {
  const files = {
    previous: "previous.png",
    play: "play.png",
    pause: "pause.png",
    next: "next.png",
  };
  // NativeImage supports PNG, not SVG; @2x companions retain high-DPI detail.
  return nativeImage.createFromPath(path.join(__dirname, "icons", "thumbar", files[kind] || files.play));
}

function updateThumbar() {
  if (!mainWindow || mainWindow.isDestroyed() || process.platform !== "win32") return;
  mainWindow.setThumbarButtons([
    {
      tooltip: "Previous",
      icon: thumbarIcon("previous"),
      flags: playbackState.canPrev ? [] : ["disabled"],
      click: () => sendPlaybackCommand("prev"),
    },
    {
      tooltip: playbackState.playing ? "Pause" : "Play",
      icon: thumbarIcon(playbackState.playing ? "pause" : "play"),
      flags: playbackState.canPlay ? [] : ["disabled"],
      click: () => sendPlaybackCommand("play-pause"),
    },
    {
      tooltip: "Next",
      icon: thumbarIcon("next"),
      flags: playbackState.canSkip ? [] : ["disabled"],
      click: () => sendPlaybackCommand("skip"),
    },
  ]);
}

function assertMiniOrTrustedIpcEvent(event) {
  if (miniWindow && !miniWindow.isDestroyed() && event?.sender === miniWindow.webContents) {
    return;
  }
  assertTrustedIpcEvent(event, trustedOrigins);
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      // Windows menus read "&" as an accelerator marker ("Simon & Garfunkel" would lose it); "&&" is a literal one.
      label: playbackState.hasTrack
        ? `${playbackState.playing ? "Playing" : "Paused"} · ${[playbackState.title, playbackState.artist].filter(Boolean).join(" — ").replace(/&/g, "&&") || "Now playing"}`
        : "Nothing playing",
      enabled: false,
    },
    {
      label: "Previous",
      enabled: playbackState.canPrev,
      click: () => sendPlaybackCommand("prev"),
    },
    {
      label: playbackState.playing ? "Pause" : "Play",
      enabled: playbackState.canPlay,
      click: () => sendPlaybackCommand("play-pause"),
    },
    {
      label: "Skip",
      enabled: playbackState.canSkip,
      click: () => sendPlaybackCommand("skip"),
    },
    { type: "separator" },
    {
      label: "Open HeyKasa",
      click: () => focusMainWindow(),
    },
    {
      label: miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()
        ? "Hide mini player"
        : "Show mini player",
      enabled: playbackState.hasTrack,
      click: () => toggleMiniPlayer(),
    },
    {
      label: "Check for updates",
      enabled: runtimeFeature("updater"),
      click: () => void updater?.checkNow({ manual: true }),
    },
    { type: "separator" },
    {
      label: "Quit HeyKasa",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]));
}

function createTray() {
  if (tray && !tray.isDestroyed()) return tray;
  tray = new Tray(resourceIconPath());
  tray.setToolTip(PRODUCT_NAME);
  updateTrayMenu();
  tray.on("click", () => focusMainWindow());
  return tray;
}

function desktopPreferences() {
  return {
    autoUpdate: store?.get("autoUpdate") !== false,
    closeToTray: store?.get("closeToTray") !== false,
    updateChannel: preferredUpdateChannel(store?.get("updateChannel"), { isPackaged: app.isPackaged, buildChannel: DESKTOP_BUILD_CHANNEL }),
  };
}

function setDesktopPreference(key, value) {
  if (!store) throw new Error("Desktop preferences are not ready yet.");
  if (key === "autoUpdate" || key === "closeToTray") {
    store.set(key, value === true);
  } else if (key === "updateChannel") {
    const channel = rendererSelectableUpdateChannel(value, { isPackaged: app.isPackaged, buildChannel: DESKTOP_BUILD_CHANNEL });
    if (!channel) throw new Error("Unsupported desktop update channel.");
    store.set(key, channel);
    store.set("updateChannelChosen", true);
  } else {
    throw new Error("Unsupported desktop preference.");
  }

  logger?.info("desktop_preference_changed", { key });
  if (key === "autoUpdate" || key === "updateChannel") updater?.preferencesChanged();
  return desktopPreferences();
}

function currentUpdateStatus() {
  return runtimeFeature("updater")
    ? updater?.getStatus() || { state: "idle" }
    : { state: "disabled", detail: featureDisabledMessage("updater") };
}

function showNativeUpdateNotification(status) {
  if (status?.state !== "ready" || process.platform !== "win32" || !Notification.isSupported()) return;
  const version = String(status.version || "").trim();
  const key = version || "ready";
  if (lastNativeUpdateNotificationVersion === key) return;
  lastNativeUpdateNotificationVersion = key;

  try {
    const notification = new Notification({
      title: version ? `HeyKasa Desktop ${version} is ready` : "HeyKasa Desktop update is ready",
      body: "The update finished downloading. Open HeyKasa to restart and install it.",
      icon: resourceIconPath(),
      silent: false,
    });
    notification.on("click", () => {
      if (quitting) return;
      showMainWindow();
      // The downloaded version or policy may have changed since this OS notice.
      if (canMessageRenderer()) mainWindow.webContents.send("heykasa:updates:status-changed", currentUpdateStatus());
    });
    notification.show();
  } catch (error) {
    logger?.warn("native_update_notification_failed", {
      error: error instanceof Error ? error.message : "unknown",
    });
  }
}

function sendUpdateStatus() {
  if (quitting) return;
  const status = currentUpdateStatus();
  if (["checking", "available", "ready", "up-to-date", "error", "disabled"].includes(status?.state)) {
    logger?.info("update_status", {
      state: status.state,
      version: status.version || "",
    });
  }
  showNativeUpdateNotification(status);
  if (canMessageRenderer()) mainWindow.webContents.send("heykasa:updates:status-changed", status);
}

async function applyPolicy(snapshot) {
  if (quitting) return;
  logger?.info("desktop_policy", {
    maintenance: snapshot?.maintenance === true,
    auth: snapshot?.features?.auth !== false,
    discord: snapshot?.features?.discord !== false,
    updater: snapshot?.features?.updater !== false,
  });
  updateTrayMenu();
  if (snapshot?.maintenance || snapshot?.features?.auth === false) {
    authAttempt = null;
    setAuthStatus("disabled", featureDisabledMessage("auth"));
  } else if (authStatus.state === "disabled") {
    setAuthStatus("idle", "");
  }

  if (!runtimeFeature("updater")) {
    updater?.dispose();
  } else if (updater) {
    updater.start();
  }
  sendUpdateStatus();

  if (!runtimeFeature("discord")) {
    await discord.clearActivity().catch(() => {});
    discord.disconnect();
  }
}

function requireRuntimeFeature(feature) {
  if (!runtimeFeature(feature)) throw new Error(featureDisabledMessage(feature));
}

function secureHandle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    assertTrustedIpcEvent(event, trustedOrigins);
    try {
      return await handler(...args);
    } catch (error) {
      logger?.error("native_ipc_failed", {
        channel,
        error: error instanceof Error ? error.message : "unknown",
      });
      throw error;
    }
  });
}

function registerIpcHandlers() {
  discord.onJoin((secret) => {
    const code = String(secret || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (code.length !== 6) return;
    if (canMessageRenderer()) mainWindow.webContents.send("heykasa:discord:join", code);
    showMainWindow();
  });

  secureHandle("heykasa:get-info", () => ({
    productName: PRODUCT_NAME,
    desktopVersion: app.getVersion(),
    buildChannel: DESKTOP_BUILD_CHANNEL,
    apiVersion: DESKTOP_API_VERSION,
    capabilities: effectiveCapabilities(),
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    safeMode,
    policy: policy?.snapshot() || null,
  }));

  secureHandle("heykasa:auth:start", () => startDesktopAuth());
  secureHandle("heykasa:auth:status", () => ({ ...authStatus }));

  secureHandle("heykasa:discord:set-activity", async (activity) => {
    requireRuntimeFeature("discord");
    await discord.setActivity(activity);
    return { connected: discord.connected };
  });
  secureHandle("heykasa:discord:clear", async () => {
    if (!runtimeFeature("discord")) return { connected: false };
    await discord.clearActivity();
    return { connected: discord.connected };
  });
  secureHandle("heykasa:discord:disconnect", async () => {
    await discord.clearActivity().catch(() => {});
    discord.disconnect();
    return { connected: false };
  });
  secureHandle("heykasa:discord:status", () => ({
    connected: runtimeFeature("discord") && discord.connected,
    previouslyConnected: discord.everConnected,
    enabled: runtimeFeature("discord"),
  }));

  secureHandle("heykasa:playback:report", (state) => {
    const previous = playbackState;
    // The page sends the cover only when it changes (desktopProgress.mjs): keep the last one otherwise.
    const keepArtwork = state && typeof state === "object" && !Object.hasOwn(state, "artwork");
    playbackState = sanitizePlaybackState(keepArtwork ? { ...state, artwork: previous.artwork } : state);
    if (onlyProgressChanged(previous, playbackState)) {
      // Once a second while playing: only the mini player's progress line needs it, without the cover.
      if (miniWindow && !miniWindow.isDestroyed()) {
        const { position, duration } = playbackState;
        miniWindow.webContents.send("heykasa:mini:progress", { position, duration });
      }
      return true;
    }
    broadcastPlayback();
    syncMediaKeys();
    return true;
  });
  ipcMain.handle("heykasa:mini:state", (event) => {
    assertMiniOrTrustedIpcEvent(event);
    return playbackState;
  });
  ipcMain.handle("heykasa:mini:ready", (event) => markMiniPlayerRendered(event));
  ipcMain.handle("heykasa:mini:command", (event, command) => {
    assertMiniOrTrustedIpcEvent(event);
    if (!isPlaybackCommand(command)) return { ok: false };
    return { ok: sendPlaybackCommand(command) };
  });
  ipcMain.handle("heykasa:mini:open", (event) => {
    assertMiniOrTrustedIpcEvent(event);
    showMainWindow();
    return { ok: true };
  });
  ipcMain.handle("heykasa:mini:hide", (event) => {
    assertMiniOrTrustedIpcEvent(event);
    miniUserHidden = true;
    hideMiniPlayer();
    return { ok: true };
  });
  ipcMain.handle("heykasa:mini:appearance", (event) => {
    assertMiniOrTrustedIpcEvent(event);
    return resolvedAppearance();
  });

  secureHandle("heykasa:updates:status", currentUpdateStatus);
  secureHandle("heykasa:updates:check", async () => {
    requireRuntimeFeature("updater");
    if (!updater) return { state: "disabled" };
    await updater.checkNow({ manual: true });
    return currentUpdateStatus();
  });
  secureHandle("heykasa:updates:install", async () => {
    requireRuntimeFeature("updater");
    await updater?.installReadyUpdate();
    return { ok: true };
  });

  secureHandle("heykasa:startup:get", () => ({
    enabled: app.getLoginItemSettings().openAtLogin === true,
  }));
  secureHandle("heykasa:startup:set", (enabled) => {
    const next = enabled === true;
    app.setLoginItemSettings({ openAtLogin: next, openAsHidden: false });
    store.set("autoLaunch", next);
    logger?.info("auto_launch_changed", { enabled: next });
    return { enabled: app.getLoginItemSettings().openAtLogin === true };
  });

  secureHandle("heykasa:preferences:get", () => desktopPreferences());
  secureHandle("heykasa:preferences:set", (key, value) => setDesktopPreference(key, value));
  secureHandle("heykasa:appearance:get", () => resolvedAppearance());
  secureHandle("heykasa:appearance:import-background", () => chooseBackgroundFile());
  secureHandle("heykasa:appearance:discard-background", (assetId) => ({
    discarded: appearanceStore.discardAsset(assetId),
  }));
  secureHandle("heykasa:appearance:save-profile", async (profile) => {
    appearanceStore.saveProfile(profile);
    await refreshAppearanceAccent();
    return resolvedAppearance();
  });
  secureHandle("heykasa:appearance:activate", async (profileId) => {
    appearanceStore.activate(profileId);
    await refreshAppearanceAccent();
    return resolvedAppearance();
  });
  secureHandle("heykasa:appearance:duplicate", async (profileId) => {
    appearanceStore.duplicate(profileId);
    await refreshAppearanceAccent();
    return resolvedAppearance();
  });
  secureHandle("heykasa:appearance:delete", async (profileId) => {
    appearanceStore.delete(profileId);
    await refreshAppearanceAccent();
    return resolvedAppearance();
  });
  secureHandle("heykasa:appearance:reset", async () => {
    appearanceStore.reset();
    await refreshAppearanceAccent();
    return resolvedAppearance();
  });
  secureHandle("heykasa:appearance:relink", async (profileId) => {
    const profile = appearanceStore.getAll().profiles.find((item) => item.id === String(profileId || ""));
    if (!profile) throw new Error("Appearance profile not found.");
    const imported = await chooseBackgroundFile();
    if (imported.canceled) return { canceled: true, appearance: resolvedAppearance() };
    appearanceStore.saveProfile({
      ...profile,
      background: {
        ...profile.background,
        assetId: imported.asset.id,
        fileName: imported.asset.fileName,
      },
    });
    await refreshAppearanceAccent();
    return { canceled: false, appearance: resolvedAppearance() };
  });
  secureHandle("heykasa:diagnostics:get", () => ({
    safeMode,
    crashStreak: store?.get("crashStreak") || 0,
    rendererCrashCount: store?.get("rendererCrashCount") || 0,
    policy: policy?.snapshot() || null,
    update: currentUpdateStatus(),
    discord: {
      enabled: runtimeFeature("discord"),
      connected: runtimeFeature("discord") && discord.connected,
      previouslyConnected: discord.everConnected,
    },
    logs: logger?.tail(100) || [],
  }));
  secureHandle("heykasa:diagnostics:clear-logs", () => {
    logger?.clear();
    logger?.info("diagnostic_logs_cleared");
    return { ok: true };
  });
}

async function shutdownNativeIntegrations() {
  policy?.dispose();
  updater?.dispose({ shutdown: true });
  await discord.clearActivity().catch(() => {});
  discord.disconnect();
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.destroy();
  miniWindow = null;
  tray?.destroy();
  tray = null;
}

if (registerSingleInstance()) {
  registerProtocol();
  app.enableSandbox();
  app.on("certificate-error", (_event, _webContents, _url, _error, _certificate, callback) => {
    callback(false);
  });
  app.on("web-contents-created", (_event, contents) => {
    denyGuestContents(contents);
    installPopupGuard(contents);
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId(APP_USER_MODEL_ID);
    configureSession(session.defaultSession);
    const userDataDir = app.getPath("userData");
    store = new NativeStore(userDataDir, { defaultUpdateChannel: DESKTOP_BUILD_CHANNEL });
    const startChannel = storedUpdateChannelOnStart(store.get("updateChannel"), {
      isPackaged: app.isPackaged,
      buildChannel: DESKTOP_BUILD_CHANNEL,
      chosen: store.get("updateChannelChosen") === true,
    });
    if (startChannel !== store.get("updateChannel")) store.set("updateChannel", startChannel);
    appearanceStore = new AppearanceStore(userDataDir);
    resolvedAccent = appearanceStore.activeProfile()?.accent?.fixedColor || "#3CC8D8";
    logger = new NativeLogger(userDataDir);
    const startState = store.recordStart();
    safeMode = startState.safeMode;
    logger.info("desktop_start", {
      version: app.getVersion(),
      packaged: app.isPackaged,
      safeMode,
      crashStreak: startState.crashStreak,
      platform: process.platform,
      arch: process.arch,
    });
    // "Start with Windows" was registered for HayKasa.exe before the rename; move it to this exe.
    if (app.isPackaged && process.platform === "win32") {
      const legacyExe = path.join(path.dirname(process.execPath), "HayKasa.exe");
      if (legacyExe !== process.execPath && app.getLoginItemSettings({ path: legacyExe }).openAtLogin === true) {
        app.setLoginItemSettings({ openAtLogin: true, openAsHidden: false });
        logger.info("auto_launch_migrated");
      }
    }
    const actualAutoLaunch = app.getLoginItemSettings().openAtLogin === true;
    if (store.get("autoLaunch") !== actualAutoLaunch) store.set("autoLaunch", actualAutoLaunch);

    policy = new DesktopPolicy({
      url: new URL("/api/desktop/policy", appUrl).href,
      fetchImpl: (url, options) => net.fetch(url, options),
      onChange: (snapshot) => void applyPolicy(snapshot),
    });
    await policy.refresh();

    updater = new DesktopUpdater({
      app,
      store,
      onStatus: sendUpdateStatus,
      rolloutPercent: () => effectiveUpdateRolloutPercent(policy?.snapshot()),
      fetchImpl: (url, options) => net.fetch(url, options),
    });
    registerIpcHandlers();
    await createMainWindow();
    createTray();
    if (runtimeFeature("updater")) updater.start();
    policy.start();
    startupCompleted = true;
    logger.info("desktop_ready", { safeMode });

    powerMonitor.on("resume", () => {
      logger?.info("system_resume");
      void policy?.refresh();
      if (runtimeFeature("updater") && updater && store.get("autoUpdate") !== false) void updater.checkNow();
      if (authAttempt && desktopAuthAttemptExpired(authAttempt)) {
        authAttempt = null;
        setAuthStatus("idle", "");
      }
    });

    app.on("activate", () => {
      if (!BrowserWindow.getAllWindows().length) void createMainWindow();
      else focusMainWindow();
    });
  }).catch((error) => {
    logger?.error("desktop_start_failed", { error: error instanceof Error ? error.message : "unknown" });
    console.error(`[HeyKasa Desktop] ${error instanceof Error ? error.stack || error.message : error}`);
    app.quit();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    logger?.info("desktop_exit", { clean: startupCompleted });
    if (startupCompleted) store?.recordCleanExit();
    void shutdownNativeIntegrations();
  });
}
