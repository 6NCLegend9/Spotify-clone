import Foundation

enum Source: String, Codable { case imported, youtube }

struct Track: Identifiable, Hashable, Codable {
    let id: String
    let title: String
    let artist: String
    var duration: Double = 0
    var source: Source = .youtube
    var file: String?
    var artwork: String?
    var channelID: String?

    static func validVideoID(_ id: String) -> Bool {
        id.utf8.count == 11 && id.utf8.allSatisfy { byte in
            (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || byte == 45 || byte == 95
        }
    }

    var mediaURL: URL? {
        guard source == .imported, let file, file == (file as NSString).lastPathComponent else { return nil }
        return Disk.music.appendingPathComponent(file)
    }

    var thumbnail: URL? {
        guard source == .youtube else { return nil }
        return RemoteItem.safeImage(artwork) ?? URL(string: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg")
    }

    func matches(_ text: String) -> Bool {
        text.isEmpty || title.localizedCaseInsensitiveContains(text) || artist.localizedCaseInsensitiveContains(text)
    }
}

struct RemoteItem: Decodable, Identifiable, Hashable {
    let id: String
    var title: String?
    var channel: String?
    var channelId: String?
    var thumbnail: String?
    var duration: Double?
    var playedAt: String?
    var label: String { title?.trimmed.nonempty ?? channel?.trimmed.nonempty ?? "Untitled" }
    var track: Track? {
        guard Track.validVideoID(id) else { return nil }
        return Track(id: id, title: label, artist: channel?.nonempty ?? "Unknown artist",
                     duration: duration ?? 0, artwork: thumbnail, channelID: channelId)
    }

    static func safeImage(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), url.scheme == "https",
              let host = url.host?.lowercased(), ["i.ytimg.com","yt3.ggpht.com","yt3.googleusercontent.com","lh3.googleusercontent.com"].contains(host)
        else { return nil }
        return url
    }
}

struct HomeResponse: Decodable {
    struct Shelf: Decodable { let tracks: [RemoteItem]; let playlists: [RemoteItem] }
    struct Sections: Decodable {
        let forYou: Shelf
        let explore: Shelf
        let newReleases: [RemoteItem]?
    }
    struct Profile: Decodable { let privateSession: Bool? }
    let sections: Sections
    let basis: String?
    let profile: Profile?
}

struct Artist: Codable, Identifiable, Hashable {
    let name: String
    let channelId: String?
    let thumbnail: String?
    var id: String { channelId?.nonempty ?? name.lowercased() }
    var item: RemoteItem { RemoteItem(id: id, title: name, thumbnail: thumbnail) }
}

struct Playlist: Identifiable, Codable, Hashable {
    struct Entry: Codable, Hashable { let id: String; let entryId: String }

    // The API returns either the ID or a populated public profile.
    struct Member: Codable, Hashable {
        let id: String
        enum CodingKeys: String, CodingKey { case id = "_id" }
        init(from decoder: Decoder) throws {
            if let raw = try? decoder.singleValueContainer().decode(String.self) { id = raw }
            else { id = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .id) }
        }
    }
    let id: String
    var name: String
    var songs: [String]
    var items: [Entry]?
    var revision: Int?
    var pinned: Bool?
    var visibility: String?
    var user: Member?
    var collaborators: [Member?]?
    var isLocal: Bool { id.hasPrefix("device:") }
    func owned(by listener: Listener?) -> Bool {
        isLocal || (listener != nil && listener?.id == user?.id)
    }
    func editable(by listener: Listener?) -> Bool {
        owned(by: listener) || (listener != nil && collaborators?.contains { $0?.id == listener?.id } == true)
    }
    enum CodingKeys: String, CodingKey {
        case id = "_id", name, songs, items, revision, pinned, visibility, user, collaborators
    }
}

struct Listener: Decodable, Equatable {
    let id: String
    let name: String?
    let email: String?
    var label: String { name?.trimmed.nonempty ?? email?.components(separatedBy: "@").first ?? "Listener" }
}

struct LyricSheet: Decodable {
    struct Line: Decodable { let time: Double; let text: String }
    let lines: [Line]
    let synced: Bool
    let instrumental: Bool
}

struct CollectionResponse: Decodable {
    let tracks: [RemoteItem]
    let nextPageToken: String?
    var catalogTotal: Int?
}
struct SearchResponse: Decodable { let results: [RemoteItem]; let nextPageToken: String? }
struct Payload<Value: Decodable>: Decodable { let data: Value }
struct Favourites: Decodable {
    let favourites: [String]
    var favouriteAddedAt: [String: String?]?
}
struct Playlists: Decodable { let playlists: [Playlist] }
struct ChangedPlaylist: Decodable { let playlist: Playlist }
struct Following: Decodable { let artists: [Artist] }
struct SessionResponse: Decodable { let user: Listener? }
struct Acknowledgement: Decodable { let success: Bool }

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var nonempty: String? { isEmpty ? nil : self }
}

func clockText(_ seconds: Double) -> String {
    let t = seconds.isFinite ? Int(min(max(seconds, 0), 86_400_000)) : 0
    return String(format: "%d:%02d", t / 60, t % 60)
}

extension Array where Element == Track {
    var unique: [Track] {
        var seen = Set<String>()
        return filter { seen.insert($0.id).inserted }
    }
}

struct Library: Codable {
    var likes: [String] = []
    var history: [String] = []
    var playlists: [Playlist] = []
    var followed: [Artist] = []
    var recentSearches: [String] = []
    var lastTrack: String?
    var lastPosition: Double?
    var privateListening = false
    var savedMetadata: [Track]?
    var importPlays: [String: Date]?
    var importLikes: [String: Date]?

    mutating func recordPlay(_ track: Track) {
        history = Array(([track.id] + history.filter { $0 != track.id }).prefix(100))
        if track.source == .imported {
            if importPlays == nil { importPlays = [:] }
            importPlays?[track.id] = Date()
        }
        prunePlayDates()
    }

    private mutating func prunePlayDates() {
        guard importPlays != nil else { return }
        let retained = Set(history)
        importPlays = importPlays?.filter { retained.contains($0.key) }
    }

    private static func dates(_ entries: [(String, String?)]) -> [String: Date] {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions.insert(.withFractionalSeconds)
        let plain = ISO8601DateFormatter()
        var dates: [String: Date] = [:]
        for (id, value) in entries where dates[id] == nil {
            if let value {
                dates[id] = formatter.date(from: value) ?? plain.date(from: value)
            }
        }
        return dates
    }

    mutating func mergeLikes(_ data: Favourites) {
        let dates = Self.dates((data.favouriteAddedAt ?? [:]).map { ($0.key, $0.value) })
        likes = Self.mergedIDs(likes, Array(data.favourites.reversed()), localDates: importLikes ?? [:],
                               remoteDates: dates)
    }

    mutating func mergeHistory(_ rows: [RemoteItem]) {
        let dates = Self.dates(rows.map { ($0.id, $0.playedAt) })
        history = Array(Self.mergedIDs(history, rows.map(\.id), localDates: importPlays ?? [:],
                                       remoteDates: dates).prefix(100))
        prunePlayDates()
    }

    // Preserve the server order. For undated likes and old libraries, keep each
    // import behind new arrivals and the surviving tracks that preceded it.
    static func mergedIDs(_ current: [String], _ remote: [String],
                          localDates: [String: Date] = [:], remoteDates: [String: Date] = [:]) -> [String] {
        var seen = Set<String>()
        let synced = remote.filter { seen.insert($0).inserted }
        let ranks = Dictionary(uniqueKeysWithValues: synced.enumerated().map { ($0.element, $0.offset) })
        let known = Set(current)
        var boundary = synced.prefix { !known.contains($0) }.count
        var cursor = 0
        var result: [String] = []
        for id in current {
            if let rank = ranks[id] { boundary = max(boundary, rank + 1) }
            guard id.hasPrefix("file:"), seen.insert(id).inserted else { continue }
            while cursor < synced.count {
                let next = synced[cursor]
                if let local = localDates[id], let date = remoteDates[next] {
                    if date < local { break }
                } else if cursor >= boundary { break }
                result.append(next)
                cursor += 1
            }
            result.append(id)
        }
        return result + synced.dropFirst(cursor)
    }

    /// Builds 1 and 2 stored sample IDs alongside real songs in local libraries.
    mutating func pruneUnavailableTracks(imports: Set<String>) {
        let retired: Set<String> = ["kasa:0", "kasa:1", "kasa:2"]
        func missing(_ id: String) -> Bool {
            retired.contains(id) || (id.hasPrefix("file:") && !imports.contains(id))
        }
        likes.removeAll(where: missing)
        importLikes = importLikes?.filter { imports.contains($0.key) && likes.contains($0.key) }
        history.removeAll(where: missing)
        prunePlayDates()
        savedMetadata?.removeAll { missing($0.id) }
        for i in playlists.indices where playlists[i].isLocal {
            playlists[i].songs.removeAll(where: missing)
            playlists[i].items?.removeAll { missing($0.id) }
        }
        if let id = lastTrack, missing(id) {
            lastTrack = nil
            lastPosition = nil
        }
    }
}

enum Disk {
    static let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("HeyKasa", isDirectory: true)
    static let music = root.appendingPathComponent("Music", isDirectory: true)
    static func read<T: Decodable>(_ name: String, fallback: T) -> T {
        guard let data = try? Data(contentsOf: root.appendingPathComponent(name)),
              let value = try? JSONDecoder().decode(T.self, from: data) else { return fallback }
        return value
    }
    static func save<T: Encodable>(_ value: T, as name: String) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: root.appendingPathComponent(name), options: .atomic)
    }
}
