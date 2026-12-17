import SwiftUI

struct LibraryScreen: View {
    @EnvironmentObject var store: MusicStore
    @Binding var removeFile: Track?
    @State private var selection = 0
    @State private var filter = ""
    @FocusState private var editing: Bool
    private var playlists: [Playlist] {
        let items = store.library.playlists.filter { filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) }
        return items.filter { $0.pinned == true } + items.filter { $0.pinned != true }
    }
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Your Library").font(.printTitle(29)).minimumScaleFactor(0.75).lineLimit(1)
                    Spacer()
                    SymbolButton("plus", "Create") { store.panel = .create }
                    SymbolButton("gearshape", "Settings") { store.panel = .account }
                }
                Chips(scope: "library", labels: ["All", "Playlists", "Artists", "On device"], selection: $selection)
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                    TextField("Find in your library", text: $filter).autocorrectionDisabled()
                        .focused($editing).accessibilityIdentifier("library.field")
                    if !filter.isEmpty { SymbolButton("xmark.circle.fill", "Clear") { filter = "" } }
                }.padding(.horizontal, 13).frame(minHeight: 46).background(Color.raised, in: RoundedRectangle(cornerRadius: 12))
                if selection == 0 && filter.isEmpty {
                    CollectionRow(title: "Liked Songs", subtitle: "\(store.library.likes.count) songs",
                                  symbol: "heart.fill", color: Color(hex: 0x5951A6)) {
                        store.panel = .likes
                    }
                    CollectionRow(title: "Recently played", subtitle: "\(store.library.history.count) songs",
                                  symbol: "clock.arrow.circlepath", color: .ocean) {
                        store.panel = .history
                    }
                }
                if selection <= 1 {
                    ForEach(playlists) { list in
                        ListRow(list: list) { store.panel = .playlist(list.id) }
                    }
                    if playlists.isEmpty && selection == 1 {
                        NoMusic(symbol: "music.note.list", title: "No playlists here", message: "Start a collection for your next listen.")
                        Button("New playlist") { store.panel = .newList(nil) }.buttonStyle(Primary())
                    }
                }
                if selection == 2 || selection == 0 {
                    let artists = store.library.followed.filter { filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) }
                    if selection == 2 && artists.isEmpty {
                        NoMusic(symbol: "person.2", title: "Follow an artist", message: "Open an artist from Search and tap Follow.")
                        Button("Go to search") { store.tab = 1 }.buttonStyle(Primary())
                    }
                    ForEach(artists) { artist in
                        Button { store.panel = .browse(artist.item, true) } label: {
                            HStack(spacing: 12) {
                                RemoteArt(url: artist.thumbnail, size: 58, round: true)
                                Text(artist.name).font(.kasa(17, bold: true))
                                Spacer()
                                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.muted)
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
                if selection == 3 {
                    HStack {
                        Text("On this iPhone").font(.printTitle(21))
                        Spacer()
                        Button { store.importing = true } label: {
                            Label("Import", systemImage: "square.and.arrow.down").font(.kasa(15, bold: true))
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                    }
                    let matches = store.files.filter { $0.matches(filter) }
                    if matches.isEmpty {
                        NoMusic(symbol: "music.note", title: store.files.isEmpty ? "No imported music" : "No matches",
                                message: store.files.isEmpty ? "Use Import to add music from Files." : "Try another title or artist.")
                    }
                    ForEach(matches.indices, id: \.self) { i in
                        let track = matches[i]
                        HStack(spacing: 0) {
                            TrackRow(track: track, play: { store.play(matches, i) })
                            SymbolButton("trash", "Remove \(track.title)", size: 16, tint: .muted) { removeFile = track }
                        }
                    }
                } else if !filter.isEmpty && selection == 0 {
                    TrackRows(tracks: (store.liked + store.files).unique.filter { $0.matches(filter) })
                    if store.liked.count < store.library.likes.count {
                        if store.refreshing { ProgressView("Searching liked songs…") }
                        else {
                            Button("Some liked songs couldn’t load. Retry") {
                                Task { do { try await store.hydrate(store.library.likes) } catch { store.show(error) } }
                            }
                        }
                    }
                }
                if store.user == nil {
                    Button { store.panel = .login } label: {
                        Label("Log in to sync your HeyKasa library", systemImage: "person.crop.circle").font(.kasa(15, bold: true))
                            .frame(maxWidth: .infinity, minHeight: 52).contentShape(Rectangle())
                    }
                }
            }.padding(.horizontal, 19).padding(.vertical, 14).frame(maxWidth: 800)
        }.scrollDismissesKeyboard(.immediately).scrollIndicators(.hidden)
            .onChange(of: store.tab) { _, tab in if tab != 2 { editing = false } }
            .onChange(of: store.panel?.id) { _, panel in if panel != nil { editing = false } }
            .onChange(of: store.createdPlaylistID) { _, _ in
                selection = 1
                filter = ""
                editing = false
            }
            .onChange(of: store.user?.id) { _, _ in filter = ""; selection = 0 }
            .onChange(of: store.files.count) { before, after in
                if after > before { selection = 3; filter = "" }
            }
            .refreshable { await store.refresh() }
    }
}

struct CollectionRow: View {
    let title: String
    let subtitle: String
    let symbol: String
    let color: Color
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 13) {
                Image(systemName: symbol).font(.title2).frame(width: 58, height: 58)
                    .background(color.gradient, in: RoundedRectangle(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.kasa(17, bold: true))
                    Text(subtitle).font(.kasa(14)).foregroundStyle(Color.muted)
                }.multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.muted)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

struct ListRow: View {
    @EnvironmentObject var store: MusicStore
    let list: Playlist
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 13) {
                Art(track: store.resolve(Array(list.songs.prefix(1))).first, size: 58)
                VStack(alignment: .leading, spacing: 3) {
                    Text(list.name).font(.kasa(17, bold: true)).lineLimit(1)
                    Text("\(list.isLocal ? "On device" : "HeyKasa") · \(list.songs.count) songs")
                        .font(.kasa(14)).foregroundStyle(Color.muted)
                }
                Spacer()
                if list.pinned == true { Image(systemName: "pin.fill").foregroundStyle(Color.lagoon) }
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.muted)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

struct CollectionView: View {
    @EnvironmentObject var store: MusicStore
    let title: String
    let songs: [Track]
    var list: Playlist?
    var savedIDs: [String]?
    var artist: RemoteItem?
    var catalogTotal: Int?
    var hasMore = false
    var loadMore: (() -> Void)?
    var playCollection: ((Bool) -> Void)?
    var loadingCollection = false
    @State private var renaming = false
    @State private var name = ""
    @State private var deleting = false
    private var ids: [String] {
        list?.songs ?? savedIDs ?? []
    }
    private var tracks: [Track] {
        list != nil || savedIDs != nil ? store.resolve(ids) : songs
    }
    var body: some View {
        let rows = tracks
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 15) {
                    if let artist { RemoteArt(url: artist.thumbnail, size: 105, round: true) }
                    else { Art(track: rows.first, size: 105) }
                    VStack(alignment: .leading) {
                        Text(artist != nil ? "ARTIST" : list?.isLocal == true ? "ON THIS IPHONE" : "HEYKASA")
                            .font(.caption2.bold()).tracking(1.5).foregroundStyle(Color.lagoon)
                        Text(title).font(.printTitle(23)).lineLimit(3).minimumScaleFactor(0.7)
                        let count = catalogTotal ?? rows.count
                        Text(hasMore && catalogTotal == nil ? "\(count) loaded" : "\(count) \(count == 1 ? "song" : "songs")")
                            .font(.kasa(14)).foregroundStyle(Color.muted)
                    }
                }
                HStack {
                    if let artist {
                        Button(store.library.followed.contains { $0.id == artist.id } ? "Following" : "Follow") {
                            Task { await store.follow(artist) }
                        }.buttonStyle(.bordered).disabled(store.busy)
                    }
                    if let list, list.owned(by: store.user) {
                        Menu {
                            Button("Rename") { name = list.name; renaming = true }
                            Button(list.pinned == true ? "Unpin" : "Pin") {
                                Task { do { try await store.edit(list, action: "pinned", value: list.pinned != true) } catch { store.show(error) } }
                            }
                            if !list.isLocal && list.visibility == "public" {
                                ShareLink(item: Service.origin.appendingPathComponent("playlist/" + list.id))
                            }
                            Button("Delete playlist", role: .destructive) { deleting = true }
                        } label: { Image(systemName: "ellipsis.circle").font(.title2).frame(width: 44, height: 44).contentShape(Rectangle()) }
                            .accessibilityLabel("Playlist options")
                    } else if let list, list.visibility == "public" {
                        ShareLink(item: Service.origin.appendingPathComponent("playlist/" + list.id))
                    }
                    Spacer()
                    if loadingCollection {
                        ProgressView().accessibilityLabel("Loading songs")
                    } else if !rows.isEmpty {
                        SymbolButton("shuffle", "Shuffle", tint: .lagoon) {
                            playAll(rows, shuffle: true)
                        }
                        Button { playAll(rows, shuffle: false) } label: {
                            Image(systemName: "play.fill").foregroundStyle(Color.ink)
                                .frame(width: 51, height: 51).background(Color.lagoon, in: Circle())
                        }.accessibilityLabel("Play all")
                    }
                }
                if !ids.isEmpty && rows.count < ids.count {
                    Text("Some songs are unavailable.").font(.kasa(14)).foregroundStyle(Color.muted)
                    Button("Reload songs") { Task { do { try await store.hydrate(ids) } catch { store.show(error) } } }
                }
                if rows.isEmpty {
                    NoMusic(symbol: "music.note", title: "No songs yet", message: "Open a song’s menu to save it here.")
                    Button("Browse songs") { store.panel = nil; store.tab = 1 }.buttonStyle(Primary())
                }
                ForEach(rows.indices, id: \.self) { i in
                    collectionTrack(rows, i)
                }
                if let loadMore {
                    Button(action: loadMore) {
                        Text("Load more").frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                    }
                }
            }.padding(20)
        }
        .task(id: list?.id ?? title) {
            if !ids.isEmpty {
                do { try await store.hydrate(ids) } catch { if !Task.isCancelled { store.toast("Some tracks couldn’t load.") } }
            }
        }
        .alert("Rename playlist", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                if let list {
                    Task { do { try await store.edit(list, action: "name", value: name.trimmed) } catch { store.show(error) } }
                }
            }.disabled(name.trimmed.isEmpty || name.count > 80)
        }
        .confirmationDialog("Delete this playlist?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete playlist", role: .destructive) {
                if let list {
                    Task { do { try await store.edit(list, action: "delete", value: true) } catch { store.show(error) } }
                }
            }
        }
    }

    private func playAll(_ rows: [Track], shuffle: Bool) {
        if let playCollection { playCollection(shuffle) }
        else { store.play(rows, shuffle ? rows.indices.randomElement() ?? 0 : 0, shuffle: shuffle) }
    }

    private func collectionTrack(_ rows: [Track], _ index: Int) -> some View {
        let editable = list?.editable(by: store.user) == true
        let ordered = editable && list?.songs.count == rows.count
        return TrackRow(track: rows[index],
                        remove: editable ? { remove(index) } : nil,
                        up: ordered && index > 0 ? { move(index, by: -1) } : nil,
                        down: ordered && index + 1 < rows.count ? { move(index, by: 1) } : nil,
                        play: { store.play(rows, index) })
    }

    private func move(_ index: Int, by step: Int) {
        guard let list else { return }
        Task {
            do { try await store.move(list, from: index, to: index + step) }
            catch { store.show(error) }
        }
    }

    private func remove(_ row: Int) {
        guard let list else { return }
        let indexes = list.songs.indices.filter { !store.resolve([list.songs[$0]]).isEmpty }
        guard indexes.indices.contains(row) else { return }
        Task {
            do { try await store.remove(list, at: indexes[row]) }
            catch { store.show(error) }
        }
    }
}

struct BrowseCollection: View {
    @EnvironmentObject var store: MusicStore
    let item: RemoteItem
    let isArtist: Bool
    @State private var songs: [Track] = []
    @State private var page: String?
    @State private var catalogTotal: Int?
    @State private var loadedFirstPage = false
    @State private var loading = false
    @State private var playRequest: Bool?
    @State private var error: String?
    var body: some View {
        ZStack {
            if let error, songs.isEmpty {
                VStack {
                    NoMusic(symbol: "music.note.list", title: "Couldn’t load songs", message: error)
                    Button("Try again") { Task { await load() } }.buttonStyle(Primary()).padding()
                }
            } else if !loadedFirstPage { ProgressView() }
            else {
                CollectionView(title: item.label, songs: songs, artist: isArtist ? item : nil,
                               catalogTotal: catalogTotal, hasMore: page != nil,
                               loadMore: page == nil || loading || playRequest != nil ? nil : { Task { await load() } },
                               playCollection: { playRequest = $0 }, loadingCollection: loading || playRequest != nil)
            }
        }.task { if !loadedFirstPage { await load() } }
        .task(id: playRequest) {
            guard let shuffle = playRequest else { return }
            defer { playRequest = nil }
            let previous = store.player.queue
            do {
                let all = try await store.completeCollection(item, artist: isArtist, loaded: songs, next: page)
                try Task.checkCancellation()
                guard previous.current == store.player.queue.current,
                      previous.entries == store.player.queue.entries else { return }
                songs = all
                page = nil
                store.play(all, shuffle ? all.indices.randomElement() ?? 0 : 0, shuffle: shuffle)
            } catch { if !Task.isCancelled { store.show(error) } }
        }
    }
    private func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        error = nil
        do {
            let data = try await store.collection(item, artist: isArtist, page: page)
            try Task.checkCancellation()
            loadedFirstPage = true
            if page == nil { catalogTotal = data.catalogTotal }
            songs = (songs + data.tracks.compactMap(\.track)).unique
            page = data.nextPageToken?.nonempty
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
            if !songs.isEmpty { store.show(error) }
        }
    }
}
