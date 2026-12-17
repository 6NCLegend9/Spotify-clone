# HeyKasa for Android phones

This standalone Android project uses Kotlin, Jetpack Compose, Media3 and the iPhone project's artwork and fonts. Its package ID is `app.heykasa.phone`. It can coexist with the existing website-based Android package. The two apps have separate local libraries and signing identities. Android 8.0 or later is required.

## Build a private APK on Windows

Use PowerShell from the repository root with Java, Python and Android SDK 36 installed. The private release uses the SQLite export described in [the iOS setup](../../ios/README.md).

```powershell
. .\artifacts\dependencies\activate.ps1
.\android\phone\private-build.ps1
```

The script creates an Android FTS4 search index in the ignored build folder. It checks record counts against the iOS export and includes the Android index in the APK. Music streams separately. The script signs the APK with a local key stored in the current Windows profile. Preserve the key and access to the Windows profile for future updates.

The APK and signing material live under `%LOCALAPPDATA%\HeyKasa\Android-Development`. Keep the key and signing material private. The [published Android build](../../docs/phone-downloads.md) includes a snapshot of public song metadata. Check the contents of every future build before publishing.

## Playback

Each new catalog entry starts in **Song** mode. Select **Video** to watch or **Song** to return to audio at the current position. When an active video leaves the foreground, HeyKasa tries to continue with native audio. Paused video stays paused. If no native source works, the embedded player requires the foreground.

The phone checks its private cache first, then requests public playback metadata for the selected video ID. It prefers AAC, considers smaller variants for long songs and can try Opus. Media3 plays AAC and WebM Opus directly. A transfer must match the advertised byte count, video identity, duration and expected audio format. Only HTTPS media addresses on Google video hosts are accepted, including up to three redirects. Temporary network errors use bounded retries with a 60-second overall download budget. Sign-in requirements, rate limits and protected streams are not retried.

During playback HeyKasa prepares one upcoming song on Wi-Fi or mobile data. Queue edits, shuffle, repeat and skips change the selection. Selecting that song reuses the transfer. No audio or playback URLs are written to the catalog database. The cache holds up to 128 MiB, with a 64 MiB per-file limit. Older files are evicted first and the OS may reclaim space. Private listening skips the device cache and prefetch.

This uses an unofficial player interface that can change or stop working. [YouTube's developer policies](https://developers.google.com/youtube/terms/developer-policies) restrict caching, audio separation and background playback. Private distribution does not waive these restrictions. The downloader skips restricted, encrypted, unavailable and incomplete responses.

If there is no usable local track, HeyKasa checks its hosted service and searches [Audius](https://docs.audius.co/api/) and [Openverse](https://api.openverse.org/v1/) in parallel. Private listening skips the two external searches. These searches use the public title and artist in a separate HTTP client without HeyKasa cookies. Imported audio stays local. The app uses the Openverse API. Openverse does not endorse or certify HeyKasa.

A provider must return a unique match with the same normalized title and artist and a duration within two seconds. The matcher preserves remix and version information, ignores a duplicated artist prefix, and skips missing metadata, clips shorter than 30 seconds and recordings over 30 minutes. Searches have a 3.5 second budget. A match based on metadata cannot establish recording identity with certainty.

A valid hosted stream has priority over external search results. Otherwise the player tries public, streamable Audius tracks followed by qualifying Jamendo recordings found via Openverse. Jamendo links must identify the same track and include CC BY, BY-SA, BY-ND or CC0 license details. The player streams unmodified audio and supports switching to the original video. For Audius and Jamendo, expand **Song credits** in Settings to see the track and any applicable license. Native audio can continue with the screen locked. If sources fail or no provider matches, the original YouTube embed is the final fallback.

Streaming works without a PC or Tailscale. Android packages the same [player document](../../ios/HeyKasa/Resources/YouTubePlayer.html) as the iPhone build. Only the video uses a WebView. The queue, controls and library stay in Compose. Imported songs and hosted MP4 streams use Media3.

The dock is one 58 dp row with a 68 × 40 preview. The embedded player stays mounted during minimize and expand. Video taps and the standard embedded controls are disabled. Use the native app controls to play, pause, seek and change tracks. YouTube can still show branding or status graphics. Retry or skip the track if embedding is unavailable. The app pauses the embed in the background.

Android’s media panel follows the active song and shows artwork, progress, play or pause, skip, shuffle and a Liked Songs toggle. The device chooses the layout. Native streams and imports can continue when locked. When no audio source is available, return to the app to resume embedded video.

Sign-in, account sync and lyrics depend on the deployment. Guest playlists, history, follows, likes and imported audio stay on this phone. Use Settings to check the source or refresh the catalog.

## Test on a disposable emulator

Prepare the index with `python android/phone/prepare_catalog.py` after a clean build. The Android tests assume the local export is available and include a Nirvana search. They exercise coordinate taps, tabs, search, playlist changes, video and the compact player. A MediaController test also plays a temporary silent WAV, checks transport and library commands, and backgrounds the activity. The tests do not sign in to a real account.

```powershell
.\android\gradlew.bat -p android/phone connectedDebugAndroidTest
```

Verify actual streaming separately with an online media source. Minimize while playing, open another tab, and expand again. Check that elapsed time continues increasing. Also test automatic video to audio switching, paused video, seek, next, retry, and a locally imported file.
