import gzip
import json
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

import discogs as d

XML = b"""<masters><master id="42">
 <artists><artist><name>Example, The</name></artist></artists>
 <title>Fixture album</title><year>2017</year>
 <genres><genre>Pop</genre></genres>
 <videos>
  <video src="https://youtu.be/1234567890A" embed="false" duration="175"/>
  <video src="https://www.youtube.com/watch?list=abc&amp;v=1234567890Q" embed="true" duration="190">
   <title>The Example - A song</title>
  </video>
 </videos>
</master></masters>"""


class DiscogsTest(unittest.TestCase):
    def test_only_youtube_video_addresses(self):
        for url in ("https://youtu.be/1234567890Q?t=15",
                    "https://music.youtube.com/watch?list=abc&v=1234567890Q",
                    "https://www.youtube.com/embed/1234567890Q"):
            self.assertEqual(d.video_id(url), "1234567890Q")
        for url in ("https://youtube.com.invalid/watch?v=1234567890Q",
                    "https://youtube.com/watch?v=1234567890Q&v=1234567890A",
                    "https://youtu.be/1234567890QZ", "https://example.com/1234567890Q",
                    "https://notyoutube.com@youtube.com/watch?v=1234567890Q",
                    "https://youtube.com/channel/1234567890Q", "1234567890Q"):
            self.assertIsNone(d.video_id(url))

    def test_pinned_replay_and_corruption_checks(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / "masters.gz"
            archive.write_bytes(gzip.compress(XML))
            digest = d.sha(archive)
            master = ET.fromstring(XML)[0]
            videos = master.findall("videos/video")
            with self.assertRaises(ValueError):
                d.source_row(42, master, videos[0])
            song = d.source_row(42, master, videos[1])
            self.assertEqual(song["artists"], [{"name": "The Example"}])
            self.assertEqual(song["_id"], "1234567890Q")
            self.assertEqual(song["title"], "A song")
            with self.assertRaises(ValueError):
                d.restore(song, {"_id": "fake"}, master)
            song["album"]["title"] = "Fixture album"
            song["title"] = "A Song"
            selected = root / "reviewed.ndjson"
            selected.write_bytes(d.line(song))
            lock = root / "lock.json"
            out = root / "out.ndjson"
            d.freeze(archive, selected, lock, digest)
            d.rebuild(archive, out, lock, digest)
            self.assertEqual(json.loads(out.read_bytes()), song)
            with self.assertRaisesRegex(ValueError, "new output"):
                d.rebuild(archive, out, lock, digest)
            recipe = lock.with_suffix(".selection.gz")
            recipe.write_bytes(recipe.read_bytes() + b"bad")
            with self.assertRaisesRegex(ValueError, "Selection digest"):
                d.rebuild(archive, root / "other", lock, digest)
            archive.write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "Archive digest"):
                d.rebuild(archive, root / "other", lock, digest)
            self.assertFalse((root / "other").exists())

    def test_shipped_selection(self):
        lock = json.loads(d.DEFAULT_LOCK.read_bytes())
        self.assertEqual(lock["archiveSha256"], d.SOURCE_SHA)
        self.assertEqual(lock["selectionSha256"], d.sha(d.DEFAULT_LOCK.with_suffix(".selection.gz")))
        self.assertEqual(lock["count"], 714381)


if __name__ == "__main__":
    unittest.main()
