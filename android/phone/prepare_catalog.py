"""Build the private Android asset from the iPhone export. Requires Python with SQLite."""
import hashlib
import sqlite3
from pathlib import Path

here = Path(__file__).resolve().parent
source = here.parents[1] / 'ios/HeyKasa/Resources/Catalog/Catalog.sqlite'
target = here / 'build/phone-index/Catalog.sqlite'
target.parent.mkdir(parents=True, exist_ok=True)
temp = target.with_suffix('.tmp')
temp.unlink(missing_ok=True)
with sqlite3.connect(source.as_uri()+'?mode=ro', uri=True) as original, sqlite3.connect(temp) as db:
    original.backup(db)
    # Android's platform SQLite includes FTS4, while the iPhone export uses FTS5.
    for table, cols in [('songs', 'title,channel'), ('artists', 'name')]:
        db.execute(f'DROP TABLE {table}_fts')
        db.execute(f"""CREATE VIRTUAL TABLE {table}_fts USING fts4({cols},
                      content='{table}', tokenize=unicode61 "remove_diacritics=1")""")
        db.execute(f"INSERT INTO {table}_fts({table}_fts) VALUES('rebuild')")
    db.commit()
    db.execute("VACUUM")
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    for table in ('songs','lists','entries','artists','credits'):
        assert original.execute(f'select count(*) from {table}').fetchone() == db.execute(f'select count(*) from {table}').fetchone()
    print('Indexed', db.execute('SELECT count(*) FROM songs').fetchone()[0], 'songs')
    assert db.execute("SELECT 1 FROM songs_fts WHERE songs_fts MATCH 'nirvan*' LIMIT 1").fetchone()
db.close()
temp.replace(target)
print('Android asset digest',hashlib.sha256(target.read_bytes()).hexdigest())
