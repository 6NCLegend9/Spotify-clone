import SwiftUI

struct SearchScreen: View {
    @EnvironmentObject var store: MusicStore
    @State private var query = ""
    @State private var kind = 0
    @State private var results: [RemoteItem] = []
    @State private var loading = false
    @State private var message: String?
    @State private var token: String?
    @State private var retry = 0
    @FocusState private var editing: Bool
    private let styles = ["Pop", "Hip-Hop", "Rock", "Electronic", "R&B", "Jazz", "Arabic", "Indie", "Classical", "Lo-fi"]
    private let hues = [0xAC435D,0x6B4893,0xA44C2C,0x086D7D,0x345AB1,0x84622F,0x287060,0x9D4668,0x3C5876,0x74508E]
    private var terms: String { String(query.trimmed.prefix(100)) }
    private var requestID: String { "\(store.tab)|\(store.user?.id ?? "")|\(kind)|\(retry)|\(terms)|\(store.searchOnDevice)" }
    private var cards: [RemoteItem] { store.snapshot?.lists ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Search").font(.printTitle(32))
                Spacer()
                if store.searchOnDevice, let count = store.snapshot?.count {
                    Text("\(count.formatted()) songs").font(.kasa(14)).foregroundStyle(Color.lagoon)
                }
            }.padding(.top, 12)
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                TextField("Songs, artists, playlists", text: $query)
                    .accessibilityIdentifier("search.field")
                    .focused($editing).submitLabel(.search).autocorrectionDisabled()
                    .onSubmit { store.rememberSearch(terms); retry += 1 }
                if !query.isEmpty {
                    SymbolButton("xmark.circle.fill", "Clear search", size: 18, tint: .muted) { query = "" }
                }
            }.padding(.leading, 16).padding(.trailing, 3).frame(minHeight: 50)
                .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 13))
            if !terms.isEmpty { Chips(scope: "search", labels: ["Songs", "Artists", "Playlists"], selection: $kind) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 11) {
                    if terms.isEmpty { browse }
                    else { searchResults }
                }.padding(.bottom, 28)
            }.scrollDismissesKeyboard(.immediately).scrollIndicators(.hidden)
        }.padding(.horizontal, 19).frame(maxWidth: 800)
            .task(id: requestID) {
                results = []; message = nil; token = nil; loading = false
                guard store.tab == 1, !terms.isEmpty else { return }
                loading = true
                do { try await Task.sleep(for: .milliseconds(store.searchOnDevice ? 115 : 340)) } catch { return }
                await search()
            }
            .onChange(of: store.user?.id) { _, _ in query = "" }
            .onChange(of: store.panel?.id) { _, panel in if panel != nil { editing = false } }
            .onChange(of: store.tab) { _, tab in if tab != 1 { editing = false } }
    }

    @ViewBuilder private var browse: some View {
        if !store.library.recentSearches.isEmpty {
            HStack {
                Text("Recent searches").font(.printTitle(21))
                Spacer()
                Button { store.clearSearches() } label: { Text("Clear").font(.kasa(14)).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle()) }
            }
            ScrollView(.horizontal) {
                HStack {
                    ForEach(Array(store.library.recentSearches.enumerated()), id: \.element) { index, value in
                        Button { query = value } label: {
                            Text(value).lineLimit(1).padding(.horizontal, 15).frame(minHeight: 44)
                                .background(Color.raised, in: Capsule()).contentShape(Capsule())
                        }.buttonStyle(.plain).accessibilityIdentifier("search.recent.\(index)")
                    }
                }
            }.scrollIndicators(.hidden)
        }
        Text("Browse all").font(.printTitle(23)).padding(.vertical, 6)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 136), spacing: 12)], spacing: 12) {
            ForEach(0..<(cards.isEmpty ? styles.count : cards.count), id: \.self) { i in
                let card = cards.isEmpty ? nil : cards[i]
                let title = card?.label ?? styles[i]
                Button {
                    editing = false
                    if let card {
                        store.panel = .browse(card, false)
                    } else {
                        query = title; kind = 0
                        store.rememberSearch(terms)
                    }
                } label: {
                    Text(title).font(.kasa(18, bold: true)).lineLimit(2).minimumScaleFactor(0.76)
                        .multilineTextAlignment(.leading).shadow(radius: 3).padding(13)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(height: 102, alignment: .top)
                        .background(alignment: .bottomTrailing) {
                            Group {
                                if let card { RemoteArt(url: card.thumbnail, size: 77) }
                                else { Image(systemName: "music.note.list").font(.system(size: 56)).opacity(0.4) }
                            }.rotationEffect(.degrees(23)).shadow(color: .black.opacity(0.36), radius: 8)
                                .offset(x: 15, y: 20).allowsHitTesting(false).accessibilityHidden(true)
                        }
                        .background(Color(hex: hues[i % hues.count]).gradient)
                        .clipShape(RoundedRectangle(cornerRadius: 13))
                        .contentShape(.interaction, RoundedRectangle(cornerRadius: 13))
                }.buttonStyle(.plain).accessibilityIdentifier("search.card.\(i)")
            }
        }
    }

    @ViewBuilder private var searchResults: some View {
        if kind == 0 && !results.isEmpty {
            Text("Songs").font(.printTitle(21))
            TrackRows(tracks: results.compactMap(\.track), scope: "search", onSelect: {
                editing = false
                store.rememberSearch(terms)
            })
        } else if kind != 0 {
            ForEach(results, id: \.id) { item in
                Button {
                    editing = false
                    store.rememberSearch(terms)
                    store.panel = .browse(item, kind == 1)
                } label: {
                    HStack(spacing: 13) {
                        RemoteArt(url: item.thumbnail, round: kind == 1)
                        Text(item.label).font(.kasa(16, bold: true)).lineLimit(2).multilineTextAlignment(.leading)
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.muted)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
        if loading { ProgressView().frame(maxWidth: .infinity).padding(20) }
        else if let message {
            NoMusic(symbol: "antenna.radiowaves.left.and.right.slash", title: "Search unavailable", message: message)
            Button("Try again") { retry += 1 }.buttonStyle(Primary())
        } else if results.isEmpty {
            NoMusic(symbol: "magnifyingglass", title: "No matches", message: "Try a song title or artist name.")
        } else if let token {
            Button { Task { await search(after: token) } } label: {
                Text("Load more").frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            }
        }
    }

    private func search(after page: String? = nil) async {
        guard page == nil || (!loading && page == token) else { return }
        let stamp = requestID
        loading = true
        defer { if requestID == stamp && !Task.isCancelled { loading = false } }
        do {
            let response = try await store.search(terms, kind: kind, page: page)
            guard stamp == requestID, !Task.isCancelled else { return }
            var seen = Set(results.map(\.id))
            results += response.results.filter { seen.insert($0.id).inserted }
            token = response.nextPageToken?.nonempty
        } catch {
            if stamp == requestID && !Task.isCancelled {
                message = error.localizedDescription
            }
        }
    }
}
