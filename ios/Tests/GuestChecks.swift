// Linux test target only. Keep application state and the catalog real, while
// replacing Apple-only types, network requests and physical playback.
#if os(Linux)
  import Foundation
  protocol ObservableObject {}
  @propertyWrapper struct Published<T> { var wrappedValue: T }
  // Isolated test data only. Give the mock listener its own library file.
  enum SHA256 { static func hash(data: Data) -> [UInt8] { Array(data) } }
  enum KasaError: Error {
    case message(String)
    case expired, unavailable
  }
  @MainActor class Service {
    var remote: [RemoteItem]?
    var identityUnavailable = false
    var hasSessionCookie = false
    var favourites: Favourites?
    var lookupSizes: [Int] = []
    var beforeHistoryReply: (() -> Void)?
    var profile: HomeResponse.Profile? = .init(privateSession: false)
    func identity() async throws -> Listener? {
      if identityUnavailable { throw KasaError.unavailable }
      return remote == nil ? nil : Listener(id: "sync-test", name: nil, email: nil)
    }
    func get<T>(_ url: String, _ q: [String: String] = [:]) async throws -> T {
      guard let rows = remote else { throw KasaError.unavailable }
      switch url {
      case "recommendations":
        let shelf = HomeResponse.Shelf(tracks: rows, playlists: [])
        return HomeResponse(sections: .init(forYou: shelf, explore: shelf, newReleases: []),
                            basis: "popular", profile: profile) as! T
      case "favourite": return Payload(data: favourites ?? Favourites(favourites: rows.map(\.id).reversed())) as! T
      case "userPlaylists": return Payload(data: Playlists(playlists: [])) as! T
      case "followedArtists": return Following(artists: []) as! T
      case "history":
        beforeHistoryReply?()
        return Payload(data: rows) as! T
      default: throw KasaError.unavailable
      }
    }
    func change<T>(_ url: String, _ fields: [String: Any], method: String = "POST") async throws
      -> T
    {
      guard remote != nil && url == "history" else { fatalError("Unexpected mutation") }
      return Acknowledgement(success: true) as! T
    }
    func songs(_ ids: [String]) async throws -> [Track] {
      guard let favourites, ids.allSatisfy(favourites.favourites.contains) else { fatalError("Unexpected network lookup") }
      lookupSizes.append(ids.count)
      return ids.map { Track(id: $0, title: $0, artist: "Fixture") }
    }
    func reset() throws {}
    func logout() async throws {}
    func login(email: String, password: String) async throws -> Listener {
      throw KasaError.unavailable
    }
  }
  extension Track {
    static func importAudio(_ url: URL) async throws -> Track { throw KasaError.unavailable }
  }
  class Playback {
    init(api: Service) {}
    var queue = PlaybackQueue()
    var allowAudioSearch: () -> Bool = { true }
    var didStart: ((Track) -> Void)?
    var isLiked: ((Track) -> Bool)?
    var setLiked: ((Track, Bool) async -> Void)?
    func refreshLike() {}
    func refreshNextAudio() {}
    var position = 0.0
    var song: Track? { queue.current?.track }
    func start(_ songs: [Track], at index: Int, shuffle: Bool) {
      queue.start(songs, at: index, random: shuffle)
      didStart?(songs[index])
    }
    func restore(_ song: Track, position: Double) { fatalError("No imported tracks in guest data") }
    func enqueue(_ t: Track, next: Bool) { queue.enqueue(t, next: next) }
    func clear() { queue = PlaybackQueue() }
    func forgetImport(_ id: String) { queue.forget(trackID: id) }
  }

  @main enum GuestChecks {
    @MainActor static func main() async throws {
      precondition(
        Disk.root.path.hasPrefix(ProcessInfo.processInfo.environment["XDG_DATA_HOME"]! + "/"))
      let store = MusicStore()
      await store.boot()
      precondition(
        store.offline && store.usingSnapshot && store.searchOnDevice && store.user == nil)
      let songs = store.popular
      precondition(songs.count > 2)
      let chart = RemoteItem(id: "top", title: "Top songs")
      let first = try await store.collection(chart, artist: false, page: nil)
      let complete = try await store.completeCollection(
        chart, artist: false, loaded: first.tracks.compactMap(\.track), next: first.nextPageToken)
      precondition(!complete.isEmpty && complete == complete.unique)
      if first.nextPageToken != nil {
        precondition(complete.count > first.tracks.count && complete.count == first.catalogTotal)
      }
      for mix in [false, true] {
        var queue = PlaybackQueue()
        queue.start(complete, at: 0, random: mix)
        precondition(Set(queue.entries.map(\.track)) == Set(complete))
      }
      print("Passed full collection and shuffle with \(complete.count) tracks.")
      let a = songs[0]
      let b = songs[1]
      let c = songs[2]
      let artists = try await store.search(
        a.artist.components(separatedBy: ", ")[0], kind: 1, page: nil)
      let artist = artists.results[0]
      await store.follow(artist)
      precondition(store.library.followed.first?.id == artist.id)
      let byArtist = try await store.collection(artist, artist: true, page: nil)
      precondition(!byArtist.tracks.isEmpty)
      await store.follow(artist)
      precondition(store.library.followed.isEmpty)
      store.rememberSearch("One")
      store.rememberSearch("Two")
      store.rememberSearch("One")
      precondition(store.library.recentSearches == ["One", "Two"])
      store.clearSearches()
      precondition(store.library.recentSearches.isEmpty)
      print(
        "Passed guest boot, offline fallback, artist, follow/unfollow and recent search checks.")
      store.panel = .likes
      store.play(songs, 0)
      precondition(store.panel == nil && store.player.song == a && store.history == [a])
      store.queue(b, next: true)
      store.queue(c)
      precondition(
        store.player.queue.upcoming.first?.track == b
          && store.player.queue.upcoming.last?.track == c)
      await store.toggleLike(a)
      precondition(store.liked == [a] && store.player.isLiked?(a) == true)
      await store.player.setLiked?(a, false)
      precondition(store.liked.isEmpty && store.player.isLiked?(a) == false)
      await store.player.setLiked?(a, true)
      await store.player.setLiked?(a, true)
      precondition(store.liked == [a])
      store.setPrivate(true)
      store.play(songs, 1)
      store.rememberSearch("No logging")
      store.checkpoint()
      precondition(
        store.history == [a] && store.library.recentSearches.isEmpty
          && store.library.lastTrack == nil)
      store.setPrivate(false)
      store.play(songs, 2)
      precondition(store.history == [c, a] && store.library.lastTrack == c.id)
      let picks = try await store.suggestions(
        artists: [a.channelID!, c.channelID!], excluding: [a.id, c.id])
      precondition(!picks.isEmpty && !picks.contains(a) && !picks.contains(c))
      await store.radio(a)
      guard case .songs(_, let radio)? = store.panel else { fatalError("radio") }
      precondition(radio.count > 1 && radio.first == a && radio == radio.unique)
      print(
        "Passed selection, Play next, add to queue, likes, local picks, radio, history and privacy."
      )
      try await store.createList(name: "  Test  ", track: nil, sync: false)
      func list() -> Playlist { store.library.playlists.first! }
      precondition(
        list().name == "Test" && list().isLocal && store.tab == 2
          && store.createdPlaylistID == list().id)
      try await store.add(a, to: list())
      try await store.add(b, to: list())
      do {
        try await store.add(a, to: list())
        fatalError("duplicate")
      } catch KasaError.message(_) {}
      try await store.move(list(), from: 0, to: 1)
      precondition(list().songs == [b.id, a.id])
      try await store.remove(list(), at: 1)
      try await store.edit(list(), action: "name", value: "Renamed")
      try await store.edit(list(), action: "pinned", value: true)
      precondition(list().name == "Renamed" && list().pinned == true && list().songs == [b.id])
      let restored = MusicStore()
      await restored.boot()
      precondition(
        restored.library.playlists == [list()] && restored.history == store.history
          && restored.liked == [a])
      restored.rememberSearch("Nirvana")
      let reopened = MusicStore()
      await reopened.boot()
      precondition(reopened.library.recentSearches == ["Nirvana"])
      reopened.clearSearches()
      try await store.edit(list(), action: "delete", value: true)
      await store.toggleLike(a)
      precondition(store.liked.isEmpty && store.library.playlists.isEmpty && store.errorText == nil)
      print(
        "Passed create, add, duplicate prevention, move, remove, rename, pin, delete, unlike and persistence."
      )
      let sync = MusicStore()
      let remote = ["A", "B", "C", "D"].map { RemoteItem(id: $0 + "0000000001", title: $0) }
      sync.api.remote = Array(remote.prefix(2))
      await sync.boot()
      let newest = Array(remote.prefix(3).reversed())
      sync.api.remote = newest
      await sync.refresh()
      precondition(sync.library.likes == newest.map(\.id) && sync.library.history == newest.map(\.id))
      let originalHistory = sync.library.history
      let originalResume = sync.library.lastTrack
      for profile in [HomeResponse.Profile(privateSession: true), nil, .init(privateSession: nil)] {
        sync.api.profile = profile
        await sync.refresh()
        precondition(sync.user != nil && sync.privateMode && !sync.player.allowAudioSearch())
        sync.rememberSearch("Private")
        sync.play([remote[3].track!], 0)
        sync.checkpoint()
        precondition(sync.library.recentSearches.isEmpty && sync.library.history == originalHistory)
        precondition(sync.library.lastTrack == originalResume)
      }
      sync.api.profile = .init(privateSession: false)
      await sync.refresh()
      precondition(!sync.privateMode)
      sync.rememberSearch("Normal")
      precondition(sync.library.recentSearches == ["Normal"])
      print("Passed signed-in privacy for absent profile, missing flag and explicit opt-out.")
      let started = remote[3].track!
      sync.api.beforeHistoryReply = { sync.play([started], 0) }
      await sync.refresh()
      sync.api.beforeHistoryReply = nil
      precondition(sync.history.first == started && sync.player.song == started)
      print("Passed sync order and playback during a delayed history response.")
      let baseline = Disk.read("guest.json", fallback: Library())
      let unknown = MusicStore()
      unknown.api.identityUnavailable = true
      unknown.api.hasSessionCookie = true
      unknown.api.remote = remote
      unknown.api.profile = .init(privateSession: true)
      await unknown.boot()
      precondition(unknown.user == nil && unknown.privateMode && !unknown.player.allowAudioSearch())
      unknown.rememberSearch("Private")
      unknown.play([started], 0)
      unknown.player.position = 77
      unknown.checkpoint()
      let guest = Disk.read("guest.json", fallback: Library())
      precondition(guest.recentSearches == baseline.recentSearches && guest.history == baseline.history)
      precondition(guest.lastTrack == baseline.lastTrack && guest.lastPosition == baseline.lastPosition)
      unknown.api.profile = nil
      await unknown.refresh()
      precondition(unknown.privacyPending && unknown.privateMode)
      unknown.api.remote = nil
      await unknown.refresh()
      precondition(unknown.offline && unknown.privateMode)
      let offlineGuest = MusicStore()
      offlineGuest.api.identityUnavailable = true
      await offlineGuest.boot()
      precondition(offlineGuest.offline && !offlineGuest.privateMode)
      print("Passed private activity isolation after failed identity lookup and offline guest boot.")

      let file = Track(id: "file:1", title: "Imported", artist: "Test", source: .imported)
      try Disk.save([file], as: "imports.json")
      let likes = MusicStore()
      likes.api.remote = []
      await likes.boot()
      await likes.toggleLike(file)
      let ids = (0..<150).map { String(format: "Q%010d", $0) }
      likes.api.favourites = Favourites(favourites: ids.reversed(), favouriteAddedAt: [ids[0]: "2020-01-01T00:00:00Z"])
      await likes.refresh()
      precondition(likes.library.likes == [file.id] + ids)
      precondition(likes.liked.filter { $0.matches(ids[149]) }.map(\.id) == [ids[149]])
      precondition(likes.api.lookupSizes == [50, 50, 50])
      let reloaded = MusicStore()
      reloaded.api.remote = []
      reloaded.api.favourites = likes.api.favourites
      await reloaded.boot()
      precondition(reloaded.liked == likes.liked && reloaded.library.importLikes?[file.id] != nil)
      await reloaded.toggleLike(file)
      precondition(reloaded.library.importLikes?[file.id] == nil)
      print("Passed first-load search of 150 likes, dated sync, reload and unlike.")
    }
  }
#endif
