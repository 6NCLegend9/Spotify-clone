# Rebuilding the Discogs catalog

The MusicBrainz workflow and the Discogs import are separate. A scheduled MusicBrainz run alone cannot restore the additional records.

## Where the video IDs come from

Discogs contributors [attach YouTube links to releases](https://support.discogs.com/hc/en-us/articles/360013316433-How-To-Add-YouTube-Videos-To-Release-And-Artist-Pages). The input is the [December 2026 Discogs masters export](https://data.discogs.com/?prefix=data%2F2026%2F), specifically `discogs_20261201_masters.xml.gz`. Each selected `<master id="…">` has a `<videos>` section. The parser reads each `<video src="…" embed="true" duration="…">` and takes the 11-character ID from the YouTube watch, embed or short URL. For example, master `42536` supplies video `MjpAmPoqSB0` for “Blues For Meister” by Red Hot Chili Peppers. The song stores that video ID as `_id`, the master number as `discogsMasterId`, and `discogs` as its source.

The replay reads the public XML locally. It never downloads videos, searches YouTube or requires a YouTube API key. The link is a community attribution. An embedded video can later become unavailable or have regional restrictions.

## What the selection preserves

The historical batches accepted distributor audio credits, matching single titles, or tracks whose video title identified the credited performer. Candidate checks included existing primary and alternate video IDs, normalized artist and title comparisons, duration, non-music filters and available evidence of reissues. Recent batches used the Discogs master release year, checked against earlier links, credits and release references. A master year can differ from the original recording date.

The repository pins those decisions so a changed catalog, a later metadata correction or a different response to a playback check cannot silently change the replay.

- [discogs-20261201.json](../scripts/catalog/discogs-20261201.json) records SHA-256 digests for the source, selection and rebuilt songs.
- `discogs-20261201.selection.gz` contains one JSON line per selected master. Each entry identifies the master, the zero-based positions in its video list, and only the metadata differences needed to reproduce the reviewed rows. A true album flag reuses the master title. The importer derives the video ID, duration and master ID from the verified source on every run.
- `credits-20261214.json.gz` holds public artist credits and a separate, optional set of Wikidata facts. The profile map is keyed by MusicBrainz artist ID. Its values are the public name, genres and initial song count. The Wikidata rows contain the item ID, matching MusicBrainz recording ID, video ID, title, artist credits, publication year, optional duration and genres. Artist links use [Wikidata Discogs IDs](https://www.wikidata.org/wiki/Property:P1953) and [MusicBrainz artist IDs](https://www.wikidata.org/wiki/Property:P434). The optional rows use [Wikidata video IDs](https://www.wikidata.org/wiki/Property:P1651) and a publication year checked against [MusicBrainz recording dates](https://musicbrainz.org/doc/MusicBrainz_API/Search).

The pinned expansion is **714,381 Discogs songs** and **1,234 optional Wikidata songs**. The Discogs selection includes the 212,091 historical additions already present at 500,000. The later additions include 67,452 Discogs records from the 2020+ pass and 434,838 from the 2010+ pass. The latter two passes and the Wikidata supplement retain year fields. The historical set includes older songs and some missing years. Name-only credits work in song search but have no linked artist page.

## Rebuild and verify offline

Use Python 3.11 or newer and the project's Node.js 22 dependencies. Download the exact [masters archive](https://data.discogs.com/?download=data%2F2026%2Fdiscogs_20261201_masters.xml.gz) and keep it for future restores. From the repository root, with the archive in `artifacts/`, run the following commands.

```sh
python scripts/catalog/discogs.py rebuild artifacts/discogs_20261201_masters.xml.gz artifacts/discogs.ndjson
node scripts/catalog/import-discogs.mjs artifacts/discogs.ndjson --with-wikidata
```

The first command checks all three hashes and refuses to overwrite an existing output. The second validates all rows against the current application schemas without opening a database connection. Omit `--with-wikidata` to process just the Discogs selection and the added profiles it uses. Use `python3` where that is the Python executable.

## Restore to MongoDB

Start with the MusicBrainz catalog and its artist profiles. Confirm the target database, available space and whether a scheduled import is running. Supply `MONGODB_URL` and an explicit `CATALOG_DB_NAME` or `DB_NAME` in the process environment. Keep credentials out of the repository. To add the full selection, run the same verified input with the write flag.

```sh
node scripts/catalog/import-discogs.mjs artifacts/discogs.ndjson --with-wikidata --apply
```

The importer inserts missing songs and related public artist profiles in bounded batches. It skips existing video IDs and alternate IDs, verifies inserted IDs, and preserves existing playback flags, artist statistics and user data. An interruption can leave a partial batch. Rerun the same command to resume. Wait for Atlas Search to index new rows. Home lists, offline mobile bundles and the scheduled MusicBrainz job are unchanged.

On the original 287,909-song MusicBrainz baseline with 77,583 profiles, the full replay gives 1,003,524 songs and 85,500 artist profiles. A different baseline or later additions can change the total. The hashes cover the selected expansion. They do not freeze the changing MusicBrainz baseline, account data or runtime timestamps.

## Maintaining the selection

The [Python importer](../scripts/catalog/discogs.py) also supports `freeze` for an independently reviewed set of public Discogs rows from this export. It requires the pinned source digest, checks every selected video against its master and rejects unexpected fields. Use a new lock path. Do not feed it user records, account exports, credentials, playback history or raw database dumps.

```sh
python scripts/catalog/discogs.py freeze artifacts/discogs_20261201_masters.xml.gz artifacts/reviewed.ndjson --lock artifacts/reviewed.json
python scripts/catalog/discogs.py rebuild artifacts/discogs_20261201_masters.xml.gz artifacts/check.ndjson --lock artifacts/reviewed.json
python -B scripts/catalog/test_discogs.py
node --test scripts/check-discogs-import.mjs
```

The published [MongoDB importer](../scripts/catalog/import-discogs.mjs) accepts only the checked-in selection's output digest. A different export needs a new reviewed source hash, a matching selection, updated credit data where applicable and new verification tests. CI uses a tiny local fixture and verifies the pinned files without contacting MongoDB or downloading the archive.
