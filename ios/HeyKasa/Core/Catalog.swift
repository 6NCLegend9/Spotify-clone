import Foundation
import SQLite3

struct CatalogSnapshot {
    let count: Int
    let feed: HomeResponse
    let lists: [RemoteItem]
}

/// Only small result pages cross over to the main actor. Songs stay in the read-only index.
actor CatalogIndex {
    private let url: URL?
    private let pageSize = 40
    private let fields = "s.id,s.title,s.channel,s.duration,a.id"
    private let artistJoin = " LEFT JOIN artists a ON a.n=s.artist "
    private enum Failure: Error { case missing, invalid }
    init(url: URL? = Bundle.main.url(forResource: "Catalog", withExtension: "sqlite", subdirectory: "Catalog")
         ?? Bundle.main.url(forResource: "Catalog", withExtension: "sqlite")) {
        self.url = url
    }

    private func rows(_ sql: String, _ args: [String] = []) throws -> [[String]] {
        try Task.checkCancellation()
        guard let url else { throw Failure.missing }
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { throw Failure.invalid }
        var stmt: OpaquePointer?
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { throw Failure.invalid }
        for (i, text) in args.enumerated() {
            let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            guard sqlite3_bind_text(stmt, Int32(i+1), text, -1, copy) == SQLITE_OK else { throw Failure.invalid }
        }
        var result = [[String]]()
        while true {
            try Task.checkCancellation()
            switch sqlite3_step(stmt) {
            case SQLITE_ROW:
                result.append((0..<sqlite3_column_count(stmt)).map {
                    sqlite3_column_text(stmt, $0).map { String(cString: $0) } ?? ""
                })
            case SQLITE_DONE: return result
            default: throw Failure.invalid
            }
        }
    }

    private func song(_ row: [String]) -> RemoteItem {
        RemoteItem(id: row[0], title: row[1], channel: row[2], channelId: row[4].nonempty,
                   duration: Double(row[3]))
    }

    private func card(_ row: [String]) -> RemoteItem {
        RemoteItem(id: row[0], title: row[1],
                   thumbnail: Track.validVideoID(row[2]) ? "https://i.ytimg.com/vi/\(row[2])/hqdefault.jpg" : nil)
    }

    private func list(_ id: String, limit: Int, offset: Int = 0) throws -> [RemoteItem] {
        try rows("SELECT \(fields) FROM entries e JOIN songs s ON s.n=e.song \(artistJoin) WHERE e.list=? ORDER BY e.position LIMIT \(limit) OFFSET \(offset)", [id]).map(song)
    }

    func snapshot() throws -> CatalogSnapshot {
        let count = try rows("SELECT count(*) FROM songs")
        guard let total = Int(count[0][0]), total > 0 else { throw Failure.missing }
        let lists = try rows("""
            SELECT id,title,cover FROM lists ORDER BY
            CASE kind WHEN 'top' THEN 0 WHEN 'new' THEN 1 WHEN 'genre' THEN 2 ELSE 3 END, title COLLATE NOCASE
            """).map(card)
        var top = try list("top", limit: 40)
        if top.isEmpty { top = try rows("SELECT \(fields) FROM songs s \(artistJoin) ORDER BY s.n LIMIT 40").map(song) }
        let fresh = try list("new", limit: 30)
        let picks = try rows("""
            SELECT \(fields) FROM entries e JOIN songs s ON e.song=s.n \(artistJoin)
            WHERE e.list LIKE 'genre:%' AND e.position < 3
            AND e.song NOT IN (SELECT song FROM entries WHERE list='top' AND position < 40)
            GROUP BY s.n ORDER BY min(e.position),s.n LIMIT 30
            """).map(song)
        let sections = HomeResponse.Sections(forYou: .init(tracks: top, playlists: lists),
                                             explore: .init(tracks: picks, playlists: []), newReleases: fresh)
        return CatalogSnapshot(count: total, feed: HomeResponse(sections: sections, basis: "popular", profile: nil), lists: lists)
    }

    private func offset(_ page: String?) -> Int {
        guard let page, page.hasPrefix("local:"), let n = Int(page.dropFirst(6)), (0...10_000_000).contains(n) else { return 0 }
        return n
    }

    func search(_ query: String, kind: Int, page: String? = nil) throws -> SearchResponse {
        let start = offset(page)
        let range = " LIMIT \(pageSize+1) OFFSET \(start)"
        let items: [RemoteItem]
        if kind == 2 {
            items = try rows("SELECT id,title,cover FROM lists WHERE instr(lower(title),lower(?))>0 ORDER BY length(title),id" + range, [query]).map(card)
        } else {
            // Quote tokens so punctuation and FTS operators cannot change the query.
            let words = query.prefix(100).split { !$0.isLetter && !$0.isNumber }
            let expression = words.prefix(16).map { "\"\($0)\"*" }.joined(separator: " AND ")
            guard !expression.isEmpty else { return SearchResponse(results: [], nextPageToken: nil) }
            do {
                if kind == 1 {
                    items = try rows("""
                        SELECT a.id,a.name,a.cover FROM artists_fts f JOIN artists a ON a.n=f.rowid
                        WHERE artists_fts MATCH ? ORDER BY f.rowid
                        """ + range, [expression]).map(card)
                } else {
                    items = try rows("""
                        SELECT \(fields) FROM songs_fts f JOIN songs s ON s.n=f.rowid \(artistJoin)
                        WHERE songs_fts MATCH ? ORDER BY f.rowid
                        """ + range, [expression]).map(song)
                }
            } catch Failure.invalid {
                // A system SQLite build without FTS5 can still browse the same database.
                if kind == 1 {
                    items = try rows("SELECT id,name,cover FROM artists WHERE instr(lower(name),lower(?))>0 ORDER BY n" + range, [query]).map(card)
                } else {
                    items = try rows("SELECT \(fields) FROM songs s \(artistJoin) WHERE instr(lower(s.title||' '||s.channel),lower(?))>0 ORDER BY s.n" + range, [query]).map(song)
                }
            }
        }
        return SearchResponse(results: Array(items.prefix(pageSize)), nextPageToken: items.count > pageSize ? "local:\(start+pageSize)" : nil)
    }

    func collection(id: String, artist: Bool, page: String? = nil) throws -> CollectionResponse {
        let start = offset(page)
        let items: [RemoteItem]
        if artist {
            items = try rows("""
                SELECT \(fields) FROM artists x JOIN credits c ON c.artist=x.n JOIN songs s ON s.n=c.song \(artistJoin)
                WHERE x.id=? ORDER BY c.song LIMIT \(pageSize+1) OFFSET \(start)
                """, [id]).map(song)
        } else {
            items = try list(id, limit: pageSize+1, offset: start)
        }
        var total: Int?
        if !artist && start == 0 && items.count > pageSize {
            let count = try rows("SELECT count(DISTINCT song) FROM entries WHERE list=?", [id])
            total = Int(count[0][0])
        }
        return CollectionResponse(tracks: Array(items.prefix(pageSize)),
                                  nextPageToken: items.count > pageSize ? "local:\(start+pageSize)" : nil,
                                  catalogTotal: total)
    }

    /// Alternate artists so a single long discography cannot fill the first shelf.
    func suggestions(artists: [String], excluding known: Set<String>) throws -> [Track] {
        var seenArtists = Set<String>()
        var candidates = [[Track]]()
        for artist in artists where !artist.isEmpty && seenArtists.insert(artist).inserted {
            let tracks = try collection(id: artist, artist: true).tracks.compactMap(\.track)
                .filter { !known.contains($0.id) }
            if !tracks.isEmpty { candidates.append(tracks) }
            if seenArtists.count == 8 { break }
        }
        var seen = known
        var picks = [Track]()
        for rank in 0..<(candidates.map(\.count).max() ?? 0) {
            for group in candidates where group.indices.contains(rank) && seen.insert(group[rank].id).inserted {
                picks.append(group[rank])
                if picks.count == 24 { return picks }
            }
        }
        return picks
    }

    func resolve(_ ids: [String]) throws -> [Track] {
        var found = [Track]()
        for i in stride(from: 0, to: ids.count, by: 100) {
            let batch = Array(ids[i..<min(i + 100, ids.count)])
            let slots = Array(repeating: "?", count: batch.count).joined(separator: ",")
            found += try rows("SELECT \(fields) FROM songs s \(artistJoin) WHERE s.id IN (\(slots))", batch).compactMap { song($0).track }
        }
        return found
    }
}
