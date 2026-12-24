# HeyKasa phone downloads

Open Settings and choose **HeyKasa for Android** or **HeyKasa for iOS**.

## Public Android

**Download for Android** uses `/api/mobile/android/download`. The redirect and QR code both point to the same signed `HeyKasa-Phone-9.apk`, served by Vercel from `public/downloads/` with `Content-Type: application/vnd.android.package-archive` and `Content-Disposition: attachment` (next.config.js), so phone browsers download it as an app. No sign-in is required. This is native version 1.0.0, build 9 for Android 8.0+, including Song mode.

The native app (`app.heykasa.phone`) can coexist with the old WebView preview. They have separate local data and signing identities. Keep `/api/android/manifest` and `/api/android/download` for the preview’s existing updater. The web service worker does not cache either package.

Increment the version code, build with the existing phone key, and check the contents and signature before publishing a new APK. Update the pinned commit, filename, version, build, size and checksum in `src/utils/phoneDownloads.mjs` together. Run `node --test scripts/check-phone-downloads.mjs` to verify the file against the manifest. Keep keys outside Git.

## Public iPhone

Set `HEYKASA_IOS_PUBLIC_URL` in Vercel to the public TestFlight invitation or App Store listing from Apple, then redeploy. Use the canonical URL without tracking parameters. Settings displays the Apple link independently of private device access. Leave it unset until the listing or public beta is live. The registered-device IPA includes device identifiers and must stay private.

## Private iPhone

The website uses its configured MongoDB database and authentication secret. Publish from the signing machine using Node 22 and Python 3. Replace the arguments with a signed device IPA, its verified SHA-256 and a new private file path outside the repository.

```powershell
node --env-file=.env scripts/publish-phone-ipa.mjs $ipaPath $verifiedHash
node --env-file=.env scripts/issue-phone-invite.mjs $privateLinkPath
```

The publisher reads the actual signed bundle ID, build number and provisioning expiry. It uploads to the `phonePackages` GridFS bucket and verifies all bytes before updating the `phoneReleases` document for iOS. A failed upload leaves the previous build active. New builds retain the current invitation until rotated.

Share the invitation only with the intended recipient. Anyone who holds it can save a copy of the IPA, including its provisioning profile. The link keeps the invitation in the URL fragment. The page exchanges it for a 30-minute secure HTTP-only cookie and removes the fragment. Reopen the original invitation to renew access. Issuing a new invitation invalidates the old link and cookie. To revoke without issuing another, unset `inviteHash` on the iOS release. Optional verified account access uses comma-separated MongoDB user IDs in `HEYKASA_IOS_ALLOWED_USER_IDS`.

Use **Install on iPhone** in Safari on a registered device. The Apple installer uses the production hostname and separate signed links for the plist and IPA, valid for up to 15 minutes. An expired provisioning profile requires a newly signed build. Downloading the IPA alone saves a file.

## Checks

Run `node --test scripts/check-phone-downloads.mjs`. On a production build with the same database, verify signed-out access returns `ios: null` and HTTP 404 for the IPA. Open the private invitation, check the downloaded file hash and try the installer on the registered iPhone. A team-protected Vercel preview cannot serve the Apple installer.

During local development only, an absolute path in `HEYKASA_IOS_IPA_FILE` allows iPhone previews on a loopback-bound server without signing in. Production ignores this path.
