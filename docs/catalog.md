# Song catalog runbook

Use this runbook to set up HeyKasa's song catalog, fill it, switch the website to it, and keep it healthy.
Do the steps in order. Each step says where to click and what to check.

## 1. What the catalog is

The catalog is HeyKasa's own database of songs and music videos, kept in MongoDB.
It is built from open data that we may copy and keep forever (all CC0): MusicBrainz (songs, artists, YouTube links, genres), canonical MusicBrainz data (merges duplicate recordings, adds album and year), ListenBrainz (popularity) and AcousticBrainz (tempo and key; frozen since 2022, so songs released later have neither).
Tempo is `bpm` (40 to 250, the median of AcousticBrainz's analyses of the song). Key is `key` in Camelot notation, `1A` to `12B`: A is minor, B is major (`8A` = A minor, `8B` = C major).

The catalog also includes a reviewed selection from the [December 2026 Discogs masters export](https://data.discogs.com/?prefix=data%2F2026%2F). Discogs contributors attach YouTube links to releases. The importer reads the video ID from the XML link and retains the master release ID as `discogsMasterId`. Artist credits include a MusicBrainz ID when a matching profile is available. Other credits are searchable by name.

See [Rebuilding the Discogs catalog](discogs-import.md) for the source archive, checksums, offline replay, optional Wikidata supplement, and insert-only MongoDB import. The scheduled MusicBrainz job builds its lists and artist counts from its own input. Running it on an empty database will not recreate the Discogs or Wikidata rows. Profiles added by the expansion have no `fetchedAt` until the scheduled MusicBrainz import sees them.

On 13 December 2026, the live catalog reached **500,000 songs** and **84,083 artist profiles**. Atlas Search returned the same totals after indexing.

| Import | Songs added | Catalog total |
| --- | ---: | ---: |
| MusicBrainz baseline | 287,909 | 287,909 |
| First Discogs batch | 100,000 | 387,909 |
| Second Discogs batch | 112,091 | 500,000 |
| Discogs and Wikidata additions from 2020 onward | 68,686 | 568,686 |
| Discogs additions from 2010 onward | 434,838 | 1,003,524 |

The last two rows give the net expansion on the original baseline after excluding earlier releases and ambiguous matches. Imports skip existing primary and alternate video IDs. Playback availability is sampled. Offline mobile builds keep their bundled catalog until refreshed.

The catalog stores video IDs and metadata. The player resolves the chosen ID at playback time.
We do this because YouTube's policies forbid scraping and let us keep YouTube API data for at most 30 days.

The website reads the catalog only when the Vercel variable `CATALOG_SOURCE` is `database` (`src/utils/catalog.mjs`).
The data lives in four collections: `catalogSongs`, `catalogArtists`, `catalogLists` and `songRequests`.

**The jobs** (GitHub, **Actions** tab):

| Workflow | When it runs | What it does |
|---|---|---|
| Catalog import | Thursday and Sunday, 07:23 UTC | Downloads the open data and fills songs, artists and lists. |
| Catalog requests | Every day, 03:41 UTC | Refreshes songs found through the YouTube API, answers "Request this song", adds library songs the catalog lacks and fills similar artists. |

**Access you need:** owner of the MongoDB Atlas project, admin of the GitHub repo, access to the Vercel project.
For step 5 you also need Node.js 22 and the repo on your computer.

## 2. One-time setup

### 2.1 Upgrade the database to Flex

1. In MongoDB Atlas, open **Clusters**.
2. On Cluster0, click **Edit Configuration** (a free cluster may show **Upgrade** instead).
3. Choose **Flex** and confirm.
4. Check: the cluster card now says **Flex**. The free tier (512 MB) is too small for the catalog.

**When to move to M10.** Flex has fixed limits: 5 GB of data (including indexes), 500 reads and writes per second, 500 connections.
Open Cluster0 > **Metrics**. Watch **Opscounter**, **Logical Size** and **Connections**.
If they get close to those limits, or search feels slow at busy times, repeat the steps above and choose **M10**.

### 2.2 Let the jobs reach the database

1. Atlas > **Security** > **Database Access** > **Add New Database User**.
2. Choose a password login. Give it **readWrite** on the database the catalog will use (or "Read and write to any database").
3. Atlas > **Security** > **Network Access**. GitHub's machines have changing addresses. If the list only has fixed addresses, the jobs cannot connect. The usual fix is `0.0.0.0/0` (Allow access from anywhere), protected by the password.
4. Atlas > **Clusters** > **Connect** > **Drivers**. Copy the connection string and put the user's password in place of the password placeholder.

Keep this string private. Paste it only into GitHub's secret box. Never share it in chat.

### 2.3 GitHub secrets

In the GitHub repo: **Settings** > **Secrets and variables** > **Actions** > **Secrets** tab > **New repository secret**.

| Name | Value | Needed? |
|---|---|---|
| `MONGODB_URL` | The connection string from 2.2. | Yes. Without it the import is only a dry run. |
| `YOUTUBE_API_KEY` | A YouTube Data API key. | Optional. Only the requests job uses it. |

Check: both names appear under **Repository secrets**. GitHub never shows the values again. That is normal.

### 2.4 GitHub variables

Same page, **Variables** tab > **New repository variable**.

| Name | Value |
|---|---|
| `CATALOG_DB_NAME` | The database name the **Production** website uses (its `DB_NAME` in Vercel, for example `musicon`). |
| `CATALOG_MAX_SONGS` | The MusicBrainz importer defaults to 1,000,000 songs. This setting does not limit the combined catalog or the separate Discogs replay. |

Do not leave `CATALOG_DB_NAME` empty. The jobs would then write to whatever database the connection string names.
Both jobs fill only the database named here.

### 2.5 When the jobs can run

GitHub shows the **Run workflow** button only for workflows that are on the default branch (`main`).
Scheduled runs also start only from `main`. Until PR #42 is merged there is no **Run workflow** button; a push to `feat/pr42-ytdlp-migration` that changes `scripts/catalog/import.mjs`, `catalogBuild.mjs`, `youtubeLinks.mjs` or the workflow file starts the import as a **dry run only**: it checks the dump and prints what it would change, but gets no database access and writes nothing. To write, use the **Run workflow** button after the merge. Remove that `push:` trigger after the merge ([release runbook, part 2](release-runbook.md#2-merge-pr-42)).

Set the secrets and variables first. A run uses the values that exist when it starts.

## 3. First import

### 3.1 Start it

- **Actions** > **Catalog import** > **Run workflow** > branch `main` > **Run workflow**. The Discogs replay in [the separate guide](discogs-import.md) can run locally.

### 3.2 How long it takes

It downloads about 7 GB of MusicBrainz data, then about 2 GB more (derived tables and canonical data).
Then about 1.9 GB of AcousticBrainz features: `rhythm` (about 1 GB, has the tempo) and `tonal` (843 MB, has the key), each unpacked to one CSV file of several GB with about 29.4 million rows.
If that download fails, the step shows a warning and the import runs without tempo and key.
Then it asks ListenBrainz for popularity, 1,000 songs per request.
GitHub allows the job up to 340 minutes.
To see progress, open the run > **Import** step. Lines like `popularity 300000/…` appear every 100,000 songs.

### 3.3 Read the summary

Open the finished run. The **Summary** page shows a table:

| Row | What to check |
|---|---|
| Songs | Close to the cap, or lower if fewer songs have YouTube links. |
| With album / length / genre / tempo / key / ListenBrainz listeners | How complete the song details are. |
| Artists | Number of artists, and how many have a YouTube channel. |
| Lists | Top songs, up to 30 genres, one per decade from the 1950s, and new releases. |
| Written to the database | Must say **yes**. "no (dry run)" means nothing was saved (see section 6). |

Below the table is the **Top 25**: `Artist - Title [video ID] listeners`.
These should be famous songs. To check one, open `https://www.youtube.com/watch?v=<video ID>`.
The full report (`catalog-import.json`) is in the **catalog-import** artifact at the bottom of the page.

Then check the data: Atlas > **Data Explorer** > your database. You should see `catalogSongs`, `catalogArtists` and `catalogLists`.

### 3.4 Check the search indexes

The import creates two search indexes. Search on the website needs both.

1. Atlas > **Search & Vector Search** (left menu, under Database).
2. You should see `catalog_songs` (collection `catalogSongs`) and `catalog_artists` (collection `catalogArtists`) in your database.
3. Wait until both show **Ready** (some screens say **Active**). **Building** means wait.

If the **Import** log says `search index catalog_songs not set: …` (or `catalog_artists`), create them by hand:

1. **Create Search Index**. Pick full-text search (not Vector Search) and **JSON Editor**.
2. Index name `catalog_songs`, your database, collection `catalogSongs`. **Next**.
3. Open `scripts/catalog/search-indexes.json`. Copy the value of `"definition"` for that index (the `{ "mappings": … }` block). Replace the editor text with it.
4. **Create Search Index**. Repeat for `catalog_artists` on `catalogArtists`.

Later imports update these indexes on their own.

## 4. Turn it on

### 4.1 Preview first

1. Vercel > the project > **Settings** > **Environment Variables**.
2. Preview has its own database (its `DB_NAME`), which has no catalog. Add `CATALOG_DB_NAME` = the production
   database name (the GitHub variable from 2.4). Tick **Preview** only. Preview then reads the songs, artists and lists
   from production, and still keeps its own accounts, libraries and song requests.
3. Add `CATALOG_SOURCE` = `database`. Tick **Preview** only.
4. **Deployments** > newest Preview of `feat/pr42-ytdlp-migration` > **⋯** > **Redeploy**. Variable changes only reach new deployments.

### 4.2 Test on Preview

Sign in on the Preview site and check each item:

- **Search:** a well-known song and artist. Try one typo too. Under song results you should see "Can't find the song you want?". That line only shows when the catalog is on.
- **Artist page:** open an artist. Top songs show. The picture is a song thumbnail.
- **Radio:** start radio from a song. It mixes songs by the same artist and of the same genre.
- **Lists:** home page cards, and `/youtube-playlist/top`, show songs.
- **Library:** liked songs and playlists still show titles. Songs not in the catalog yet still show a title from YouTube's public oEmbed, which is not stored.
- **Request button:** search for something missing and press **Request this song**. You should see "Requested. We look for new songs every night, so check back in a day or two." Each user can request 20 songs a day. On Preview the request is saved in Preview's own database, which the nightly job does not read, so it is not answered there.
- **Broken video:** if a video was removed, the player shows "Trying another upload of …" and plays another video of the same song.

### 4.3 Production

Production runs this code only after PR #42 is merged to `main`.

1. Vercel: add `CATALOG_SOURCE` = `database` for **Production**. Production needs no `CATALOG_DB_NAME`: the catalog is already in its database.
2. Redeploy the newest Production deployment. Repeat the tests from 4.2 on the live site.

The full step-by-step, with checks and rollback, is in [From PR #42 to production](release-runbook.md).

### 4.4 Roll back

1. Vercel > **Environment Variables**: set `CATALOG_SOURCE` to `youtube`, or delete it, for that environment.
2. Redeploy.

Nothing is deleted. The catalog stays and the jobs keep running.
YouTube mode works without a key, and is more reliable with the website's `YOUTUBE_API_KEY` in Vercel.
One exception: after the cleanup in 5.1, history and saved Jams show no titles in YouTube mode, because the titles are gone.

## 5. After the switch

### 5.1 Remove stored YouTube details (one time)

`scripts/catalog/strip-stored-metadata.mjs` removes YouTube titles, channels and pictures that user data kept forever:

- `userData` song history keeps only `id`, `source` and `playedAt`.
- `jamRooms` saved queues and saved tracks keep only `id`, `queueEntryId` and `queueSource`.
- `userData` followed artists keep their name, ID and date; the picture is emptied (pictures come from the catalog).

Run it only after **Production** runs with `CATALOG_SOURCE=database` and you are happy with it.
If Preview and Production share a database, running it earlier strips titles that Production still shows.

In the repo folder on your computer (run `npm ci` first if packages are not installed). Type the connection string only into your own terminal.

```bash
# macOS / Linux / Git Bash: dry run, only counts
MONGODB_URL='<connection string>' DB_NAME='<database>' node scripts/catalog/strip-stored-metadata.mjs
```

```powershell
# Windows PowerShell: dry run, only counts
$env:MONGODB_URL='<connection string>'; $env:DB_NAME='<database>'
node scripts/catalog/strip-stored-metadata.mjs
```

The dry run prints `userData: N to clean (dry run, add --apply)` twice (history, then followed artists) and once for `jamRooms`.
If the numbers look right, run the same command with `--apply` at the end. It prints `cleaned N of M`.
Running it again is safe: it then finds 0 to clean.

### 5.2 What runs on its own (after the merge)

**Catalog import** (Thursday and Sunday, 07:23 UTC, the day after MusicBrainz publishes a dump):

- Adds and updates songs and artists. Rebuilds all lists.
- Removes songs and artists the new data no longer has. Songs added through requests stay.
- Keeps each song's "dead video" marks from the player. A song with a new video link can play again.

**Catalog requests** (every day, 03:41 UTC), in this order:

1. **The 30-day refresh** comes first, so nothing later can skip it. Songs found through the YouTube API are checked again after 25 days.
   If YouTube still has the video and it can be embedded, its title, artist and length are refreshed. If not, the song is deleted and its request becomes not-found.
   If YouTube cannot be reached, it tries again the next night. Without `YOUTUBE_API_KEY` these songs are deleted at 25 days.
   Any still older than 29 days are deleted even if YouTube cannot be reached (YouTube allows 30).
   Requests answered more than 30 days ago are deleted. The songs they added stay.
2. **Requests:** up to 300 open requests, oldest first, skipping any tried in the last 7 days.
   MusicBrainz first: a match must contain at least 80% of the request's words and have a YouTube link.
   If MusicBrainz has nothing, the official YouTube search: at most 80 searches a night (`CATALOG_YOUTUBE_SEARCHES`), and 3 per user.
   Each request ends as **added** or **not-found**. Without `YOUTUBE_API_KEY`, a song MusicBrainz doesn't have is not-found.
   A request stays open, and is tried again after 7 days, when MusicBrainz or YouTube fails, the YouTube quota is used up, or the user's 3 searches are used.
   If the MusicBrainz search fails, the rest wait for the next night.
3. **Library songs the catalog lacks:** when someone's saved songs or playlists show a song the catalog doesn't have, the website queues its video ID (nothing else).
   The job takes up to 5,000 a night, oldest first (`CATALOG_LIBRARY_IMPORTS`). Songs the catalog has meanwhile leave the queue.
   With `YOUTUBE_API_KEY`, it asks YouTube about the rest (1 quota unit per 50). Embeddable music videos (YouTube's Music category) are added as YouTube API songs, so step 1 refreshes them.
   Other videos leave the queue. Without a key, or if YouTube fails, they wait.
4. **Similar artists** for radio, from ListenBrainz: the most popular artists not filled in the last 30 days, at most 1,500 a night (`CATALOG_SIMILAR_ARTISTS`).

### 5.3 What to watch

- **Actions** tab: any red run of **Catalog import** or **Catalog requests**.
- The import **Summary** each Thursday and Sunday: the song count should stay steady, and the "removed" numbers small.
- The import log line `kept N stale catalogSongs: run has X, database had Y` (or `catalogArtists`). This is the safety guard: the run found over 10% fewer than the database has, so it removed nothing. The old songs stay. If it repeats, see section 6.
- "Popularity stopped early" in the summary, and `not written: popularity is incomplete` in the log. The run fails and writes **nothing**. The database keeps the last good catalog.
- The requests log ends with a line like `{"refreshed":0,"removed":0,"deletedRequests":2,"added":3,"notFound":1,"waiting":0,"errors":0,"library":40,"similar":1500}`. `errors` counts requests that failed on bad data; each is logged and tried again the next night.
- Atlas metrics against the Flex limits (2.1).

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Summary says "Written to the database: no (dry run)", no popularity message | `MONGODB_URL` secret missing or misnamed | Add it (2.3), run the import again. |
| Run is red; summary says "Popularity stopped early" | ListenBrainz failed. Nothing was written. | Wait, then **Re-run jobs** on that run. |
| Log: `kept N stale catalogSongs …` | Over 10% fewer songs than last time: a bad dump, or you lowered `CATALOG_MAX_SONGS` | Bad dump: wait for the next run. Lower cap on purpose: set the repository variable `CATALOG_ALLOW_SHRINK` to `1` for one run (the workflow passes it through), then clear it. |
| Import fails while connecting to MongoDB | Network Access blocks GitHub, or wrong user or password | Check 2.2, update the secret, run again. |
| Log: `search index … not set` | The import could not create the index | Create it in Atlas from `search-indexes.json` (3.4). |
| Summary: "With tempo" or "With key" is 0 | The AcousticBrainz download failed (warning on the **Download AcousticBrainz tempo and key** step), or its CSV has other column names (log: `AcousticBrainz … skipped … Header: …`). Songs keep the tempo and key they had. | Download failed: wait for the next run. Other column names: post the header line to your coding agent. |
| Site search shows no songs | Index missing or not **Ready**, or the site reads another database (Preview without Vercel `CATALOG_DB_NAME`) | Check 3.4 and 4.1. Search results are cached up to 15 minutes. |
| Site still looks like YouTube mode (no "Can't find the song you want?") | Not redeployed, wrong environment ticked, or value not exactly `database` | Fix the variable, redeploy. |
| No **Run workflow** button | The workflow is not on `main` yet | Merge first (2.5). |
| Requests stay open for days | Requests job not running yet (before merge), YouTube quota used up, or the user's 3 searches a night used. An open request is tried again 7 days after its last try. | Check **Actions** > **Catalog requests** and its last log line. |
| A song never plays and has no other video | All its videos are dead; it is hidden from search, artist pages and radio | Nothing to do. It comes back if MusicBrainz adds a new link. |
| History or saved Jams show no titles | Cleanup (5.1) ran and the site is in YouTube mode | Set `CATALOG_SOURCE=database` again and redeploy. |
| Atlas metrics near Flex limits, or slow search | Flex limits reached | Move to M10 (2.1). |

**Still stuck?** Post the link to the failed run, or the exact message, in PR #42 and ask your coding agent.
