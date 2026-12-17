# HeyKasa for iPhone

A SwiftUI client for iOS 17 and later, designed for portrait use. The Xcode project has a shared HeyKasa scheme and no third-party packages. The app connects to the same service as the desktop client.

## Run on a Mac

1. Open `HeyKasa.xcodeproj` in Xcode 16 or newer. Select the **HeyKasa** scheme and a recent iPhone simulator.
2. Press **Run**. Home and Search use the music catalog. For a local-only audio test, use **Create → Import music**, then **Library → On device**.
3. To test on a phone, select your Apple development team in **Signing & Capabilities**. Change `app.heykasa.ios` to an identifier your team controls if needed. Select your phone and press **Run**.

## Include the MongoDB music catalog

For a build with a searchable catalog on the phone, run the following command from the repository root before building. It uses Node's built-in SQLite module, the installed Mongoose dependency and the server's existing MongoDB environment. Use Node 22.13 or later.

```sh
node --env-file=.env ios/export-catalog.mjs
```

The exporter reads public song metadata and curated lists from `catalogSongs` and `catalogLists`. It uses `CATALOG_DB_NAME` when present and otherwise uses `DB_NAME`. It keeps playable MusicBrainz and Wikidata records, resolves alternate video IDs and builds search indexes for songs and artists. It does not read accounts, private lists, or audio files. The generated `HeyKasa/Resources/Catalog/Catalog.sqlite` is ignored by Git. Keep MongoDB credentials and signing keys outside the iOS project.

The app opens this file read-only. Search, artist pages, genre and decade lists work from the snapshot. For guests and offline accounts, Made for you uses likes, recent listening and followed artists. It draws suggestions from the saved catalog and excludes songs already liked or played. Artwork and playback of catalog videos use the internet. Only imported audio plays locally.

To serve current database results, the hosted HeyKasa deployment needs its existing API, MongoDB connection and `CATALOG_SOURCE=database`. The app tries the hosted API on launch, pull-to-refresh and on returning to the foreground after a minute offline or five minutes online. Available live results take precedence. The bundled search index stays at its build date until you export again and install a new build. A build without the file can still use the hosted service and on-device tracks.

## Automatic catalog playback

For each new catalog song or retry, the iPhone checks `/api/media/resolve` with the existing HeyKasa session. Hosted playback requires sign-in and an enabled media service. A live catalog alone does not indicate that streaming is online. The app requests H.264/AAC video and polls pending jobs for a signed MP4 URL. Imported audio always stays local.

Each new catalog entry starts in **Song** mode. Select **Video** to watch or **Song** to return to audio at the current position. When an active video leaves the foreground, HeyKasa tries to continue with native audio. Paused video stays paused. If no native source works, the embedded player requires the foreground.

The phone checks its private cache first, then requests public playback metadata for the selected video ID. It prefers AAC, considers smaller variants for long songs and can try Opus. iOS repackages compatible single-track WebM Opus files into CAF for AVFoundation and verifies playability before use. A transfer must match the advertised byte count, video identity, duration and expected audio format. Only HTTPS media addresses on Google video hosts are accepted, including up to three redirects. Temporary network errors use bounded retries with a 60-second overall download budget. Sign-in requirements, rate limits and protected streams are not retried.

During playback HeyKasa prepares one upcoming song on Wi-Fi or mobile data. Queue edits, shuffle, repeat and skips change the selection. Selecting that song reuses the transfer. No audio or playback URLs are written to the catalog database. The cache holds up to 128 MiB, with a 64 MiB per-file limit. Older files are evicted first and the OS may reclaim space. Private listening skips the device cache and prefetch.

This uses an unofficial player interface that can change or stop working. [YouTube's developer policies](https://developers.google.com/youtube/terms/developer-policies) restrict caching, audio separation and background playback. Private distribution does not waive these restrictions. The downloader skips restricted, encrypted, unavailable and incomplete responses.

If there is no usable local track, HeyKasa checks its hosted service and searches [Audius](https://docs.audius.co/api/) and [Openverse](https://api.openverse.org/v1/) in parallel. Private listening skips the two external searches. These searches use the public title and artist in a separate HTTP client without HeyKasa cookies. Imported audio stays local. The app uses the Openverse API. Openverse does not endorse or certify HeyKasa.

A provider must return a unique match with the same normalized title and artist and a duration within two seconds. The matcher preserves remix and version information, ignores a duplicated artist prefix, and skips missing metadata, clips shorter than 30 seconds and recordings over 30 minutes. Searches have a 3.5 second budget. A match based on metadata cannot establish recording identity with certainty.

A valid hosted stream has priority over external search results. Otherwise the player tries public, streamable Audius tracks followed by qualifying Jamendo recordings found via Openverse. Jamendo links must identify the same track and include CC BY, BY-SA, BY-ND or CC0 license details. The player streams unmodified audio and supports switching to the original video. For Audius and Jamendo, expand **Song credits** in Settings to see the track and any applicable license. Native audio can continue with the screen locked. If sources fail or no provider matches, the original YouTube embed is the final fallback.

Only embedded video uses WebKit. It receives the public video ID and an app-specific HTTPS base URL. Each track makes a fresh source selection. Streaming works without a PC or Tailscale.

The embedded player stays mounted when minimized. The one-row dock is 58 points high and shows the full frame in a 68 × 40 preview. Use the native transport controls for playback. Video taps and the standard embedded controls are disabled. YouTube may still show its own branding and status graphics. The embedded video pauses when the app enters the background. Retry or skip the track if embedding is unavailable.

## System controls

HeyKasa sends artwork, track details, queue position and progress to Now Playing. It registers playback, seeking, skip, shuffle and Like commands. iOS chooses which controls to display on the Lock Screen, in Control Center and on accessories. Imports and hosted streams can continue while locked. Embedded video pauses in the background and can be resumed when HeyKasa is visible again.

## Build on Windows with xtool

The Windows build uses the same Swift sources as Xcode. It was tested with WSL 2, Ubuntu 24.04, Swift 6.4.3, xtool 2.0.0-beta.2 and the iPhoneOS 27.1 SDK. The helper uses the repository's Node 22 and `sharp` dependency. It stages a project under `ios/build` with individual PNGs because this version of xtool lacks a Linux asset catalog compiler.

Run these commands from the repository root in PowerShell. The default WSL distribution for the helper is `HeyKasa-iOS`. Set `HEYKASA_WSL_DISTRO` to target a different configured distribution.

```powershell
wsl.exe -d HeyKasa-iOS -- xtool --version
wsl.exe -d HeyKasa-iOS -- xtool sdk status
node ios/xtool-build.cjs
```

The output is `ios/build/HeyKasa-unsigned.ipa`. It needs a signing identity and a device provisioning profile before it can run on an iPhone. The build step does not log in or register devices.

For development installation, attach the intended iPhone to WSL by USB, unlock it, pair it and follow Apple's Developer Mode prompts. Run `xtool auth login` interactively in the same Linux account, keeping all credentials out of the project and shell history. Confirm that `xtool devices --usb --no-wait` detects the intended phone. From the repository root in PowerShell, use the following command with only that phone attached.

```powershell
wsl.exe -d HeyKasa-iOS --cd (Resolve-Path ./ios/build).Path -- xtool install --usb ./HeyKasa-unsigned.ipa
```

The test package is intended for local device installation. Use the original Xcode project with its asset catalog for distribution builds.

## What runs where

- **SwiftUI** renders Home, Search, Library, Create, sign-in, playlists, the mini player, Now Playing, lyrics and the queue. The interface uses the HeyKasa music mark, navy and teal palette, wave motif, Shippori Mincho B1 and Zen Kaku Gothic New.
- **AVPlayer** plays local imports and hosted MP4 streams. A single player owns the current item, queue, seek position and audio session. Both native layouts use AVPlayerLayer for hosted video. Collapsing keeps the item running and moves the picture into a 58-point row with progress and transport controls. Native controls sit outside the video. Text or logos in the video frames stay visible.
- **Browser links** open Jam rooms, signup, password reset, Friends, Your Year, account settings and policy pages. A browser session may require a separate sign-in. The app does not copy session cookies into the browser or video player.

## Library and accounts

Use **Create → Import music** to copy playable audio from Files. Imported files are shared across listeners on this installation. Removing one deletes the app’s copy. Guest favorites, recent searches and playlists are separate from each signed-in account. Local tracks can be added to on-device playlists. Synced playlists use the service’s YouTube IDs and playlist revision checks.

The sign-in form uses the existing email/password flow. Session cookies are kept in Keychain. Private listening skips new history, recent searches and saved resume positions. It does not hide network requests from the service or video provider.

## Connect to a test service

The default origin is `https://heykasa.vercel.app`. Online discovery, authentication, lyrics and synchronization require a working deployment. A paused deployment will leave local playback available.

For Debug builds, add the environment variable `HEYKASA_API_ORIGIN` under **Product → Scheme → Edit Scheme → Run → Arguments**. Use an HTTPS origin that you operate, or `http://127.0.0.1:3000` for a server running on the simulator’s Mac. Match the backend's NextAuth URL and accepted origin to that address. On a physical phone, loopback points to the phone. Use an HTTPS test deployment there. Release builds ignore the override. Keep database, signing and provider secrets on the server.

## Validation

Run `bash check.sh` from this directory on a Mac with Xcode and an installed iPhone simulator runtime. The script runs the Foundation checks, builds the simulator app, verifies bundled resources, launches a disposable offline simulator, checks the process is still alive and saves `build/Home.png`. The stream checks use simulated server responses for successful delivery, downtime, recovery, timeouts and cancellation. The HeyKasaUITests target checks screen coordinates on the Home filters, featured song, player, account controls, Search and Library tabs. If the exported database is absent, the UI test uses two track records in a disposable copy of the project. The script deletes only the simulator it creates. The repository also includes a macOS workflow in `.github/workflows/ios-ci.yml`.

On Linux or WSL with Swift, pkg-config, SQLite development headers and the exported catalog, run `bash Tests/check-guest.sh` from `ios`. This exercises the guest library in temporary storage with test implementations of playback and network calls. It does not run the iPhone UI.

For the portable tests alone, run the following from this directory.

```sh
swiftc -parse-as-library -swift-version 5 HeyKasa/Core/Models.swift HeyKasa/Core/Queue.swift Tests/CoreChecks.swift -o CoreChecks
./CoreChecks
```

Before distribution, verify the following on Apple hardware and against your deployment.

- Check the playback source in Settings with the media service enabled, during an outage and after it recovers. Pause or skip a pending song and verify that a late response cannot restart it.
- Play, scrub, pause, skip, shuffle and repeat. Move duplicate entries, test the sleep timer, lock the phone, disconnect headphones, interrupt playback and check AirPlay.
- Import audio with and without embedded artwork, force-quit, reopen, and remove the imported copy. Test the smallest supported iPhone size, larger text, Reduce Motion and VoiceOver.
- Log in with a test account. Verify synchronized likes, history, private sessions, playlist edits and sign-out isolation against another client.
- Search songs, artists and playlists. Play a catalog video, collapse it, switch tabs, open the queue and expand it again. Check that the position advances without a restart. Test pause, previous, next and expanding a paused song. Test lyrics, restricted videos, offline retry and recovery when the hosted service comes back.
- Confirm signing, bundle ID, privacy manifest, server data practices, third-party playback behavior, rights and store disclosures for the release configuration.

The font licenses are bundled in `HeyKasa/Resources`. The app icon uses the repository’s existing brand artwork.
