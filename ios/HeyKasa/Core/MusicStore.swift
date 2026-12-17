import SwiftUI
import CryptoKit

enum Panel: Identifiable {
    case account, login, create, newList(Track?), add(Track), queue, sleep, join
    case likes, history, songs(String, [Track]), playlist(String), browse(RemoteItem, Bool)
    var id: String {
        switch self {
        case .account: return "account"
        case .login: return "login"
        case .create: return "create"
        case .newList: return "new"
        case .add: return "add"
        case .queue: return "queue"
        case .sleep: return "sleep"
        case .join: return "join"
        case .songs(let name, _): return "songs/" + name
        case .playlist(let id): return "list/" + id
        case .browse(let item, let artist): return (artist ? "artist/" : "browse/") + item.id
        case .likes: return "likes"
        case .history: return "history"
        }
    }
}

@MainActor
final class MusicStore: ObservableObject {
    let player: Playback
    let api: Service

    init() {
        let service = Service()
        api = service
        player = Playback(api: service)
    }
    private let index = CatalogIndex()
    private var lastRefresh = Date.distantPast
    @Published var tab = 0
    @Published var panel: Panel?
    @Published private(set) var createdPlaylistID: String?
    @Published var importing = false
    var importAfterDismiss = false
    @Published var notice: String?
    @Published var errorText: String?
    @Published private(set) var user: Listener?
    @Published private(set) var library = Library() {
        didSet { if oldValue.likes != library.likes { player.refreshLike() } }
    }
    @Published private(set) var files: [Track] = Disk.read("imports.json", fallback: [Track]())
    @Published private(set) var snapshot: CatalogSnapshot?
    @Published private var liveHome: HomeResponse?
    @Published private var serverReady = false
    var home: HomeResponse? { liveHome ?? snapshot?.feed }
    var usingSnapshot: Bool { liveHome == nil && snapshot != nil }
    var searchOnDevice: Bool { !serverReady && snapshot != nil }
    @Published private(set) var offline = false
    @Published private(set) var refreshing = false
    @Published private(set) var busy = false
    @Published private var catalog: [String: Track] = [:]
    private var booted = false
    private var version = UUID()
    private var libraryRevision = UUID()
    private var historyRevision = UUID()
    private var historyWrites = 0
    private var toastTask: Task<Void, Never>?
    // Unknown identity or privacy settings must not write activity to the guest library.
    @Published private var profilePrivate: Bool? = nil { didSet { player.refreshNextAudio() } }
    private var fileName: String {
        guard let user else { return "guest.json" }
        let key = SHA256.hash(data: Data(user.id.utf8)).map { String(format: "%02x", $0) }.joined()
        return "library-" + key + ".json"
    }
    var liked: [Track] { resolve(library.likes) }
    var history: [Track] { resolve(library.history) }
    var popular: [Track] { home?.sections.forYou.tracks.compactMap(\.track).unique ?? [] }
    var releases: [Track] { home?.sections.newReleases?.compactMap(\.track).unique ?? [] }
    var explore: [Track] { home?.sections.explore.tracks.compactMap(\.track).unique ?? [] }
    var privateMode: Bool { serverPrivate || library.privateListening }
    var serverPrivate: Bool { profilePrivate != false }
    var privacyPending: Bool { profilePrivate == nil }

    func resolve(_ ids: [String]) -> [Track] {
        let device = Dictionary(uniqueKeysWithValues: files.map { ($0.id, $0) })
        return ids.compactMap { device[$0] ?? catalog[$0] }
    }

    func remember(_ tracks: [Track]) {
        var additions = [String: Track]()
        for track in tracks where track.source == .youtube { additions[track.id] = track }
        if !additions.isEmpty { catalog.merge(additions) { _, new in new } }
    }

    func toast(_ text: String) {
        toastTask?.cancel()
        notice = text
        toastTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(2.3)) } catch { return }
            self?.notice = nil
        }
    }

    func show(_ error: Error) {
        guard !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
        if case KasaError.expired = error, user != nil {
            try? api.reset()
            switchUser(nil)
            panel = nil
        }
        errorText = error.localizedDescription
    }

    func boot() async {
        guard !booted else { return }
        booted = true
        player.allowAudioSearch = { [weak self] in self?.privateMode == false }
        player.didStart = { [weak self] track in self?.played(track) }
        player.isLiked = { [weak self] track in self?.library.likes.contains(track.id) == true }
        player.setLiked = { [weak self] track, liked in
            guard let self, self.library.likes.contains(track.id) != liked else { return }
            await self.toggleLike(track)
        }
        loadLibrary()
        snapshot = try? await index.snapshot()
        remember(popular + explore + releases)
        await refresh()
        if !privateMode, let id = library.lastTrack, let track = resolve([id]).first, track.source != .youtube {
            player.restore(track, position: library.lastPosition ?? 0)
        }
    }

    func refreshIfStale() async {
        guard booted, Date().timeIntervalSince(lastRefresh) > (offline ? 60 : 300) else { return }
        await refresh()
    }

    func refresh() async {
        guard !refreshing else { return }
        lastRefresh = Date()
        let request = version
        refreshing = true
        defer { if request == version { refreshing = false } }
        var confirmedGuest = false
        do {
            if user == nil {
                let identity: Listener?
                do {
                    identity = try await api.identity()
                    confirmedGuest = identity == nil
                } catch {
                    // Public recommendations may still succeed with the same session.
                    identity = nil
                }
                guard request == version, !busy, !Task.isCancelled else { return }
                if let identity {
                    switchUser(identity)
                    await refresh()
                    return
                }
                if !confirmedGuest { profilePrivate = nil }
            }
            let feed: HomeResponse = try await api.get("recommendations")
            guard request == version else { return }
            serverReady = true
            liveHome = feed.sections.forYou.tracks.isEmpty && snapshot != nil ? nil : feed
            if user != nil || feed.profile?.privateSession == true {
                profilePrivate = feed.profile?.privateSession
            } else {
                profilePrivate = confirmedGuest ? false : nil
            }
            remember(popular + explore + releases)
            offline = false
        } catch {
            guard request == version, !Task.isCancelled else { return }
            // A fresh offline install has no credentials and can still use its guest library.
            if user == nil && (confirmedGuest || !api.hasSessionCookie) { profilePrivate = false }
            offline = true
            serverReady = false
            if snapshot != nil { liveHome = nil }
            if case KasaError.expired = error { show(error); return }
        }
        do {
            if user != nil && !busy {
                let snapshot = libraryRevision
                let historySnapshot = historyRevision
                let likes: Payload<Favourites> = try await api.get("favourite")
                let lists: Payload<Playlists> = try await api.get("userPlaylists")
                let follows: Following = try await api.get("followedArtists")
                let recent: Payload<[RemoteItem]> = try await api.get("history")
                guard request == version, !busy, snapshot == libraryRevision else { return }
                // The favourites endpoint appends likes. History is newest first.
                library.mergeLikes(likes.data)
                library.playlists = library.playlists.filter(\.isLocal) + lists.data.playlists
                library.followed = follows.artists
                remember(recent.data.compactMap(\.track))
                if historyRevision == historySnapshot && historyWrites == 0 {
                    library.mergeHistory(recent.data)
                }
                save()
            }
            guard request == version, !offline || snapshot != nil else { return }
            try await hydrate(library.likes + library.history + library.playlists.compactMap { $0.songs.first })
            if request == version { save() }
        } catch {
            guard request == version else { return }
            if case KasaError.expired = error { show(error) }
            else if !Task.isCancelled { toast("Some library items couldn’t refresh.") }
        }
    }

    func hydrate(_ ids: [String]) async throws {
        let request = version
        var seen = Set<String>()
        var missing = ids.filter { catalog[$0] == nil && Track.validVideoID($0) && seen.insert($0).inserted }
        if snapshot != nil && !missing.isEmpty {
            let stored = try await index.resolve(missing)
            guard request == version else { return }
            remember(stored)
            missing.removeAll { catalog[$0] != nil }
        }
        guard !missing.isEmpty, !offline else { return }
        for start in stride(from: 0, to: missing.count, by: 50) {
            try Task.checkCancellation()
            let result = try await api.songs(Array(missing[start..<min(start + 50, missing.count)]))
            guard request == version, !Task.isCancelled else { return }
            remember(result)
        }
    }

    func suggestions(artists: [String], excluding ids: Set<String>) async throws -> [Track] {
        guard snapshot != nil, !artists.isEmpty else { return [] }
        return try await index.suggestions(artists: artists, excluding: ids)
    }

    func search(_ query: String, kind: Int, page: String?) async throws -> SearchResponse {
        if page?.hasPrefix("local:") == true || (page == nil && searchOnDevice) {
            return try await index.search(query, kind: kind, page: page)
        }
        var fields = ["q": query, "type": ["video","channel","playlist"][kind], "limit": "40"]
        if let page { fields["pageToken"] = page }
        do {
            let response: SearchResponse = try await api.get("youtube-search", fields)
            if !response.results.isEmpty || page != nil || snapshot == nil { return response }
        } catch {
            guard snapshot != nil, page == nil, !Task.isCancelled else { throw error }
        }
        return try await index.search(query, kind: kind)
    }

    func collection(_ item: RemoteItem, artist: Bool, page: String?) async throws -> CollectionResponse {
        if page?.hasPrefix("local:") == true || (page == nil && searchOnDevice) {
            return try await index.collection(id: item.id, artist: artist, page: page)
        }
        var fields = ["id": item.id]
        if artist { fields["name"] = item.label }
        if let page { fields["pageToken"] = page }
        do {
            let response: CollectionResponse = try await api.get(artist ? "youtube-channel" : "youtube-playlist", fields)
            if !response.tracks.isEmpty || page != nil || snapshot == nil { return response }
        } catch {
            guard snapshot != nil, page == nil, !Task.isCancelled else { throw error }
            let result = try await index.collection(id: item.id, artist: artist)
            guard !result.tracks.isEmpty else { throw error }
            return result
        }
        return try await index.collection(id: item.id, artist: artist)
    }

    func completeCollection(_ item: RemoteItem, artist: Bool, loaded: [Track], next: String?) async throws -> [Track] {
        let request = version
        var tracks = loaded
        var cursor = next
        var seen = Set<String>()
        while let token = cursor {
            try Task.checkCancellation()
            guard seen.insert(token).inserted else { throw KasaError.message("Couldn’t load the next page.") }
            let result = try await collection(item, artist: artist, page: token)
            try Task.checkCancellation()
            guard version == request else { throw CancellationError() }
            tracks.append(contentsOf: result.tracks.compactMap(\.track))
            cursor = result.nextPageToken?.nonempty
        }
        return tracks.unique
    }

    private func switchUser(_ account: Listener?) {
        if player.song != nil { checkpoint() }
        version = UUID()
        historyWrites = 0
        refreshing = false
        player.clear()
        profilePrivate = account == nil ? false : nil
        panel = nil
        notice = nil
        user = account
        catalog = [:]
        liveHome = nil
        serverReady = false
        loadLibrary()
        tab = 0
    }

    private func loadLibrary() {
        library = Disk.read(fileName, fallback: Library())
        library.pruneUnavailableTracks(imports: Set(files.map(\.id)))
        remember(library.savedMetadata ?? [])
    }

    func login(email: String, password: String) async throws {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let listener = try await api.login(email: email, password: password)
        switchUser(listener)
        panel = nil
        toast("Welcome, \(listener.label)")
        Task { await refresh() }
    }

    func logout() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.logout()
            switchUser(nil)
            panel = nil
            Task { await refresh() }
        } catch { show(error) }
    }

    func checkpoint() {
        if !privateMode {
            library.lastTrack = player.song?.id
            library.lastPosition = player.position
        }
        save()
    }

    private func save() {
        let kept = Set(library.likes + library.history + library.playlists.flatMap(\.songs))
        let metadata = kept.sorted().compactMap { catalog[$0] }
        if library.savedMetadata != metadata { library.savedMetadata = metadata }
        do { try Disk.save(library, as: fileName) }
        catch { errorText = "Couldn’t save your library on this iPhone." }
    }

    func setPrivate(_ flag: Bool) {
        library.privateListening = flag
        player.refreshNextAudio()
        if flag { library.lastTrack = nil; library.lastPosition = nil }
        save()
    }

    func rememberSearch(_ query: String) {
        guard !query.isEmpty, !privateMode else { return }
        library.recentSearches = Array(([query] + library.recentSearches.filter { $0 != query }).prefix(8))
        save()
    }
    func clearSearches() { library.recentSearches = []; save() }

    private func played(_ song: Track) {
        remember([song])
        guard !privateMode else { return }
        historyRevision = UUID()
        library.recordPlay(song)
        checkpoint()
        if song.source == .youtube && user != nil {
            let request = version
            historyWrites += 1
            Task {
                defer {
                    if request == version {
                        historyWrites -= 1
                        historyRevision = UUID()
                    }
                }
                guard request == version, !privateMode else { return }
                let entry = ["id": song.id, "title": song.title, "channel": song.artist, "thumbnail": song.thumbnail?.absoluteString ?? ""]
                let _: Acknowledgement? = try? await api.change("history", ["entry": entry])
            }
        }
    }

    func play(_ tracks: [Track], _ index: Int, shuffle: Bool = false) {
        guard tracks.indices.contains(index) else { return }
        panel = nil
        remember(tracks)
        player.start(tracks, at: index, shuffle: shuffle)
    }

    func queue(_ track: Track, next: Bool = false) {
        if player.song == nil { play([track], 0); return }
        remember([track])
        player.enqueue(track, next: next)
        toast(next ? "Playing next" : "Added to queue")
    }

    func radio(_ track: Track) async {
        let request = version
        do {
            let others: [Track]
            if searchOnDevice {
                let byArtist = try await index.suggestions(artists: [track.channelID ?? ""], excluding: [track.id])
                others = Array(byArtist.prefix(8)) + Array(explore.shuffled().prefix(16))
            } else {
                let result: SearchResponse = try await api.get("youtube-radio", ["id": track.id, "q": track.title + " " + track.artist])
                others = result.results.compactMap(\.track)
            }
            guard request == version else { return }
            let mix = ([track] + others).unique
            guard mix.count > 1 else { throw KasaError.message("No related songs were found.") }
            panel = .songs("Song radio", mix)
        } catch { show(error) }
    }

    func importFiles(_ urls: [URL]) async {
        var count = 0
        for url in urls {
            do {
                let track = try await Track.importAudio(url)
                let result = [track] + files
                do { try Disk.save(result, as: "imports.json") }
                catch {
                    if let url = track.mediaURL { try? FileManager.default.removeItem(at: url) }
                    if let art = track.artwork { try? FileManager.default.removeItem(at: Disk.music.appendingPathComponent(art)) }
                    throw error
                }
                files = result
                count += 1
            } catch { show(error) }
        }
        if count > 0 { tab = 2; toast(count == 1 ? "Imported one song" : "Imported \(count) songs") }
    }

    func removeImport(_ song: Track) {
        guard song.source == .imported, let url = song.mediaURL, files.contains(song) else { return }
        do {
            let result = files.filter { $0.id != song.id }
            try Disk.save(result, as: "imports.json")
            player.forgetImport(song.id)
            files = result
            try? FileManager.default.removeItem(at: url)
            if let art = song.artwork, art == (art as NSString).lastPathComponent {
                try? FileManager.default.removeItem(at: Disk.music.appendingPathComponent(art))
            }
            library.likes.removeAll { $0 == song.id }
            library.importLikes?[song.id] = nil
            library.history.removeAll { $0 == song.id }
            library.importPlays?[song.id] = nil
            if library.lastTrack == song.id {
                library.lastTrack = nil
                library.lastPosition = nil
            }
            for i in library.playlists.indices { library.playlists[i].songs.removeAll { $0 == song.id } }
            save()
        } catch { show(error) }
    }

    func toggleLike(_ song: Track) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        let liked = !library.likes.contains(song.id)
        remember([song])
        do {
            if user != nil && song.source == .youtube {
                let _: Payload<Favourites> = try await api.change("favourite", ["id": song.id, "liked": liked])
            }
            library.likes.removeAll { $0 == song.id }
            if liked { library.likes.insert(song.id, at: 0) }
            if song.source == .imported {
                if library.importLikes == nil { library.importLikes = [:] }
                library.importLikes?[song.id] = liked ? Date() : nil
            }
            save()
            toast(liked ? "Saved to Liked Songs" : "Removed from Liked Songs")
        } catch { show(error) }
    }

    func follow(_ item: RemoteItem) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        let enabled = !library.followed.contains { $0.id == item.id }
        do {
            if user != nil {
                let response: Following = try await api.change("followedArtists", [
                    "name": item.label, "channelId": item.id, "thumbnail": item.thumbnail ?? "", "followed": enabled])
                library.followed = response.artists
            } else {
                library.followed.removeAll { $0.id == item.id }
                if enabled { library.followed.insert(Artist(name: item.label, channelId: item.id, thumbnail: nil), at: 0) }
            }
            save()
        } catch { show(error) }
    }

    func createList(name: String, track: Track?, sync: Bool) async throws {
        guard !busy, !name.trimmed.isEmpty else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        let tracks = track.map { [$0] } ?? []
        remember(tracks)
        var list = Playlist(id: "device:" + UUID().uuidString, name: name.trimmed, songs: tracks.map(\.id))
        if sync && user != nil && tracks.allSatisfy({ $0.source == .youtube }) {
            let result: Payload<ChangedPlaylist> = try await api.change("userPlaylists", ["name": name.trimmed, "songs": list.songs])
            list = result.data.playlist
        }
        library.playlists.insert(list, at: 0)
        save()
        panel = nil
        if track == nil { createdPlaylistID = list.id; tab = 2 }
        toast("Created \(list.name)")
    }

    func edit(_ list: Playlist, action: String, value: Any) async throws {
        guard !busy, let i = library.playlists.firstIndex(where: { $0.id == list.id }) else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        if action == "delete" {
            if !list.isLocal {
                let _: Acknowledgement = try await api.change("userPlaylists", ["playlistId": list.id], method: "DELETE")
            }
            guard library.playlists.indices.contains(i), library.playlists[i].id == list.id else { return }
            library.playlists.remove(at: i)
            panel = nil
        } else if !list.isLocal {
            let result: Payload<ChangedPlaylist> = try await api.change("userPlaylists",
                ["playlistId": list.id, "action": action, "value": value], method: "PATCH")
            guard library.playlists.indices.contains(i), library.playlists[i].id == list.id else { return }
            library.playlists[i] = result.data.playlist
        } else if action == "name", let name = value as? String {
            library.playlists[i].name = name
        } else if action == "pinned" { library.playlists[i].pinned = value as? Bool }
        save()
    }

    func add(_ song: Track, to list: Playlist) async throws {
        guard !busy, let i = library.playlists.firstIndex(where: { $0.id == list.id }) else { return }
        guard !list.songs.contains(song.id) else { throw KasaError.message("This song is already in the playlist.") }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        remember([song])
        if list.isLocal { library.playlists[i].songs.append(song.id) }
        else {
            guard song.source == .youtube else { throw KasaError.message("Choose a playlist on this iPhone for local files.") }
            let response: Payload<ChangedPlaylist> = try await api.change("userPlaylists/songs", [
                "playlistID": list.id, "song": song.id, "requestId": UUID().uuidString.lowercased()])
            guard library.playlists.indices.contains(i), library.playlists[i].id == list.id else { return }
            library.playlists[i] = response.data.playlist
        }
        save()
        panel = nil
        toast("Added to \(list.name)")
    }

    func move(_ list: Playlist, from source: Int, to target: Int) async throws {
        guard !busy, let i = library.playlists.firstIndex(of: list), list.songs.indices.contains(source),
              list.songs.indices.contains(target), target != source, list.editable(by: user) else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        if list.isLocal {
            let song = library.playlists[i].songs.remove(at: source)
            library.playlists[i].songs.insert(song, at: target)
        } else {
            guard let revision = list.revision, let entries = list.items, entries.count == list.songs.count else {
                throw KasaError.message("Refresh the playlist to change the order.")
            }
            let before = target > source ? target + 1 : target
            var fields: [String: Any] = ["playlistID": list.id, "entryId": entries[source].entryId,
                                         "expectedRevision": revision, "beforeEntryId": NSNull()]
            if entries.indices.contains(before) { fields["beforeEntryId"] = entries[before].entryId }
            let response: Payload<ChangedPlaylist> = try await api.change("userPlaylists/songs", fields, method: "PATCH")
            guard library.playlists.indices.contains(i), library.playlists[i].id == list.id else { return }
            library.playlists[i] = response.data.playlist
        }
        save()
    }

    func remove(_ list: Playlist, at index: Int) async throws {
        guard !busy, let i = library.playlists.firstIndex(where: { $0.id == list.id }),
              list.songs.indices.contains(index), library.playlists[i].songs == list.songs else { return }
        busy = true
        defer { busy = false }
        libraryRevision = UUID()
        if list.isLocal { library.playlists[i].songs.remove(at: index) }
        else {
            var fields: [String: Any] = ["playlistID": list.id, "song": list.songs[index]]
            if let items = list.items, items.indices.contains(index) { fields["entryId"] = items[index].entryId }
            if let revision = list.revision { fields["expectedRevision"] = revision }
            let result: ChangedPlaylist = try await api.change("userPlaylists/songs", fields, method: "DELETE")
            guard library.playlists.indices.contains(i), library.playlists[i].id == list.id else { return }
            library.playlists[i] = result.playlist
        }
        save()
    }
}
