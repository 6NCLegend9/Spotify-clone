# HeyKasa for Android phones

This standalone Android project uses Kotlin, Jetpack Compose, Media3 and the iPhone project's artwork and fonts. Its package ID is `app.heykasa.phone`. It can coexist with the existing website-based Android package. The two apps have separate local libraries and signing identities. Android 8.0 or later is required.

## Build a private APK on Windows

Use PowerShell from the repository root with Java, Python, the Android SDK 36 and Tailscale installed. The private release uses the SQLite export described in [the iOS setup](../../ios/README.md).

```powershell
. .\artifacts\dependencies\activate.ps1
.\android\phone\private-build.ps1
```

The script creates an Android FTS4 search index in the ignored build folder. It checks record counts against the iOS export and includes the Android index in the APK. Music streams separately. The script signs the APK with a local key stored in the current Windows profile. Preserve the key and access to the Windows profile for future updates.

The APK, signing material and playback state live under `%LOCALAPPDATA%\HeyKasa\Android-Development`. Treat the private APK as personal. It includes catalog metadata and this PC's Tailscale hostname. It contains no account credentials.

## Playback

For private playback, connect the PC and one Android device under the same Tailscale account. Start [Start-HeyKasaAndroid.cmd](../../media-service/Start-HeyKasaAndroid.cmd) after a PC restart. Keep the PC awake. The private service uses HTTPS port 9445. Its Tailscale address checks are independent of the iPhone service on 9443. Run `.\media-service\Start-HeyKasaAndroid.cmd stop` to stop just the Android helper.

Each new song checks the hosted media service first. If that service is unavailable or a stream fails, the player tries the private PC. Sign-in, account sync and lyrics depend on the deployment. Guest playlists, history, follows, likes and imported audio stay on this phone. Use Settings to check the source or refresh the catalog.

## Test on a disposable emulator

Prepare the index with `python android/phone/prepare_catalog.py` after a clean build. The Android tests assume the local export is available and include a Nirvana search. They exercise coordinate taps, tabs, search, playlist changes, video and the compact player. They do not sign in to a real account.

```powershell
.\android\gradlew.bat -p android/phone connectedDebugAndroidTest
```

Verify actual streaming separately with an online media source. Minimize while playing, open another tab, send the app to the background, and reopen the player. The elapsed time should continue increasing.
