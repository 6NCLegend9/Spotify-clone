# HeyKasa Desktop

HeyKasa Desktop is the hardened Windows/Electron shell for the production HeyKasa web application. The music product remains a Next.js application deployed on Vercel; Electron adds a deliberately narrow native boundary for updates, Discord presence, startup/tray behavior, authentication handoff, appearance settings, and local diagnostics.

## Runtime architecture

```text
HeyKasa Desktop.exe
  ├─ Electron main process
  │   ├─ signed auto-updater
  │   ├─ Discord Desktop IPC
  │   ├─ Windows startup / tray
  │   ├─ media keys, thumbnail toolbar, mini player
  │   ├─ system-browser auth handoff
  │   ├─ runtime policy / kill switches
  │   ├─ crash-loop safe mode
  │   └─ local diagnostics
  │
  ├─ context-isolated preload API
  │
  └─ https://heykasa.vercel.app
      └─ normal HeyKasa Next.js application
```

The desktop bundle does not contain database credentials, GitHub credentials, Windows signing credentials, NextAuth secrets, Google client secrets, or other server-only material.

## Security boundary

Production renderer: `https://heykasa.vercel.app`

Electron enforces:

- `nodeIntegration: false`
- `contextIsolation: true`
- renderer sandbox enabled
- `webSecurity: true`
- permission requests denied by default
- IPC sender-origin verification for privileged requests
- an explicit preload capability surface under `window.heykasaDesktop`
- main-frame navigation restricted to the trusted HeyKasa origin
- external HTTPS pages opened in the system browser
- production devtools disabled
- production Electron fuses that disable `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, and CLI inspector flags
- cookie encryption, embedded ASAR integrity validation, and `onlyLoadAppFromAsar`
- stable `com.heykasa.desktop` Windows app ID and `heykasa://` protocol

The renderer never receives unrestricted filesystem, shell, process, registry, PowerShell, Node.js, or arbitrary IPC access.

## Native API

The current desktop capability contract includes:

- `discordPresenceV1`
- `updaterV1`
- `autoLaunchV1`
- `desktopPreferencesV1`
- `appearanceProfilesV1`
- `trayV1`
- `diagnosticsV1`
- `authV1`

The web app capability-checks the installed shell instead of assuming every native version exposes every feature.

## Mini player

A small always-on-top window (380x104, `src/miniPlayer.html`), opened from the tray menu with **Show mini player** while a song is loaded. It shows the cover, title, artist, position and length, with Previous, Play/Pause and Next.

- Drag it by any empty part. It opens next to the tray icon, and stays where you left it until HeyKasa restarts (if it hangs off the screen it is pulled back on).
- Click the cover to open the main window. The **x** or `Esc` hides it.
- Keys while it has focus: `Space` or `K` play/pause, `Left` previous, `Right` next. A button reached with `Tab` keeps its own `Space` and `Enter`.
- It only sends the three playback commands the main process accepts (`playback.mjs`); the progress line shows the position and cannot be dragged.

## Desktop authentication

Google authentication runs in the system browser rather than an embedded login window.

1. Electron creates a random state and PKCE verifier/challenge.
2. Electron opens `/api/desktop/auth/authorize` in the user's browser.
3. The browser completes normal HeyKasa authentication.
4. The server returns a short-lived one-time `heykasa://auth` grant.
5. Electron verifies state and expiry, then exchanges the code and PKCE verifier over HTTPS.
6. The server atomically consumes the grant and returns the NextAuth session token to the Electron main process.
7. Electron writes the HTTP-only session cookie into the isolated desktop partition and reloads HeyKasa.

The session token does not pass through renderer JavaScript.

## Automatic updates

Web deployments and native desktop releases are intentionally separate.

### Web changes

UI, search, queue, playback, and other web changes deploy through Vercel. The desktop shell loads the production app, so web releases do not require a new Windows installer.

### Native changes

Native Electron changes use a compatibility API backed by public GitHub Releases:

```text
Installed HeyKasa Desktop
        |
        +--> https://heykasa.vercel.app/api/desktop/manifest
        |
        +--> https://heykasa.vercel.app/api/desktop/update/<channel>/latest.yml
        |          |
        |          +--> validated public GitHub Release asset
        |
        +--> electron-updater
                   |
                   +--> Authenticode verification for stable/beta
```

Keeping the Vercel endpoints stable is important: already-installed clients are compiled with those URLs. The server can change the artifact origin to GitHub Releases without requiring old clients to know a new feed URL first.

### Release channels

- **stable** — immutable tag `desktop-vX.Y.Z`, non-prerelease, signed, and published only from `main`.
- **beta** — immutable tag `desktop-beta-vX.Y.Z[-prerelease]`, GitHub prerelease, signed.
- **internal** — immutable tag `desktop-internal-vX.Y.Z[-prerelease]`, GitHub prerelease, unsigned test build.

A valid release bundle must contain all of the following:

```text
latest.yml
HayKasa-Setup-X.Y.Z-x64.exe
HayKasa-Setup-X.Y.Z-x64.exe.blockmap
release-manifest.json
```

Signed stable/beta releases also publish a CycloneDX runtime SBOM.

The compatibility API rejects incomplete bundles rather than falling back to a lone EXE.

### Release-manifest trust

Stable and beta `release-manifest.json` files are HMAC-authenticated by the protected release workflow. The Vercel compatibility API verifies that signature and then verifies that the signed version, channel, installer URL, SHA-512, and size match the selected GitHub Release bundle.

The HMAC does not replace Windows Authenticode. It protects server-side release metadata; the packaged application still keeps `verifyUpdateCodeSignature: true` so Windows installer authenticity remains the final native-code trust boundary.

Internal previews explicitly remain unsigned and are never reported as stable/beta signed releases.

### Updater behavior

The installed application:

- checks the server-owned manifest before calling `electron-updater`
- checks after a randomized startup delay and again every six hours
- rechecks after system resume
- downloads eligible releases automatically
- keeps automatic downgrade disabled
- disables web-installer updates
- installs a downloaded update on full exit or when the user chooses Restart and update
- refuses stable/beta auto-update when the release manifest does not say `signed: true`

The renderer cannot provide an arbitrary executable URL to the native updater.

## Staged rollout

Stable updates support deterministic percentage rollout using a local installation UUID and a stable `0-99` bucket.

`HEYKASA_DESKTOP_UPDATE_ROLLOUT_PERCENT` controls stable eligibility. If it is not configured, production defaults to a staged **25%** rollout rather than silently exposing a new stable release to every installation. Operators can increase or decrease the percentage after observing the rollout. A client outside the current rollout enters the updater `deferred` state and checks again later. Manual checks do not bypass the rollout gate.

## Runtime kill switches

`/api/desktop/policy` can remotely disable native capabilities without shipping another executable.

Supported production controls include:

- `HEYKASA_DESKTOP_ENABLED`
- `HEYKASA_DESKTOP_AUTH_ENABLED`
- `HEYKASA_DESKTOP_DISCORD_ENABLED`
- `HEYKASA_DESKTOP_UPDATER_ENABLED`
- `HEYKASA_DESKTOP_MAINTENANCE_MESSAGE`
- `HEYKASA_DESKTOP_UPDATE_ROLLOUT_PERCENT`

A transient policy fetch failure keeps the last accepted policy instead of silently re-enabling a disabled feature.

## Crash recovery and diagnostics

Desktop settings and JSONL logs are stored under Electron's user-data directory. Repeated startup/renderer crashes can put the next session into safe mode, which keeps the web app and authentication available while disabling nonessential updater/Discord integrations for that run.

Diagnostic logging redacts token-, cookie-, password-, secret-, credential-, PKCE-, authorization-, and auth-code-shaped fields. Diagnostics failures do not terminate playback.

## Development

From the repository root, start the shared Next.js renderer and the Electron shell together:

```powershell
npm install
npm run desktop:install
npm run desktop:dev
```

`desktop:dev` starts the root HeyKasa app on port 3003, waits for it to become ready, launches Electron against that same renderer, and cleans up the paired development processes when the Desktop process exits.

Run these commands from the repository root with Node 22:

| Command | Purpose |
| --- | --- |
| `npm run desktop` | Launch Electron using the production renderer |
| `npm run desktop:dev` | Launch the local renderer and Electron together |
| `npm run desktop:install` | Install locked desktop dependencies |
| `npm run desktop:pack` | Create an unpacked Windows x64 application |
| `npm run desktop:build` | Build the Windows NSIS installer in `desktop/dist/` |

Use Windows for installer builds and packaged runtime verification. The root
`npm run build` builds the Next.js web renderer. Neither build command publishes
an installer or updates installed clients. Signed public updates use the
protected Desktop Release workflow described below.

`desktop/package.json` pins a few indirect build tools under `overrides`, each
because `npm audit` (run by Desktop CI and by every release) flagged the version
electron-builder would otherwise install. One of them, `plist`, is an ES-module-only
release that electron-builder loads with `require()`, so `desktop:pack` and
`desktop:build` need Node 22.12 or newer. `plist` only matters for macOS packaging,
which HeyKasa does not ship; re-test it there before adding a macOS build.

Desktop CI (`.github/workflows/desktop-ci.yml`) runs syntax, contract and audit checks, the mini player tests (`desktop/scripts/check-mini-player.mjs`: what the page shows, its keys and buttons, progress line, local file covers, playback reports), and on Windows the thumbnail toolbar and mini player keyboard checks in Electron. Real media keys, tray clicks, SmartScreen and auto-update of an installed build still need a manual check on a Windows PC.

Advanced/manual fallback:

```powershell
cd desktop
$env:HEYKASA_DESKTOP_URL="http://localhost:3003"
npm start
```

An unpackaged `npm start` does not register the `heykasa://` link handler, so the installed app keeps it. Set `HEYKASA_REGISTER_PROTOCOL=1` to test link handling from a development run.

Local renderer overrides are allowed only in unpackaged development builds and only for `localhost` / `127.0.0.1`. Packaged production builds ignore arbitrary renderer overrides and always use the trusted HeyKasa production origin.

Create an unsigned package for development/CI:

```powershell
npm run pack
```

Build the normal NSIS installer:

```powershell
npm run dist
```

Prepare the full GitHub Release bundle after a build:

```powershell
$env:HEYKASA_DESKTOP_RELEASE_CHANNEL="internal"
$env:HEYKASA_DESKTOP_MINIMUM_VERSION="1.0.0"
npm run prepare-github-release
```

Stable/beta preparation additionally requires `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET`; stable/beta publication also requires a valid Windows signing certificate in the protected workflow.

## CI and release workflow

Desktop releases use the signed GitHub release workflow below. The retired Vercel
Blob publishing scripts and their npm commands are no longer supported.

`.github/workflows/desktop-ci.yml` validates the server/desktop contract, native syntax, runtime dependency audit, and Windows packaging. It uploads unsigned CI artifacts only; it does not publish an end-user update feed.

`.github/workflows/desktop-release.yml` builds internal releases started by `desktop-internal-auto.yml` and manual internal/beta/stable releases. It does not run on pushes to `main`: stable releases need the signing secrets first. After resolving metadata, it checks the protected signing setup before the web or Windows build. Signed releases fail with a blocked-release diagnostic when signing inputs are missing or invalid. No installer is built or published in that case. Internal releases do not require signing secrets or approval of the signing environment.

`.github/workflows/desktop-internal-auto.yml` runs after every successful Desktop CI run of a push to `main` (unit checks, Windows thumbar and end-to-end jobs; a failed or cancelled run publishes nothing). Until a code-signing certificate is configured, it starts this workflow on the `internal` channel with `source_sha` set to the commit Desktop CI tested, so that exact commit becomes a new unsigned internal build. The version is `<desktop/package.json version>-internal.<run number + 10000>`, raised above the newest internal tag; if an internal tag has a higher base version than `desktop/package.json`, the run stops and asks you to bump `desktop/package.json`. Releases are created as drafts and published only after every asset is uploaded.

Once the required signing inputs are present (or an internal release is requested), the workflow:

1. run production web/runtime audits, desktop API tests, typecheck, and Next.js build;
2. reject stable releases that are not dispatched from `main`;
3. validate release-version monotonicity against the current compatibility manifest;
4. build and test the Windows package;
5. verify Authenticode for beta/stable;
6. generate and validate the complete updater bundle;
7. reject an already-existing versioned tag or release before publication;
8. publish that bundle as an immutable public GitHub Release;
9. fetch every required public release asset to verify publication;
10. verify the live HeyKasa manifest, updater metadata route, and stable installer redirect against the published signed manifest.

Stable publication additionally requires an HTTPS release-notes URL. Release-workflow third-party Actions are pinned to reviewed immutable commit SHAs rather than mutable major tags.

Protected `desktop-release` environment secrets required for beta/stable:

- `HEYKASA_WINDOWS_CSC_LINK`
- `HEYKASA_WINDOWS_CSC_PASSWORD`
- `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET`

Vercel Blob is not required for the normal public desktop update path.

## Production configuration

The production Vercel deployment must expose the desktop API routes and share the same `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET` used by the protected signed-release workflow.

Optional operational configuration:

- `HEYKASA_DESKTOP_UPDATE_ROLLOUT_PERCENT`
- the desktop feature/maintenance switches listed above
- `HEYKASA_DESKTOP_MANIFEST_URL` (server-side, on Vercel) as an emergency signed-manifest override. Only `/api/desktop/manifest?channel=stable` reads it, and only an envelope that verifies with `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET` is used. The update feed (`/api/desktop/update/...`) and the download button (`/api/desktop/download`) always use the verified GitHub release, and the desktop app itself has no manifest or feed URL override (unpackaged builds never check for updates).

If no valid signed GitHub stable release is available, the stable manifest stays unpublished instead of inventing or trusting an unsigned update.

## Release invariants

1. Never package server secrets, GitHub write credentials, signing keys, database credentials, auth cookies, or OAuth client secrets into the desktop app.
2. Keep `com.heykasa.desktop`, `heykasa://`, and the Vercel compatibility endpoints stable after public release.
3. Never present unsigned internal builds as signed production releases.
4. Do not publish stable releases from a feature branch.
5. Do not publish a release unless the metadata, installer, blockmap, and release manifest are all present.
6. Never silently replace an immutable versioned beta/stable release.
7. Never auto-downgrade an installed app.
8. Keep Authenticode verification enabled for production updates.
9. A renderer compromise must remain constrained by preload allowlists, IPC sender validation, payload validation, and operational kill switches.
10. A failed updater, policy server, Discord client, or diagnostics path must not stop normal music playback.

## License

The desktop shell uses the repository's [MIT License](../LICENSE). Packaged builds include `licenses/LICENSE` in the application resources. Preserve this file when redistributing the desktop package.

### Website download while there is no signed stable release

`/api/desktop/download` redirects to the newest verified build:

1. the highest-version verified signed stable release (`desktop-v*`);
2. otherwise the highest-version verified unsigned internal release (`fetchLatestDesktopPreview` in `src/utils/desktopManualDownload.mjs`). The website labels it an "Unsigned preview" and does not promise a verified publisher signature;
3. otherwise a 404, or a 503 with `Retry-After` when GitHub could not be asked.

Once `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET` is set, a stable lookup that fails (GitHub error or a release that does not verify) answers 503 instead of falling back to the unsigned build. Without the key no stable release can verify yet, so the unsigned build is served.

"Highest version" is chosen among the newest 100 GitHub releases of the channel, not GitHub's list order. A newer release whose updater assets are missing or still uploading is skipped and the previous verified one is served; a complete release whose manifest, `latest.yml`, hash or size does not match fails closed. There is no legacy installer fallback any more (the old `desktop-latest` asset is never offered), and `/api/desktop/manifest` reports the unsigned build only as `manualDownload` with `published: false` and `signed: false`, so it never becomes the signed stable update.

An installed internal build whose update channel is Stable keeps following internal builds until the stable manifest reports a published, signed release newer than it, then moves to Stable. Choosing "Internal test builds" in Settings keeps it on internal. Installs from before December 2026 that had picked Internal test builds start on Stable once; pick Internal again in Settings to stay on test builds after signed releases ship.

### Source-quality playback

The shared renderer can use the separately hosted `media-service/` for compatible source audio/video. Electron uses the same resolver, queues, restoration, and quality controls as the website; no yt-dlp binary or credentials are exposed to the renderer. This change does not publish a new installer or update feed. Installed clients receive renderer changes after an authorized production deployment, and source playback also requires configured service hosting. See [production configuration](../PRODUCTION.md#yt-dlp-source-playback) and [verification evidence](../docs/superpowers/verification/2026-10-10-ytdlp-playback.md).

### Release configuration check

Run `npm run desktop:release:check` from the repository root before requesting a stable or beta release. It checks for the certificate input (`HEYKASA_WINDOWS_CSC_LINK` or electron-builder's `CSC_LINK`), password (`HEYKASA_WINDOWS_CSC_PASSWORD` or `CSC_KEY_PASSWORD`), and a manifest HMAC key containing at least 32 characters with no leading or trailing whitespace. It prints missing names only, exits nonzero when blocked, and does not validate a certificate or publish anything. Internal builds remain unsigned and do not enable stable updates.

The workflow uses the same strict check for automatic and manual signed releases and again before signing the Windows installer. Its automatic preflight adds `--automatic` only for push events to identify the attempt in its summary. A blocked preflight emits `ready=false`, lists missing or invalid secret names, adds a GitHub error annotation and exits nonzero before the web or Windows build. Configure these secrets in [the protected desktop-release environment](https://github.com/6NCLegend9/Spotify-clone/settings/environments) before retrying:

- `HEYKASA_WINDOWS_CSC_LINK`: a valid code-signing certificate in an electron-builder supported format, such as a base64-encoded PFX. Supply it through GitHub Secrets, never a committed file.
- `HEYKASA_WINDOWS_CSC_PASSWORD`: the certificate password.
- `HEYKASA_DESKTOP_MANIFEST_HMAC_SECRET`: a private manifest signing key, also configured with the **same value** in the production Vercel project. Do not replace an existing production key casually.

If a run fails at `Check signing inputs before building` or `Validate signed release secrets`, the installer has not been built or published. A successful Desktop Package CI run or internal release provides an unsigned artifact, not a signed stable release. Older automatic runs could report success while skipping every build and publication job. After correcting the environment configuration, rerun the entire release workflow or dispatch a stable release from `main`; rerunning failed jobs cannot resume a formerly successful skipped release. Confirm the production manifest reports the intended version with `published: true` and `signed: true`, then verify that version installs over an existing `1.0.0` installation. Automatic versioning, Authenticode verification, immutable versioned tags and production endpoint verification remain required.

Once publication succeeds, verify `/api/desktop/manifest?channel=stable` reports `published: true` and `signed: true`, and `/api/desktop/update/stable/latest.yml` serves the matching version. The existing production verifier performs these checks. A production key change requires an authorized Vercel deployment before it affects clients. The configured rollout percentage still controls which installations receive an automatic update.

An explicit **Check for updates** opts into an active staged rollout; a 0% rollout still pauses optional updates. An installation already on the same or a newer version reports up-to-date instead of a deferred update. Signature, integrity, runtime feature and required-minimum checks remain in force. Bundle preparation validates the exact YAML version, installer path, SHA-512 and size before publication. Native updater fixes require a new Windows installer; a renderer deployment cannot change an existing EXE.

#### Failure observed on October 16, 2026

[Run 38977476332](https://github.com/6NCLegend9/Spotify-clone/actions/runs/38977476332) passed the web/native gate and failed because **all three release secrets were empty** in its signed job. Run 38809286479 failed at the same step. No signed release was published. At investigation time the public stable manifest remained unpublished and the download endpoint offered only the older `desktop-latest` manual installer. Resolving signing configuration is required before a code or workflow update can produce trusted automatic updates.
