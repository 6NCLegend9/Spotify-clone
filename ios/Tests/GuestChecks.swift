// Linux test target only. Keep application state and the catalog real, while
// replacing Apple-only types, network requests and physical playback.
#if os(Linux)
  import Foundation
  protocol ObservableObject {}
  @propertyWrapper struct Published<T> { var wrappedValue: T }
  enum SHA256 { static func hash(data: Data) -> [UInt8] { fatalError("Guest access only") } }
  enum KasaError: Error {
    case message(String)
    case expired, unavailable
  }
  class Service {
    func identity() async throws -> Listener? { nil }
    func get<T>(_ url: String, _ q: [String: String] = [:]) async throws -> T {
      throw KasaError.unavailable
    }
    func change<T>(_ url: String, _ fields: [String: Any], method: String = "POST") async throws
      -> T
    { fatalError("Unexpected guest mutation") }
    func songs(_ ids: [String]) async throws -> [Track] { fatalError("Unexpected network lookup") }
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
      try await store.edit(list(), action: "delete", value: true)
      await store.toggleLike(a)
      precondition(store.liked.isEmpty && store.library.playlists.isEmpty && store.errorText == nil)
      print(
        "Passed create, add, duplicate prevention, move, remove, rename, pin, delete, unlike and persistence."
      )
    }
  }
#endif
