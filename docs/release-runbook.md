# From PR #42 to production

This runbook takes PR #42 from "ready on Preview" to "live on heykasa.vercel.app", and then cleans up.
Do the parts in order. Every step says how to tell it worked. If a check fails, stop and go to part 5 (Rollback).

Words used here:

- **Preview**: the test copy of the website that Vercel builds for PR #42.
- **Production**: the real website, heykasa.vercel.app. It always runs the `main` branch.
- **Environment variable**: a named setting in Vercel (Settings > Environment Variables). The website reads it when it starts. This runbook only names settings. Never paste a secret value into chat, a PR or a doc.
- **Redeploy**: tell Vercel to build and start the website again, so it picks up changed settings.
- **Catalog**: HeyKasa's own song database (songs, artists, lists) in MongoDB. See [catalog.md](catalog.md).
- **YouTube mode**: the old way. Song info comes from YouTube's servers. It is on while `CATALOG_SOURCE` is missing or not `database` (`src/utils/catalog.mjs`).

Who does what: **you** (the owner) do every click in Vercel, GitHub and Atlas. Your **coding agent** does code changes in a PR. **Ravxnyt** owns the phone apps.

## 1. Before the merge

Tick every box before you press Merge.

- [ ] **All checks green.** On GitHub, open PR #42 and scroll to the bottom. Every check shows a green tick for the newest commit.
  How to tell: the box says "All checks have passed". A yellow dot means wait. A red cross means do not merge; ask your agent to fix it.
- [ ] **Preview click-through done.** PR #42 has a comment with a 13-step Preview checklist (the click-through test of search, artists, radio, lists, library, the request button and the new features). Every step is ticked.
  How to tell: open that comment; no step is left unticked.
- [ ] **Catalog size is safe.** In MongoDB Atlas, open Cluster0 > **Metrics**. Look at **Logical Size**.
  How to tell: it is well under the Flex limit of 5 GB (data plus indexes). If it is close, move to M10 first ([catalog.md, section 2.1](catalog.md#21-upgrade-the-database-to-flex)).
- [ ] **Catalog search indexes are Ready.** Atlas > **Search & Vector Search**: `catalog_songs` and `catalog_artists` both say **Ready** (or **Active**).
- [ ] **GitHub settings exist.** GitHub repo > **Settings** > **Secrets and variables** > **Actions**.
  How to tell: under **Secrets** you see `MONGODB_URL` (and `YOUTUBE_API_KEY` if you want the request job to use YouTube search). Under **Variables** you see `CATALOG_DB_NAME`, and its value is the same database name as Production's `DB_NAME` in Vercel.
- [ ] **Your decisions are written down in PR #42** (one comment is enough):
  - "Group B" code stays on purpose: the native media path (`/api/media/*`), the dev Discord bridge, Google sign-in leftovers, hidden/snoozed songs.
  - The phone "Song mode" is Ravxnyt's job, not part of this release.

## 2. Merge PR #42

1. On PR #42, press **Merge pull request**, then **Confirm merge**.
   How to tell: the PR shows a purple **Merged** label.

What then happens on its own:

| What | Why | How to tell it worked |
|---|---|---|
| Vercel builds and deploys `main` to Production. | `scripts/vercel-ignore-build.mjs` never skips `main`. | Vercel > **Deployments**: the newest Production deployment says **Ready**. |
| The live site stays in **YouTube mode**. | `CATALOG_SOURCE` is not set for Production yet, and the default is YouTube mode. | Search on heykasa.vercel.app shows no "Can't find the song you want?" line. That is expected for now. |
| **Catalog import** now runs from `main`: Thursday and Sunday at 07:23 UTC, plus a **Run workflow** button. | `.github/workflows/catalog-import.yml` (`schedule` and `workflow_dispatch`). | GitHub > **Actions** > **Catalog import** shows a **Run workflow** button. |
| **Catalog requests** now runs every day at 03:41 UTC and answers "Request this song" for Production users. | `.github/workflows/catalog-requests.yml`. | The next morning: **Actions** > **Catalog requests** has a green run. |
| A new unsigned Windows test build is published. | `.github/workflows/desktop-internal-auto.yml` starts the **Desktop Release** workflow on the `internal` channel on every push to `main`. | **Actions**: a green **Desktop Release** run (internal). The website's Windows download button now gives that build (see part 8). |
| A signed stable Windows release is attempted, and stops if the signing secrets are missing. | `.github/workflows/desktop-release.yml` also runs on every push to `main`. | Without a code-signing certificate this run is **red** with a "blocked release" message. That is expected and safe: nothing is published. |

2. **Remove the temporary branch trigger** from the import job.
   `catalog-import.yml` still has a `push:` block that starts a dry-run import (no database access) whenever a few catalog files change on `feat/pr42-ytdlp-migration`. After the merge that branch is finished, so the block should go.
   - **Who:** your coding agent, in a small new PR, on the day of the merge.
   - **What:** delete the whole `push:` block (the `push:`, `branches:` and `paths:` lines) in `.github/workflows/catalog-import.yml`. Keep `workflow_dispatch:` and `schedule:`.
   - **How to tell:** in the merged file the `on:` section has only `workflow_dispatch:` and `schedule:`. This PR changes only a workflow, but Vercel still redeploys `main` (it always builds `main`). That deploy is harmless.

## 3. Flip Production to the catalog

Do this after part 2, on a day you can watch the site for an hour.

### 3.1 Change the settings

1. Vercel > the HeyKasa project > **Settings** > **Environment Variables**.
2. Click **Add New** (or edit the existing row). Name: `CATALOG_SOURCE`. Value: `database` (all lower case, nothing else). Tick **Production** only. **Save**.
3. `CATALOG_DB_NAME` for Production: **optional**. Without it, the website reads the catalog from its own `DB_NAME` (`src/models/catalogDb.js`), and that is where the nightly jobs write. If you add it, its value must be exactly Production's `DB_NAME` (the same as the GitHub variable `CATALOG_DB_NAME`). Never point Production at another database.
   How to tell: the list shows `CATALOG_SOURCE` with the **Production** label. Preview keeps its own rows (`CATALOG_SOURCE` and `CATALOG_DB_NAME` for Preview).

### 3.2 Redeploy

A changed setting only reaches **new** deployments.

1. Vercel > **Deployments**. Find the newest deployment marked **Production** (with the **Current** label).
2. Click **⋯** > **Redeploy** > **Redeploy**.
3. Wait until it says **Ready** (a few minutes).
   How to tell: the new deployment has the **Current** label and a creation time of just now.

### 3.3 Check the live site

Open https://heykasa.vercel.app and sign in. Do each check. Search results are cached up to 15 minutes, so use searches you have not tried today.

1. **Search** a well-known song, for example "Bohemian Rhapsody".
   Works if: songs show, and under them you see "Can't find the song you want?" with a **Request this song** button. That line only shows in catalog mode.
2. **Artist page**: click an artist name in the results.
   Works if: top songs show, and the picture is a song thumbnail.
3. **Radio**: on a song, start radio.
   Works if: the queue fills with songs by the same and similar artists.
4. **Decade list**: open https://heykasa.vercel.app/youtube-playlist/decade:1990s
   Works if: a "1990s" list with songs shows. (Lists use the IDs `top`, `new`, `genre:<name>` and `decade:<year>s`.)
5. **Play** any song.
   Works if: it plays in the player. If a video was removed, you may see "Trying another upload of …" and another video plays. That is correct.
6. **Liked songs**: open https://heykasa.vercel.app/favourite
   Works if: your liked songs show titles. Songs the catalog does not have yet still show a title (read from YouTube's public oEmbed and never stored).
7. **The proof switch**: open this address in the browser:
   https://heykasa.vercel.app/api/youtube-search?q=bohemian%20rhapsody%20live
   Works if: the text contains `"source":"catalog"`. If it says `"official"`, `"music"` or `"fallback"`, the site is still in YouTube mode: go back to 3.1, check the value is exactly `database` and **Production** is ticked, then redeploy.

### 3.4 Check the logs

Vercel > the project > **Logs**. Pick the newest Production deployment and the last hour.

- Search the logs for `youtubei` and `Innertube`. **Expected: no lines.** These words only come from the old YouTube-mode code (`src/utils/youtubeApi.js`).
- Look for red (error) lines on `/api/youtube-search`, `/api/youtube-radio`, `/api/youtube-videos`, `/api/youtube-channel`, `/api/youtube-playlist`. Despite their names, in catalog mode these routes read the catalog. A few errors are normal; many errors in a row are a reason to roll back.
- Outgoing calls: if your Vercel plan shows outgoing requests (Observability, "External APIs"; to confirm the exact menu name on your plan), the website should call `www.youtube.com/oembed` only (titles for library songs not in the catalog yet). Calls to `www.youtube.com/youtubei/` or `www.googleapis.com/youtube/` from the website mean YouTube mode is still used.
- Optional, for more detail: add `SERVER_DIAGNOSTICS` = `1` for Production and redeploy. The site then writes one JSON line per search (`"event":"request"`). In YouTube mode, it also writes `"event":"provider"` lines for each YouTube call. (Google sign-in also writes `provider` lines; ignore those.) Remove the setting again after the week.

Watch the logs and the **Actions** tab once a day for a week (plan task 10). Then do part 6.

## 4. One-off cleanup after the flip

Old user data still holds YouTube titles, channel names and pictures with no time limit. YouTube's rules do not allow that. The script `scripts/catalog/strip-stored-metadata.mjs` removes them. Run it **once**, only after Production has run in catalog mode for a day or two and you are happy with it.

What it changes (in the database named by `DB_NAME`):

| Collection | Before | After |
|---|---|---|
| `userData` song history | id, source, date, title, channel, picture | `id`, `source`, `playedAt` only |
| `userData` followed artists | name, id, date, picture | same, with an empty picture (pictures now come from the catalog) |
| `jamRooms` saved queue and saved track | id plus title, channel, picture | `id`, `queueEntryId`, `queueSource` only |

Likes, playlists, accounts and settings are not touched.

Steps (on your computer, in the repo folder, with Node.js 22; run `npm ci` once first). Type the connection string only into your own terminal.

1. Dry run (only counts, changes nothing). PowerShell:
   ```powershell
   $env:MONGODB_URL='<connection string>'; $env:DB_NAME='<production database name>'
   node scripts/catalog/strip-stored-metadata.mjs
   ```
   macOS / Linux / Git Bash:
   ```bash
   MONGODB_URL='<connection string>' DB_NAME='<production database name>' node scripts/catalog/strip-stored-metadata.mjs
   ```
   Works if: it prints three lines like `userData: 120 to clean (dry run, add --apply)` (two for `userData`, one for `jamRooms`).
2. If the numbers look reasonable, run the same command with `--apply` at the end:
   ```powershell
   node scripts/catalog/strip-stored-metadata.mjs --apply
   ```
   Works if: it prints `userData: cleaned N of N` (and the same for `jamRooms`). A collection with nothing to clean prints `0 to clean`.
3. Confirm: run the dry run (step 1) again.
   Works if: every line says `0 to clean`.
4. On the live site, open **Recently played** and a followed artist. Titles and pictures still show (they come from the catalog now).

After this cleanup, YouTube mode can no longer show titles in history and saved Jams. Rolling back to YouTube mode (part 5a) still works, but those two places show no titles.

Week on Kasa: the list starts empty on the day PR #42 is deployed (plays are now counted in the new `weekPulseTracks` collection). Once it has filled (a week or two), drop the old `weekPulses` collection; nothing reads it.

## 5. Rollback

Decide before you start: roll back if search shows no songs, songs do not play, or the logs fill with errors for more than a few minutes.

### 5a. Small rollback: back to YouTube mode (keeps the rest of PR #42)

Use this when the problem is song info (search, artists, lists, radio) and everything else is fine.

1. Vercel > **Settings** > **Environment Variables**. Edit `CATALOG_SOURCE` for **Production**: set it to `youtube`, or delete the row.
2. **Deployments** > newest Production > **⋯** > **Redeploy**. Wait for **Ready**.
3. How to tell: https://heykasa.vercel.app/api/youtube-search?q=test%20song no longer says `"source":"catalog"`, and search has no "Can't find the song you want?" line.

YouTube mode works without a key, and is more reliable with the website's `YOUTUBE_API_KEY` set in Vercel.

### 5b. Big rollback: Vercel Instant Rollback (undoes PR #42 on the website)

Use this when something outside song info is broken (sign-in, playback, pages crash), or 5a did not help.

1. Vercel > **Deployments**. Find the last Production deployment from **before** the merge.
2. Click **⋯** > **Instant Rollback** and confirm. (The project's front page may also show an **Instant Rollback** button.)
3. How to tell: that older deployment now has the **Current** label, and the site looks like it did before the merge.
4. While rolled back, Vercel may stop putting new `main` deployments live on its own (to confirm on the Vercel screen). When the fix is merged, promote or redeploy the new deployment.

### What a rollback does not touch

- The database: accounts, likes, playlists, history, Jams and the catalog stay as they are.
- The GitHub jobs: **Catalog import** and **Catalog requests** keep running from `main`. To pause them, open the workflow in **Actions** > **⋯** > **Disable workflow**.
- The Windows app: it loads the website, so it follows the website. Installed builds are not rolled back.
- The cleanup in part 4 cannot be undone.

## 6. One week later: delete the YouTube-mode code (plan task 11)

Only after a calm week in catalog mode. Your coding agent does this in one PR. Before deleting each item, the agent runs `rg` for its name and checks nothing else still uses it. Every CI check must stay green.

### Delete

| File | Why it can go |
|---|---|
| `src/utils/youtubeApi.js` | The YouTube-mode reader (InnerTube, YouTube Music, YouTube Data API). |
| `src/utils/providerCache.js` | Only used by `youtubeApi.js`. Reads `YOUTUBE_SHARED_CACHE`. |
| `src/utils/providerCachePolicy.mjs` | Only used by `providerCache.js`. |
| `src/utils/providerTransport.mjs` | Only used by `youtubeApi.js`. |
| `src/utils/youtubeSearchFallback.mjs` | Only used by `youtubeApi.js`. |
| `src/utils/commentVideoIds.mjs` | Only used by `youtubeApi.js`. |
| `src/utils/youtubeMix.mjs` | Only used by `youtubeApi.js` (and its test). |
| `src/utils/musicSearchRows.mjs` | Only used by `youtubeApi.js` (and its test). |
| `src/utils/artistMusicCatalog.mjs` | Used by `youtubeApi.js` and by `isMusicAlbumId` in the YouTube branch of `src/app/api/youtube-album/route.js`. Delete after that branch goes. |
| `youtubei.js` in `package.json` (`dependencies`) and `package-lock.json` | Only `youtubeApi.js` imports it. Run `npm install` to update the lock file. |

### Simplify: remove the YouTube branch (keep the catalog branch)

Each of these has `if (catalogEnabled()) … else …` or `catalog ? … : …`. Keep the catalog side, drop the other side and its imports from `@/utils/youtubeApi`.

| File | YouTube-mode part to remove |
|---|---|
| `src/app/api/youtube-search/route.js` | Everything after the catalog block (Data API / channel search). Check before deleting `withProviderRequest` (from `providerRequestContext.mjs`). |
| `src/app/api/youtube-radio/route.js` | `musicVideoSeed` and the YouTube Mix loop. |
| `src/app/api/youtube-videos/route.js` | The `youtubeFetch("videos")` branch and the `hasYouTubeApiKey` check. |
| `src/app/api/youtube-channel/route.js` | `fetchYouTubeChannel`, the `UC…` id pattern, the `hasYouTubeApiKey` check. Keep the catalog's handling of old `UC…` links (`artistChannel`). |
| `src/app/api/youtube-album/route.js` | `fetchYouTubeMusicAlbum` and `isMusicAlbumId`. |
| `src/app/api/artist-sections/route.js` | `fetchYouTubeArtistSections`, `searchChannelsViaInnertube`. |
| `src/app/api/channel-rabbit-hole/route.js` | `fetchChannelAlsoPlayed`. |
| `src/app/api/youtube-playlist/route.js` | The `youtubeFetch("playlistItems")` / `playlists` path and `hydrateYoutubeCatalogTracks`. |
| `src/app/youtube-playlist/[id]/layout.js` | The `youtubeFetch("playlists")` metadata path. |
| `src/app/api/recommendations/route.js` | The non-catalog path (`searchMusicGenreSongs`, `searchMusicSimilarSongs`, `youtubeFetch`). |
| `src/app/api/crowd-radio/route.js` | `searchSeed` (uses `youtubeFetch`). |
| `src/app/api/userPlaylists/route.js` | `fetchGenreSongIds` (uses `youtubeFetch`). |
| `src/utils/followedReleases.mjs` | `fetchLatestChannelVideos`, `searchChannelsViaInnertube`. |
| `src/app/api/history/route.js`, `src/app/api/jam/route.js`, `src/app/api/jam/events/route.js`, `src/app/api/friends/route.js`, `src/app/api/followedArtists/route.js` | Not YouTube calls: they store or show full details when the flag is off. Make the catalog behaviour the only behaviour. |
| `src/utils/catalog.mjs` | `catalogEnabled` can then always be true; remove it and its callers' checks last. |
| `src/utils/deploymentConfig.mjs` | The warning that `YOUTUBE_API_KEY` is missing (the website no longer needs it). |
| `src/utils/diagnostics.mjs` | Check before deleting: the `provider` event is also used by Google sign-in (`src/utils/authOptions.js`). Keep it. |
| `next.config.js` | Remove `serverExternalPackages: ["youtubei.js"]`. In `connect-src`, check before deleting `https://www.googleapis.com` (no browser code uses it today; `rg googleapis src` finds only `youtubeApi.js`). Keep `https://*.youtube.com` and `https://*.googlevideo.com` unless the player is tested without them. |
| Tests | `scripts/check-music-discovery-filter.mjs` (tests `youtubeMix` and `musicSearchRows`: drop those cases, keep the `officialMusicSearch` cases), and the YouTube-mode cases and `@/utils/youtubeApi` mocks in `scripts/check-catalog-routes.mjs`, `check-catalog-artists.mjs`, `check-catalog-lists.mjs`, `check-crowd-cache.mjs`, `check-playlist-items.mjs`. |
| Docs | `readme.md` (YouTube Data API row), [catalog.md](catalog.md) section 4.4 (Roll back to YouTube mode), and part 5a of this runbook. |

### Settings that become unused (remove in Vercel after the code PR is live)

- `YOUTUBE_SHARED_CACHE` (read only by `src/utils/providerCache.js`).
- The website's `YOUTUBE_API_KEY` in **Vercel** (read only by `youtubeApi.js`, `providerCache.js` and the warning in `deploymentConfig.mjs`).
- `CATALOG_SOURCE`: once the code no longer reads it. Remove it last.

### Must stay

- The YouTube **embed player** (`src/components/MusicPlayer/YouTubePlayer.jsx`, `src/utils/youtubeIframeApi.mjs`), `script-src https://www.youtube.com` and `frame-src https://www.youtube.com https://www.youtube-nocookie.com` in `next.config.js`.
- Thumbnail hosts: `i.ytimg.com`, `yt3.ggpht.com`, `yt3.googleusercontent.com`, `lh3.googleusercontent.com` in `next.config.js` (`img-src` and `images.remotePatterns`), `src/utils/mediaUrl.mjs` and `desktop/src/artworkPalette.mjs`.
- oEmbed titles for songs not in the catalog yet (`oembedTracks` in `src/utils/catalog.mjs`, `src/utils/catalogPlayback.mjs`).
- `youtubeVideoId.mjs`, `youtubeSearchUrl.mjs`, `youtubeSearchPurpose.mjs`, `officialMusicSearch.mjs`, `searchRequestCache.mjs`: shared with pages, the player or rate limits (check with `rg` before touching).
- The **GitHub** secret `YOUTUBE_API_KEY`: the nightly **Catalog requests** job uses it.
- The `/api/youtube-*` route **names**: the website, the Windows app and the phone apps call them.
- Group B (native media path `/api/media/*`, `media-service/`, dev Discord bridge, Google sign-in leftovers, hidden/snoozed).

## 7. Owner-only items

These need your logins or your own Windows PC. An agent cannot do them.

| Item | Why only you | How to tell it is done |
|---|---|---|
| Mark `JWT_SECRET`, `GOOGLE_CLIENT_SECRET` and `GENIUS_CLIENT_SECRET` as **Sensitive** in Vercel (Settings > Environment Variables > edit > Sensitive). Vercel may ask you to re-enter the value. | Needs Vercel owner access and the secret values. | The rows show a lock / "Sensitive" label. Note: no code reads `GENIUS_CLIENT_SECRET` today; you may delete it instead (to confirm). |
| Check `NEXTAUTH_URL` and `NEXT_PUBLIC_APP_URL` for Production are both exactly `https://heykasa.vercel.app`. | Needs Vercel access. | `npm run check:deployment` (with Production values) reports no error; `src/utils/deploymentConfig.mjs` requires both to match. `SITE_URL` is **not** a setting: it is fixed in `src/utils/appOrigin.mjs`. |
| Delete `DISCORD_CLIENT_SECRET` and `NEXT_PUBLIC_DISCORD_CLIENT_ID` from Vercel. | Needs Vercel access. Nothing reads them any more (`rg` finds no reader; the Discord status on Windows uses the desktop app's own ID). | The rows are gone. Redeploy is not needed for removal, but happens with the next deploy anyway. |
| Create a YouTube Data API key and save it as the GitHub secret `YOUTUBE_API_KEY`. | Needs your Google Cloud account. Without it, requests that MusicBrainz cannot answer end as not-found, and YouTube-found songs are removed after 25 days. | **Catalog requests** log: the final line shows `added` or `refreshed` above 0 on some nights. |
| Windows checks on a real PC (CI cannot do these): media keys on the keyboard play/pause/skip both a YouTube song and a song in **Your files**; tray icon clicks (open, play/pause, quit); installing the downloaded installer, including the SmartScreen "More info > Run anyway" screen; an installed build updating itself to a newer internal build; the mini player showing a local file's cover and the progress line. | Needs a real Windows desktop, keyboard and the real installer. | Each one works once. Write "Windows checks done" in PR #42 or the follow-up. |
| Phone checks (Android, iOS, "Song mode"). | Ravxnyt's area. | Ravxnyt confirms. |

## 8. Scoreboard

"Proof" is the test that runs in CI (file, and the workflow that runs it). "to confirm" means the repo cannot tell.

### Website

| Item | State | Proof or who does it |
|---|---|---|
| Catalog search, artists, lists, radio | Built; on Preview; Production after part 3 | `scripts/check-catalog.mjs`, `check-catalog-routes.mjs`, `check-catalog-lists.mjs`, `check-catalog-artists.mjs` (ci.yml); `check-catalog-db.mjs` (ci.yml, database job) |
| Nightly import | Built; first run from `main` after merge | `scripts/check-catalog-import.mjs` (ci.yml); `catalog-import.yml` |
| Request button and nightly requests job | Built | `scripts/check-song-requests.mjs`, `check-catalog-requests.mjs` (ci.yml, database job); `catalog-requests.yml` |
| Broken video swaps to another upload | Built | `scripts/check-catalog-routes.mjs`, `check-song-requests.mjs`, `check-player-command-order.cjs` (ci.yml) |
| IDs-only storage and cleanup script | Built; cleanup not run on Production | `scripts/check-strip-metadata.mjs` (ci.yml, database job); run: you, part 4 |
| Your files + HeyKasa EQ | Built | `scripts/check-equalizer.mjs` (ci.yml) |
| Play on any device (Remote) | Built | `scripts/check-new-features.mjs` (ci.yml) |
| Crossfade and transition editor | Built | `scripts/check-crossfade.mjs`, `check-transitions.mjs`, `check-transition-store.mjs` (ci.yml) |
| Playlist mix | Built | `scripts/check-playlist-mix.mjs` (ci.yml) |
| Offline library | Built | `scripts/check-offline-library.mjs` (ci.yml) |
| Vercel skips builds that touch only apps, tests or docs | Built | `scripts/check-vercel-ignore.mjs` (ci.yml) |
| Production flag flip | Not done | You, part 3 |
| One week of watching logs (task 10) | Not done | You, part 3.4 |
| YouTube-mode code deleted (task 11) | Not done | Coding agent, part 6 |
| Sensitive secrets, unused Discord settings | Not done (to confirm in Vercel) | You, part 7 |
| `catalog-import.yml` branch trigger removed | Not done | Coding agent, part 2 |

### Desktop (Windows)

| Item | State | Proof or who does it |
|---|---|---|
| Mini player progress line and local file cover | Built | `desktop/scripts/check-mini-player.mjs`, `check-artwork-download.mjs` (desktop-ci.yml) |
| Media keys and desktop controls go to Your files while a file plays | Built; logic tested | `scripts/check-equalizer.mjs` (ci.yml); real keys: you, part 7 |
| Thumbnail toolbar buttons | Built | `desktop/scripts/check-thumbar.mjs` (desktop-ci.yml, Windows) |
| Mini player keyboard focus | Built | `desktop/scripts/check-mini-player-keyboard.mjs` (desktop-ci.yml, Windows) |
| Discord status | Built | `desktop/scripts/check-discord-ipc.mjs` (ci.yml) |
| Installer builds, installs silently and upgrades | Built | `desktop/scripts/check-installed-upgrade.ps1`, `check-windows-icons.ps1` (desktop-package-ci.yml) |
| Internal (unsigned) build on every push to `main` | Ready; first run at merge | `desktop-internal-auto.yml` starts `desktop-release.yml` with channel `internal` |
| Download button gives the newest build | Built | `src/app/api/desktop/download/route.js`: signed stable release first, else the newest unsigned internal build, else the old pinned installer |
| Signed stable release | Blocked until a code-signing certificate exists | You: the `desktop-release` environment secrets (see [desktop/README.md](../desktop/README.md#release-configuration-check)) |
| SmartScreen, tray clicks, auto-update of an installed build | Not covered by CI | You, part 7 |
