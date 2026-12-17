import SwiftUI

struct HomeScreen: View {
    @EnvironmentObject var store: MusicStore
    @State private var selection = 0
    private var greeting: String {
        switch Calendar.current.component(.hour, from: Date()) {
        case 0..<12: return "Good morning"
        case 12..<18: return "Good afternoon"
        default: return "Good evening"
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 21) {
                HStack {
                    Wordmark()
                    Spacer()
                    if store.refreshing { ProgressView().controlSize(.small).padding(.trailing, 12) }
                    SymbolButton("gearshape", "Settings") { store.panel = .account }
                        .accessibilityIdentifier("home.settings")
                    Button { store.panel = store.user == nil ? .login : .account } label: {
                        Text(String(store.user?.label.prefix(1) ?? "K").uppercased())
                            .font(.kasa(16, bold: true)).foregroundStyle(Color.deep).frame(width: 33, height: 33)
                            .background(Color.lagoon, in: Circle()).frame(width: 44, height: 44).contentShape(Rectangle())
                    }.accessibilityIdentifier("home.account").accessibilityLabel(store.user == nil ? "Sign in" : "Account")
                }
                VStack(alignment: .leading, spacing: 10) {
                    Text(greeting).font(.printTitle(33)).lineLimit(1).minimumScaleFactor(0.7)
                    Chips(scope: "home", labels: ["All", "Music", "Made for you"], selection: $selection)
                }.zIndex(1)
                if selection == 2 && (store.user == nil || store.usingSnapshot) {
                    OnDevicePicks()
                } else {
                    let popular = store.popular
                    let recent = store.history.filter { $0.source == .youtube }
                    if selection == 0, let first = popular.first {
                        FeatureCard(first: first, tracks: popular)
                    }
                    if selection != 2 { shortcuts }
                    if !recent.isEmpty && selection != 2 { Rail(title: "Jump back in", tracks: recent) }
                    if !popular.isEmpty {
                        Rail(title: store.home?.basis == "popular" ? "Popular right now" : "Made for you", tracks: popular)
                    }
                    if selection != 1, let lists = store.home?.sections.forYou.playlists, !lists.isEmpty {
                        PlaylistRail(items: lists)
                    }
                    if !store.releases.isEmpty && selection != 2 { Rail(title: "New releases", tracks: store.releases) }
                    if !store.explore.isEmpty { Rail(title: "New to you", tracks: store.explore) }
                    if store.usingSnapshot {
                        Label("Catalog saved on this iPhone. Streaming needs internet.", systemImage: "music.note.list")
                            .font(.kasa(14)).foregroundStyle(Color.muted)
                    } else if store.offline {
                        HStack(spacing: 12) {
                            Image(systemName: "wifi.slash")
                            Text("The music catalog is unavailable.").font(.kasa(14))
                            Spacer()
                            Button("Retry") { Task { await store.refresh() } }.disabled(store.refreshing)
                        }.foregroundStyle(Color.muted).padding(15).background(Color.surface, in: RoundedRectangle(cornerRadius: 14))
                    }
                    if selection == 2 && store.popular.isEmpty && !store.offline && !store.refreshing {
                        NoMusic(symbol: "music.note", title: "Start your mix", message: "Like songs and follow artists to shape your recommendations.")
                    }
                }
            }.padding(.horizontal, 19).padding(.top, 6).padding(.bottom, 30).frame(maxWidth: 800)
        }
        .refreshable { await store.refresh() }.scrollIndicators(.hidden)
    }

    private var shortcuts: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 9), GridItem(.flexible())], spacing: 9) {
            QuickLink(title: "Liked Songs", symbol: "heart.fill", color: Color(hex: 0x6651AD)) {
                store.panel = .likes
            }
            QuickLink(title: "Recently played", symbol: "clock.arrow.circlepath", color: .ocean) {
                store.panel = .history
            }
            if selection == 0, let lists = store.snapshot?.lists,
               let top = lists.first(where: { $0.id == "top" }),
               let new = lists.first(where: { $0.id == "new" }) {
                QuickLink(title: "Top songs", symbol: "chart.bar.fill", color: Color(hex: 0x36578B)) {
                    store.panel = .browse(top, false)
                }
                QuickLink(title: "New releases", symbol: "sparkles", color: Color(hex: 0xAD5151)) {
                    store.panel = .browse(new, false)
                }
            }
        }
    }
}

private struct OnDevicePicks: View {
    @EnvironmentObject var store: MusicStore
    @State private var discoveries: [Track] = []

    var body: some View {
        let favorites = store.liked
        let recent = store.history
        let artists = store.library.followed.map(\.id) + (favorites + recent).compactMap(\.channelID)
        let known = Set(store.library.likes + store.library.history)
        VStack(alignment: .leading, spacing: 21) {
            if !discoveries.isEmpty { Rail(title: "From your artists", tracks: discoveries) }
            if !favorites.isEmpty { Rail(title: "Your favorites", tracks: favorites) }
            if !recent.isEmpty { Rail(title: "Jump back in", tracks: recent) }
            if discoveries.isEmpty && favorites.isEmpty && recent.isEmpty {
                NoMusic(symbol: "waveform", title: "Start your mix",
                        message: "Play a song, tap a heart or follow an artist to get picks on this iPhone.")
            }
            if !store.explore.isEmpty { Rail(title: "New to you", tracks: store.explore) }
            if !store.popular.isEmpty { Rail(title: "Popular right now", tracks: store.popular) }
        }
        .task(id: [artists, store.library.likes, store.library.history, [String(store.snapshot?.count ?? 0)]]) {
            let picks = try? await store.suggestions(artists: artists, excluding: known)
            if !Task.isCancelled { discoveries = picks ?? [] }
        }
    }
}

private struct QuickLink: View {
    let title: String
    let symbol: String
    let color: Color
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: symbol).font(.system(size: 17, weight: .semibold))
                    .frame(width: 43, height: 47).background(color.gradient)
                Text(title).font(.kasa(14, bold: true)).lineLimit(2).multilineTextAlignment(.leading)
                    .minimumScaleFactor(0.85).padding(.trailing, 4)
                Spacer(minLength: 0)
            }.frame(maxWidth: .infinity).background(.white.opacity(0.08))
                .clipShape(RoundedRectangle(cornerRadius: 9))
                .contentShape(RoundedRectangle(cornerRadius: 9))
        }.buttonStyle(.plain)
    }
}

private struct FeatureCard: View {
    @EnvironmentObject var store: MusicStore
    let first: Track
    let tracks: [Track]
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 19, style: .continuous)
        Button { store.play(tracks, 0) } label: {
            HStack(alignment: .bottom, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("IN ROTATION")
                        .font(.system(size: 10, weight: .bold)).tracking(2).foregroundStyle(Color.white)
                    Text(first.title).font(.printTitle(29)).lineLimit(2).minimumScaleFactor(0.7).multilineTextAlignment(.leading)
                    Text(first.artist).font(.kasa(15, bold: true)).lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "play.fill").font(.system(size: 18)).foregroundStyle(Color.deep)
                    .frame(width: 48, height: 48).background(Color.lagoon, in: Circle())
            }.padding(18)
            .frame(maxWidth: .infinity, minHeight: 200, alignment: .bottomLeading)
            .background {
                // A cropped image can still receive touches beyond the visible card.
                GeometryReader { proxy in
                    Art(track: first, size: max(proxy.size.height, proxy.size.width), radius: 0)
                        .frame(width: proxy.size.width, height: proxy.size.height).clipped()
                }.allowsHitTesting(false)
                LinearGradient(colors: [.clear, Color.deep.opacity(0.28), Color.deep.opacity(0.95)],
                               startPoint: .top, endPoint: .bottom).allowsHitTesting(false)
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(Color.line).allowsHitTesting(false))
            .contentShape(.interaction, shape)
        }.buttonStyle(.plain).contentShape(.interaction, shape)
            .accessibilityLabel("Play \(first.title) by \(first.artist)")
            .accessibilityIdentifier("home.feature")
    }
}

struct Rail: View {
    @EnvironmentObject var store: MusicStore
    let title: String
    let tracks: [Track]
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { store.panel = .songs(title, tracks) } label: {
                HStack {
                    Text(title).font(.printTitle(23))
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.muted)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14) {
                    ForEach(tracks.prefix(15).indices, id: \.self) { i in
                        let song = tracks[i]
                        Button { store.play(tracks, i) } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Art(track: song, size: 144).padding(.bottom, 4)
                                Text(song.title).font(.kasa(16, bold: true)).lineLimit(1)
                                Text(song.artist).font(.kasa(14)).foregroundStyle(Color.muted).lineLimit(1)
                            }.frame(width: 144, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain).contextMenu { TrackActions(track: song) }
                    }
                }.scrollTargetLayout()
            }.scrollTargetBehavior(.viewAligned).scrollIndicators(.hidden).scrollClipDisabled()
        }
    }
}

private struct PlaylistRail: View {
    @EnvironmentObject var store: MusicStore
    let items: [RemoteItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            Text("Playlists to explore").font(.printTitle(23))
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: 14) {
                    ForEach(items.prefix(12)) { item in
                        Button { store.panel = .browse(item, false) } label: {
                            VStack(alignment: .leading) {
                                RemoteArt(url: item.thumbnail, size: 144)
                                Text(item.label).font(.kasa(15, bold: true)).lineLimit(2).multilineTextAlignment(.leading)
                            }.frame(width: 144).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }.scrollIndicators(.hidden)
        }
    }
}
