import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct AudioRecording: Equatable, Sendable {
    enum Provider: String, CaseIterable, Sendable { case youtube = "YouTube", audius = "Audius", jamendo = "Jamendo" }
    let provider: Provider
    let stream: URL
    let page: URL
    let license: URL?
    let credit: String?

    static func key(_ value: String) -> String {
        value.precomposedStringWithCompatibilityMapping.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.union(.nonBaseCharacters).inverted)
            .filter { !$0.isEmpty }.joined(separator: " ")
    }

    static func eligible(_ track: Track) -> Bool {
        let artist = key(track.artist)
        return track.source == .youtube && Track.validVideoID(track.id)
            && (30...1800).contains(track.duration) && track.artist.count <= 120 && track.title.count <= 150
            && !artist.isEmpty && artist != "unknown artist" && !key(track.title).isEmpty
    }

    // A video title may repeat the artist. Remove only that exact prefix,
    // preserving version words, featured guests and remix credits.
    static func trackName(_ title: String, artist: String) -> String {
        for separator in [" - ", " – ", " — "] {
            if let range = title.range(of: separator),
               key(String(title[..<range.lowerBound])) == key(artist) {
                return String(title[range.upperBound...])
            }
        }
        return title
    }

    static func matches(_ song: Track, title: String, artist: String, seconds: Double) -> Bool {
        guard abs(song.duration - seconds) <= 2, key(song.artist) == key(artist) else { return false }
        let name = key(trackName(song.title, artist: song.artist))
        return !name.isEmpty && name == key(trackName(title, artist: artist))
    }

    private typealias Object = [String: Any]
    static func select(_ data: Data, for track: Track, from provider: Provider) -> AudioRecording? {
        guard provider != .youtube else { return nil }
        guard eligible(track), data.count <= 1_048_576,
              let root = try? JSONSerialization.jsonObject(with: data) as? Object,
              let rows = root[provider == .audius ? "data" : "results"] as? [Object] else { return nil }
        var found: AudioRecording?
        for row in rows {
            let match = provider == .audius ? audius(row, track) : jamendo(row, track)
            guard let match else { continue }
            if let found, found.stream != match.stream { return nil }
            found = match
        }
        return found
    }

    private static func audius(_ row: Object, _ song: Track) -> AudioRecording? {
        guard let user = row["user"] as? Object, let artist = user["name"] as? String,
              let title = row["title"] as? String, let duration = row["duration"] as? Double,
              matches(song, title: title, artist: artist, seconds: duration),
              row["is_streamable"] as? Bool == true, row["is_available"] as? Bool == true,
              row["is_stream_gated"] as? Bool == false, row["is_delete"] as? Bool == false,
              row["is_unlisted"] as? Bool == false, user["is_available"] as? Bool == true,
              user["is_deactivated"] as? Bool == false,
              (row["access"] as? Object)?["stream"] as? Bool == true,
              row["stream_conditions"] == nil || row["stream_conditions"] is NSNull,
              row["access_authorities"] == nil || row["access_authorities"] is NSNull,
              let id = row["id"] as? String, id.range(of: #"^[a-zA-Z0-9]{1,32}$"#, options: .regularExpression) != nil,
              let stream = URL(string: "https://api.audius.co/v1/tracks/\(id)/stream?app_name=HeyKasa"),
              let page = URL(string: "https://audius.co/tracks/\(id)") else { return nil }
        let link = (row["permalink"] as? String).flatMap { path -> URL? in
            guard path.range(of: #"^/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil else { return nil }
            return URL(string: "https://audius.co" + path)
        }
        return AudioRecording(provider: .audius, stream: stream, page: link ?? page, license: nil, credit: nil)
    }

    private static func jamendo(_ row: Object, _ song: Track) -> AudioRecording? {
        guard row["source"] as? String == "jamendo", row["category"] as? String == "music",
              let artist = row["creator"] as? String, let title = row["title"] as? String,
              let millis = row["duration"] as? Double,
              matches(song, title: title, artist: artist, seconds: millis / 1000),
              let landing = row["foreign_landing_url"] as? String,
              landing.range(of: #"^https://www\.jamendo\.com/track/[0-9]{1,12}$"#, options: .regularExpression) != nil,
              let page = URL(string: landing), let link = row["url"] as? String,
              link == "https://prod-1.storage.jamendo.com/?trackid=\(page.lastPathComponent)&format=mp32",
              let stream = URL(string: link),
              let code = row["license"] as? String, ["by", "by-sa", "by-nd", "cc0"].contains(code),
              let version = row["license_version"] as? String, ["1.0","2.0","2.5","3.0","4.0"].contains(version),
              let terms = row["license_url"] as? String, let license = URL(string: terms) else { return nil }
        let path = code == "cc0" ? "publicdomain/zero" : "licenses/" + code
        guard terms == "https://creativecommons.org/\(path)/\(version)/" else { return nil }
        let label = code == "cc0" ? "CC0" : "CC " + code.uppercased()
        return AudioRecording(provider: .jamendo, stream: stream, page: page, license: license,
                              credit: "\(title) · \(artist) · \(label) \(version)")
    }
}

// A separate ephemeral client keeps HeyKasa authentication out of provider searches.
@MainActor
protocol RecordingSearch {
    func find(_ track: Track) async -> [AudioRecording]
}

@MainActor
final class AudioSearch: RecordingSearch {
    private let client: URLSession
    private var cooldown: [AudioRecording.Provider: Date] = [:]
    private var cache: [Track: (Date, [AudioRecording])] = [:]

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 3.5
        config.timeoutIntervalForResource = 3.5
        client = URLSession(configuration: config)
    }

    func find(_ track: Track) async -> [AudioRecording] {
        guard AudioRecording.eligible(track), !Task.isCancelled else { return [] }
        if let (expiry, matches) = cache[track], expiry > Date() { return matches }
        async let first = search(.audius, track)
        async let second = search(.jamendo, track)
        let results = await [first, second]
        guard !Task.isCancelled else { return [] }
        let matches = results.compactMap { $0.recording }
        if results.allSatisfy({ $0.success }) {
            if cache.count >= 64 { cache.removeAll(keepingCapacity: true) }
            cache[track] = (Date().addingTimeInterval(300), matches)
        }
        return matches
    }

    private func search(_ provider: AudioRecording.Provider, _ track: Track) async -> (success: Bool, recording: AudioRecording?) {
        if let until = cooldown[provider], until > Date() { return (false, nil) }
        let title = AudioRecording.trackName(track.title, artist: track.artist)
        let base: String, query: [String: String]
        switch provider {
        case .youtube: return (false, nil)
        case .audius:
            base = "https://api.audius.co/v1/tracks/search"
            query = ["query": track.artist + " " + title, "limit": "10", "app_name": "HeyKasa"]
        case .jamendo:
            base = "https://api.openverse.org/v1/audio/"
            query = ["q": title, "creator": track.artist, "source": "jamendo",
                     "license": "by,by-sa,by-nd,cc0", "page_size": "10"]
        }
        var parts = URLComponents(string: base)!
        parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = parts.url else { return (false, nil) }
        var request = URLRequest(url: url)
        request.setValue("HeyKasa/1.0 (https://heykasa.vercel.app)", forHTTPHeaderField: "User-Agent")
        do {
            let (data, response) = try await client.data(for: request)
            guard !Task.isCancelled, let http = response as? HTTPURLResponse else { return (false, nil) }
            if http.statusCode == 429 {
                let wait = Double(http.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 120
                cooldown[provider] = Date().addingTimeInterval(max(60, wait))
            }
            guard http.statusCode == 200 else { return (false, nil) }
            return (true, AudioRecording.select(data, for: track, from: provider))
        } catch { return (false, nil) }
    }
}
