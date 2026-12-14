# HeyKasa for Android phones

This standalone Android project uses Kotlin, Jetpack Compose, Media3 and the iPhone project's artwork and fonts. Its package ID is `app.heykasa.phone`. It can coexist with the existing website-based Android package. The two apps have separate local libraries and signing identities. Android 8.0 or later is required.

## Build a private APK on Windows

Use PowerShell from the repository root with Java, Python and Android SDK 36 installed. The private release uses the SQLite export described in [the iOS setup](../../ios/README.md).

```powershell
. .\artifacts\dependencies\activate.ps1
.\android\phone\private-build.ps1
```

The script creates an Android FTS4 search index in the ignored build folder. It checks record counts against the iOS export and includes the Android index in the APK. Music streams separately. The script signs the APK with a local key stored in the current Windows profile. Preserve the key and access to the Windows profile for future updates.

The APK and signing material live under `%LOCALAPPDATA%\HeyKasa\Android-Development`. Treat the private APK as personal. It includes the saved catalog metadata. It contains no account credentials.

## Playback

Each new song checks the hosted media service. If it is unavailable or stalls, the phone plays the selected video in the official YouTube embedded player using its own internet connection. Streaming works without a PC or Tailscale. Android packages the same [player document](../../ios/HeyKasa/Resources/YouTubePlayer.html) as the iPhone build. Only the video uses a WebView. The queue, controls and library stay in Compose. Imported songs and hosted MP4 streams use Media3.

The dock is one 58 dp row with a 68 × 40 preview. The embedded player stays mounted during minimize and expand. Video taps and the standard embedded controls are disabled. Use the native app controls to play, pause, seek and change tracks. YouTube can still show branding or status graphics. Use **Open on YouTube** or skip if embedding is unavailable. The app pauses the embed in the background.

Sign-in, account sync and lyrics depend on the deployment. Guest playlists, history, follows, likes and imported audio stay on this phone. Use Settings to check the source or refresh the catalog.

## Test on a disposable emulator

Prepare the index with `python android/phone/prepare_catalog.py` after a clean build. The Android tests assume the local export is available and include a Nirvana search. They exercise coordinate taps, tabs, search, playlist changes, video and the compact player. They do not sign in to a real account.

```powershell
.\android\gradlew.bat -p android/phone connectedDebugAndroidTest
```

Verify actual streaming separately with an online media source. Minimize while playing, open another tab, and expand again. Check that elapsed time continues increasing. Also test background pause for embedded video, seek, next, retry, and a locally imported file.
