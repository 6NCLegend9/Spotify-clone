import Foundation

@main
enum CoreChecks {
    static func main() throws {
        let songs = ["ABcd-ef_123", "CDab_ef-234", "efAB-CD_345"].map {
            Track(id: $0, title: $0, artist: "Test artist")
        }
        precondition(songs.unique.count == 3)
        precondition(songs.allSatisfy { $0.source == .youtube && $0.mediaURL == nil && $0.matches("ARTIST") })
        precondition(clockText(65.9) == "1:05" && clockText(-5) == "0:00" && clockText(.nan) == "0:00")
        precondition(Track.validVideoID("ABcd-ef_123"))
        let server = "https://music.example.ts.net:9443"
        precondition(songs[0].streamURL(origin: server)?.absoluteString == server + "/play/ABcd-ef_123/index.m3u8")
        precondition(songs[0].streamURL(origin: nil) == nil)
        for bad in ["http://music.example.ts.net:9443", "https://host.invalid:9443", server + "/admin",
                    "https://user@music.example.ts.net:9443", server + "?query=1", "https://example.ts.net:443"] {
            precondition(songs[0].streamURL(origin: bad) == nil)
        }
        precondition(Track(id: songs[0].id, title: "", artist: "", source: .imported).streamURL(origin: server) == nil)
        for invalid in ["", "1234567890", "123456789012", "1234567890'", "1234567890/", "kasa:0"] {
            precondition(!Track.validVideoID(invalid))
            precondition(Track(id: invalid, title: "", artist: "").streamURL(origin: server) == nil)
        }
        precondition(Track(id: "file:1", title: "", artist: "", source: .imported, file: "../song").mediaURL == nil)
        precondition(RemoteItem.safeImage("https://i.ytimg.com/vi/abc/default.jpg") != nil)
        precondition(RemoteItem.safeImage("https://i.ytimg.com.invalid/img") == nil)
        precondition(RemoteItem.safeImage("http://i.ytimg.com/img") == nil)
        try responses()
        testQueue(songs)
        print("Passed HeyKasa track, playlist, API decoding, persistence and queue checks.")
    }

    static func responses() throws {
        let decoder = JSONDecoder()
        let json = """
        {"sections":{"forYou":{"tracks":[{"id":"ABcd-ef_123","title":" Song ","duration":201,"channel":"Artist"}],
        "playlists":[]},"explore":{"tracks":[],"playlists":[]}},"profile":{"privateSession":true}}
        """
        let feed = try decoder.decode(HomeResponse.self, from: Data(json.utf8))
        let first = feed.sections.forYou.tracks.first?.track
        precondition(first?.title == "Song" && first?.artist == "Artist" && first?.duration == 201)
        precondition(feed.profile?.privateSession == true && feed.sections.explore.tracks.isEmpty)
        let payload = """
        {"success":true,"data":{"playlist":{"_id":"p","name":"Test","songs":["ABcd-ef_123","ABcd-ef_123"],
        "items":[{"entryId":"one","id":"ABcd-ef_123"},{"entryId":"two","id":"ABcd-ef_123"}],"revision":2,
        "user":{"_id":"owner","userName":"A"},"collaborators":["friend",null],"pinned":true}}}
        """
        let playlist = try decoder.decode(Payload<ChangedPlaylist>.self, from: Data(payload.utf8)).data.playlist
        precondition(!playlist.isLocal && playlist.revision == 2 && playlist.items?.last?.entryId == "two")
        let owner = Listener(id: "owner", name: nil, email: nil)
        let friend = Listener(id: "friend", name: nil, email: nil)
        precondition(playlist.owned(by: owner) && playlist.editable(by: owner))
        precondition(!playlist.owned(by: friend) && playlist.editable(by: friend))
        precondition(!playlist.editable(by: nil))
        var saved = Library()
        let keep = ["ABcd-ef_123", "file:1"]
        saved.likes = ["kasa:0"] + keep
        saved.history = keep + ["kasa:1", "file:missing"]
        saved.lastTrack = "kasa:2"
        saved.lastPosition = 42
        saved.playlists = [playlist, Playlist(id: "device:2", name: "Offline", songs: keep + ["kasa:0", "kasa:1", "kasa:2"])]
        saved.privateListening = true
        var restored = try decoder.decode(Library.self, from: JSONEncoder().encode(saved))
        precondition(restored.playlists == saved.playlists && restored.privateListening)
        restored.pruneUnavailableTracks(imports: ["file:1"])
        precondition(restored.likes == keep && restored.history == keep)
        precondition(restored.playlists[0] == playlist && restored.playlists[1].songs == keep)
        precondition(restored.lastTrack == nil && restored.lastPosition == nil)
        restored.lastTrack = "file:1"
        restored.lastPosition = 17
        restored.pruneUnavailableTracks(imports: ["file:1"])
        precondition(restored.lastTrack == "file:1" && restored.lastPosition == 17)
        let guest = try decoder.decode(SessionResponse.self, from: Data("{}".utf8))
        precondition(guest.user == nil)
        let lyrics = try decoder.decode(LyricSheet.self, from: Data(#"{"lines":[{"time":0.5,"text":"Lyrics"}],"synced":true,"instrumental":false}"#.utf8))
        precondition(lyrics.lines.first?.time == 0.5)
    }

    static func testQueue(_ songs: [Track]) {
        var queue = PlaybackQueue()
        precondition(queue.current == nil && !queue.advance(ended: true))
        queue.start(songs, at: -1)
        precondition(queue.current == nil)
        queue.start(songs, at: 1)
        let active = queue.current!
        queue.enqueue(songs[1], next: true)
        let duplicate = queue.upcoming[0]
        precondition(duplicate.track == active.track && duplicate.id != active.id)
        queue.move(duplicate.id, by: -1)
        precondition(queue.current == active)
        queue.move(duplicate.id, by: 1)
        precondition(queue.upcoming.last == duplicate)
        queue.remove(active.id)
        precondition(queue.current == active)
        queue.remove(duplicate.id)
        precondition(queue.entries.count == 3)
        let original = queue.entries
        for _ in 0..<100 {
            queue.toggleShuffle()
            precondition(queue.current == active && queue.index == 0 && queue.shuffled)
            precondition(Set(queue.entries.map(\.id)) == Set(original.map(\.id)))
            queue.toggleShuffle()
            precondition(queue.current == active && queue.entries == original)
        }
        queue.loop = .one
        precondition(queue.advance(ended: true) && queue.current == active)
        precondition(queue.advance(ended: false) && queue.index == 2)
        queue.loop = .off
        precondition(!queue.advance(ended: true) && queue.index == 2)
        queue.loop = .all
        precondition(queue.advance(ended: true) && queue.index == 0)
        queue.previous()
        precondition(queue.index == 2)
        queue.select(active.id)
        precondition(queue.current == active)
        queue.start(songs, at: 2, random: true)
        precondition(queue.current?.track == songs[2] && queue.upcoming.count == 2)
    }
}
