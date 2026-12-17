# HeyKasa phone downloads

Open `/settings#ios-app-heading` for phone updates. The existing Android web preview remains separate from the native app.

## Public Android

The website offers the native Android app only from the public Vercel Blob store `heykasa-downloads`, through `NEXT_PUBLIC_ANDROID_PHONE_APK_URL`; `/api/mobile/android/download` redirects there. Without that variable the Android row is hidden. Publish only a build with Song mode turned off: build 9 (`downloads/HeyKasa-Phone-9.apk`) still contains it and is not offered. No phone package is included in the web service worker.

Increment the version code, build with the existing phone key, and check the contents and signature before publishing a new APK. Update the file link, size, build and checksum together. Keep keys outside Git.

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

During local development only, absolute paths in `HEYKASA_ANDROID_APK_FILE` and `HEYKASA_IOS_IPA_FILE` allow previews on a loopback-bound server without signing in. Production ignores these paths.
