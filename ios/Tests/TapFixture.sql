-- Only used in a temporary simulator project without a local export.
CREATE TABLE artists (n INTEGER PRIMARY KEY, id TEXT, name TEXT, cover TEXT);
CREATE TABLE songs (n INTEGER PRIMARY KEY, id TEXT, title TEXT, channel TEXT, duration INTEGER, artist INTEGER);
CREATE TABLE lists (id TEXT PRIMARY KEY, title TEXT, kind TEXT, cover TEXT);
CREATE TABLE entries (list TEXT, position INTEGER, song INTEGER);
CREATE TABLE credits (artist INTEGER, song INTEGER);
INSERT INTO artists VALUES(1,'artist:nirvana','Nirvana','hTWKbfoikeg');
INSERT INTO songs VALUES(1,'hTWKbfoikeg','Smells Like Teen Spirit','Nirvana',301,1),
                        (2,'vabnZ9-ex7o','Come as You Are','Nirvana',219,1);
INSERT INTO credits VALUES(1,1),(1,2);
INSERT INTO lists VALUES('top','Top songs','top','hTWKbfoikeg'),('new','New releases','new','vabnZ9-ex7o');
INSERT INTO entries VALUES('top',0,1),('top',1,2),('new',0,2);
