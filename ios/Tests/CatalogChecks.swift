import Foundation

@main
enum CatalogChecks {
    static func main() async throws {
        let path = CommandLine.arguments[1]
        let index = CatalogIndex(url: URL(fileURLWithPath: path))
        let source = try await index.snapshot()
        precondition(source.count > 0 && !source.lists.isEmpty)
        let top = source.feed.sections.forYou.tracks
        precondition(!top.isEmpty && !source.feed.sections.explore.tracks.isEmpty)
        let songs = try await index.resolve(top.map(\.id))
        precondition(Set(songs.map(\.id)) == Set(top.map(\.id)))
        let first = songs.first!
        precondition(first.source == .youtube && first.thumbnail != nil)
        let byName = try await index.search(first.title, kind: 0)
        precondition(byName.results.contains { $0.id == first.id })
        let artists = try await index.search(first.artist.components(separatedBy: ", ").first!, kind: 1)
        precondition(!artists.results.isEmpty)
        let fromArtist = try await index.collection(id: first.channelID!, artist: true)
        precondition(fromArtist.tracks.contains { $0.id == first.id })
        let seeds = top.compactMap(\.channelId)
        let known = Set(top.map(\.id))
        let suggestions = try await index.suggestions(artists: seeds + seeds, excluding: known)
        let ids = Set(suggestions.map(\.id))
        precondition(ids.count == suggestions.count && ids.isDisjoint(with: known) && ids.count <= 24)
        let fresh = try await index.suggestions(artists: [], excluding: [])
        precondition(fresh.isEmpty)
        print("Made for you returned \(ids.count) distinct new tracks from the saved catalog.")
        let literal = try await index.search("\" OR 1=1 --", kind: 0)
        precondition(literal.results.count <= 40)
        var entries = 0
        for list in source.lists {
            let hits = try await index.search(list.label, kind: 2)
            precondition(hits.results.contains { $0.id == list.id })
            var seen = Set<String>()
            var token: String?
            var firstPageCount = 0
            repeat {
                let page = try await index.collection(id: list.id, artist: false, page: token)
                if token == nil { firstPageCount = page.catalogTotal ?? page.tracks.count }
                for row in page.tracks {
                    precondition(row.track != nil && seen.insert(row.id).inserted)
                }
                token = page.nextPageToken
            } while token != nil
            precondition(!seen.isEmpty && seen.count == firstPageCount)
            entries += seen.count
        }
        let common = try await index.search("love", kind: 0)
        if let next = common.nextPageToken {
            let second = try await index.search("love", kind: 0, page: next)
            precondition(Set(common.results.map(\.id)).isDisjoint(with: second.results.map(\.id)))
        }
        print("Verified \(source.count) songs, \(source.lists.count) lists, \(entries) list entries, search, artists and paging.")
    }
}
