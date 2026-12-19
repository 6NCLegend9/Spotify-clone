<p align="center">
  <img src="./public/haykasa-og.png" alt="HeyKasa — free music streaming" width="100%">
</p>

<p align="center">
  <b>Free music streaming on the web, Windows and Android.</b><br>
  Search anything, build your library, and listen together.
</p>

<p align="center">
  <a href="https://heykasa.vercel.app"><img src="https://img.shields.io/badge/Open_in_browser-heykasa.vercel.app-3CC8D8?style=for-the-badge&labelColor=071328" alt="Open HeyKasa in your browser"></a>
  <a href="https://heykasa.vercel.app/api/desktop/download"><img src="https://img.shields.io/badge/Download-Windows-3CC8D8?style=for-the-badge&logo=windows&logoColor=white&labelColor=071328" alt="Download for Windows"></a>
  <a href="https://heykasa.vercel.app/api/mobile/android/download"><img src="https://img.shields.io/badge/Download-Android-3CC8D8?style=for-the-badge&logo=android&logoColor=white&labelColor=071328" alt="Download for Android"></a>
</p>

<p align="center">
  <a href="https://github.com/6NCLegend9/Spotify-clone/actions/workflows/ci.yml"><img src="https://github.com/6NCLegend9/Spotify-clone/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-A9B8CC" alt="MIT license"></a>
</p>

---

## What you can do

| Feature | What it does |
| --- | --- |
| 🔎 **Search** | Songs, artists and playlists, with suggestions and filters. Missing a song? Press **Request this song**. |
| 🏠 **Home made for you** | Picks from your favourite genres, artists and what you play, mixed with new things to try. |
| 📚 **Your library** | Liked songs, playlists, playlist folders, followed artists and listening history. |
| 🎛️ **Full player** | Queue, shuffle, repeat, lyrics, and a sleep timer (minutes or end of song). |
| 🔀 **Smooth transitions** | Crossfade, a transition editor for each pair of songs, and a mix style per playlist. |
| 📁 **Your files** | Play music files from your device through HeyKasa's own equalizer. |
| 📱 **Play on any device** | Control or move what you're playing to another device signed in to your account. |
| 📴 **Offline library** | Browse your library pages without a network. |
| 🎧 **Jam** | Listen together in real time. Invite friends with a link or QR code. |
| 🖼️ **Share cards** | Turn a song or playlist into an image with a code that opens it in HeyKasa. |
| 🔐 **Your data** | Download everything in your account, and restore it into a new account. |

On top of that, the **Windows app** adds media keys (they also control Your files), a tray icon, a mini player with a progress line and cover art, and Discord status. The **Android app** keeps playing with the screen off and has lock-screen controls.

## Get HeyKasa

| Platform | How to get it | Notes |
| --- | --- | --- |
| **Web** | [heykasa.vercel.app](https://heykasa.vercel.app) | Works in any modern browser and can be installed as an app. |
| **Windows 10/11** | [Download the installer](https://heykasa.vercel.app/api/desktop/download) | Updates itself. The installer isn't code-signed yet, so Windows may show a SmartScreen warning: choose **More info → Run anyway**. |
| **Android 8.0+** | [Download the APK](https://heykasa.vercel.app/api/mobile/android/download) | Open the APK to install native v1.0.0 (build 9). The older web preview can stay installed. |

You can also get both apps from **Settings** inside HeyKasa. The Android preview on GitHub Releases is a separate WebView app.

## Run it locally

**You need:** Node.js 22, a MongoDB database that supports transactions (MongoDB Atlas or a replica set), and an SMTP account for sign-up emails.

```bash
git clone https://github.com/6NCLegend9/Spotify-clone.git
cd Spotify-clone
npm ci
cp .env.example .env.local      # PowerShell: Copy-Item .env.example .env.local
```

Fill in `.env.local`:

```dotenv
NEXTAUTH_URL=http://localhost:3000
NEXT_PUBLIC_APP_URL=http://localhost:3000
MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER/heykasa_dev
JWT_SECRET=...            # same value as NEXTAUTH_SECRET
NEXTAUTH_SECRET=...
RATE_LIMIT_SECRET=...     # a different random value
MAIL_HOST=smtp.example.com
MAIL_PORT=465
MAIL_SECURE=true
MAIL_USER=...
MAIL_PASS=...
MAIL_FROM="HeyKasa <you@example.com>"
```

Make each secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Then start it:

```bash
npm run dev
```

Open [localhost:3000](http://localhost:3000).

<details>
<summary><b>Optional settings</b></summary>

| Feature | Settings |
| --- | --- |
| Song catalog | `CATALOG_SOURCE=database` reads songs, artists and lists from HeyKasa's own catalog. `CATALOG_DB_NAME` reads the catalog from another database. See [docs/catalog.md](./docs/catalog.md). |
| YouTube Data API | `YOUTUBE_API_KEY`. Only used when the catalog is off. Search works without it, but the API is more reliable. |
| Jam | `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| Audio from the media service | See [media-service/README.md](./media-service/README.md). It's off by default. |

Never put secrets in `NEXT_PUBLIC_*` variables, because those are sent to the browser.
</details>

### Windows app

```powershell
npm run desktop:install
npm run desktop:dev        # set both app URLs in .env.local to http://127.0.0.1:3003 first
npm run desktop:build      # installer goes to desktop/dist/
```

More detail is in [desktop/README.md](./desktop/README.md).

### Android app

The website offers the [native phone app](./android/phone/README.md). The following commands build the separate WebView preview.

You need JDK 21 and Android SDK 36.

```bash
npm run android:build      # debug APK
npm run android:bundle     # release bundle for Google Play
```

More detail is in [android/README.md](./android/README.md).

## How it fits together

```mermaid
flowchart LR
    Web["Browser"] --> Site["HeyKasa website<br/>(Next.js)"]
    Win["Windows app<br/>(Electron)"] --> Site
    And["Android preview<br/>(WebView + Media3)"] --> Site
    Phone["Native Android app<br/>(Jetpack Compose)"] --> API
    Site --> API["API routes"]
    API --> DB[("MongoDB")]
    API --> Cat[("Song catalog<br/>(MongoDB)")]
    API --> Jam["Supabase Realtime<br/>(Jam)"]
```

Songs play in YouTube's embedded player. Song details (search, artists, lists, radio) come from HeyKasa's own catalog when `CATALOG_SOURCE=database`, and from YouTube otherwise.

The Windows app and Android web preview load the website. The native Android app has its own interface and connects to the API. Changes to that interface require an APK update.

| Part | Built with |
| --- | --- |
| Website | Next.js 15, React 18, Tailwind CSS, Redux Toolkit |
| Accounts and data | NextAuth, MongoDB with Mongoose, SMTP email |
| Listening together | Supabase Realtime |
| Windows | Electron, electron-builder, electron-updater |
| Android | Kotlin, Jetpack Compose, AndroidX Media3 (native app) and Java, WebView, AndroidX Media3 (preview) |

## Project layout

```text
src/
  app/            pages and API routes
  components/     interface, including the player
  hooks/          shared React hooks
  models/         database models
  redux/          player and queue state
  utils/          shared logic
public/           icons, images and brand files (public/brand/)
desktop/          Windows app
android/          Android app
media-service/    optional audio service
scripts/          build and test scripts
.github/          CI and release workflows
```

## Checks

```bash
npm run check              # lint, type check and production build
npm run audit:production   # known vulnerabilities in dependencies
```

Every pull request also runs browser tests, security tests, a Windows installer build and Android emulator tests in [GitHub Actions](https://github.com/6NCLegend9/Spotify-clone/actions).

## Deploying

The website runs on Vercel. Before deploying, see [PRODUCTION.md](./PRODUCTION.md) for the environment variables, and run `npm run check:deployment`. Windows and Android releases are built by the workflows in `.github/workflows/`.

## Guides

- [PRODUCTION.md](./PRODUCTION.md): production settings and launch checklist
- [docs/release-runbook.md](./docs/release-runbook.md): from PR #42 to production, rollback and cleanup
- [docs/catalog.md](./docs/catalog.md): the song catalog and its nightly jobs
- [desktop/README.md](./desktop/README.md): Windows app, updates and releases
- [android/README.md](./android/README.md): Android app, installing and releases
- [media-service/README.md](./media-service/README.md): optional audio service
- [GENRE_SYSTEM.md](./GENRE_SYSTEM.md): how genres shape recommendations

## Contributing

1. Make a branch, then install with `npm ci`.
2. Keep each change focused, and add a test for what you change.
3. Run `npm run check` before opening a pull request.

Report bugs in [Issues](https://github.com/6NCLegend9/Spotify-clone/issues). Include your platform, the app version and the steps to reproduce. Don't post passwords, tokens or account data. Report security problems privately to the maintainer.

## License

[MIT](./LICENSE) © 2026 6NCLegend9 and contributors.
