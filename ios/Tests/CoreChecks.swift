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
        for invalid in ["", "1234567890", "123456789012", "1234567890'", "1234567890/", "kasa:0"] {
            precondition(!Track.validVideoID(invalid))
        }
        precondition(Track(id: "file:1", title: "", artist: "", source: .imported, file: "../song").mediaURL == nil)
        precondition(RemoteItem.safeImage("https://i.ytimg.com/vi/abc/default.jpg") != nil)
        precondition(RemoteItem.safeImage("https://i.ytimg.com.invalid/img") == nil)
        precondition(RemoteItem.safeImage("http://i.ytimg.com/img") == nil)
        try responses()
        testQueue(songs)
        try testMixedLibrary()
        print("Passed HeyKasa track, playlist, API decoding, persistence and queue checks.")
    }

    static func testMixedLibrary() throws {
        let file = "file:1"
        let current = ["B", file, "A"]
        precondition(Library.mergedIDs(current, ["B", "A"]) == current)
        let updated = Library.mergedIDs(current, ["C", "B", "B", "A"])
        precondition(updated == ["C", "B", file, "A"])
        precondition(Library.mergedIDs(updated, ["C", "B", "A"]) == updated)
        precondition(Library.mergedIDs([file, "A"], ["B", "A"]) == ["B", file, "A"])
        var library = Library()
        library.likes = [file, "A"]
        library.importLikes = [file: Date()]
        let response = #"{"favourites":["A","B","C"],"favouriteAddedAt":{"A":null,"B":"2020-01-01T00:00:00Z","C":"2099-01-01T00:00:00.000Z"}}"#
        let favourites = try JSONDecoder().decode(Favourites.self, from: Data(response.utf8))
        library.mergeLikes(favourites)
        precondition(library.likes == ["C", file, "B", "A"])
        library.history = (1...100).map { "file:\($0)" }
        library.mergeHistory([RemoteItem(id: "B"), RemoteItem(id: "A")])
        precondition(library.history.count == 100 && library.history.prefix(2) == ["B", "A"])
        library.recordPlay(Track(id: file, title: "Imported", artist: "Artist", source: .imported))
        let saved = try JSONEncoder().encode(library)
        library = try JSONDecoder().decode(Library.self, from: saved)
        precondition(library.importPlays?[file] != nil)
        library.mergeLikes(favourites)
        precondition(library.importLikes?[file] != nil && library.likes == ["C", file, "B", "A"])
        library.mergeHistory([RemoteItem(id: "A", playedAt: "2099-01-01T00:00:00.000Z"),
                              RemoteItem(id: "B", playedAt: "2000-01-01T00:00:00Z")])
        precondition(library.history.prefix(3) == ["A", file, "B"])
        library.pruneUnavailableTracks(imports: [])
        precondition(library.importPlays?.isEmpty == true)
        precondition(library.importLikes?.isEmpty == true)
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
        let file = Track(id: "file:test", title: "Local", artist: "Test", source: .imported)
        var files = PlaybackQueue()
        files.start([file, songs[0], file, songs[1], file], at: 1, random: true)
        let playing = files.current
        files.forget(trackID: file.id)
        files.toggleShuffle()
        precondition(files.current == playing && files.entries.map(\.track) == Array(songs.prefix(2)))
        files.start([file, songs[0], file, songs[1]], at: 1)
        files.forget(trackID: file.id)
        precondition(files.current?.track == songs[0] && files.index == 0 && files.entries.count == 2)
        files.start([songs[0], file, file, songs[2]], at: 1)
        files.forget(trackID: file.id)
        precondition(files.current?.track == songs[2])
        files.start([file], at: 0)
        files.loop = .all
        precondition(!files.forget(trackID: file.id))
        precondition(files.current == nil && files.entries.isEmpty)
        for mode in [PlaybackQueue.Loop.all, .off, .one] {
            files.start([file, songs[0], songs[1], file, file], at: 3)
            files.loop = mode
            let playable = files.forget(trackID: file.id)
            precondition(playable == (mode == .all))
            precondition(files.current?.track == songs[mode == .all ? 0 : 1])
        }
        var queue = PlaybackQueue()
        precondition(queue.current == nil && !queue.advance(ended: true))
        queue.start(songs, at: -1)
        precondition(queue.current == nil)
        queue.start(songs, at: 1)
        precondition(queue.nextAudioTrack?.id == songs[2].id)
        queue.loop = .one
        precondition(queue.nextAudioTrack == nil)
        queue.loop = .off
        let active = queue.current!
        queue.enqueue(songs[1], next: true)
        precondition(queue.nextAudioTrack == nil)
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
            precondition(queue.current == active && queue.index == 1 && queue.shuffled)
            precondition(queue.upcoming == [original[2]])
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
        queue.start(songs + songs + songs + songs, at: 7)
        let before = queue.entries
        queue.toggleShuffle()
        precondition(queue.entries.prefix(8) == before.prefix(8))
        precondition(Set(queue.upcoming.map(\.id)) == Set(before.dropFirst(8).map(\.id)))
        queue.toggleShuffle()
        precondition(queue.entries == before && queue.index == 7)
        queue.start(songs, at: 2)
        queue.toggleShuffle()
        precondition(queue.upcoming.isEmpty && queue.index == 2)
    }
}
