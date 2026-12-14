import SwiftUI
import AVKit

private struct OutputPicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.activeTintColor = UIColor(Color.lagoon)
        view.tintColor = UIColor(Color.paper)
        return view
    }
    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}

struct MiniPlayer: View {
    @EnvironmentObject var player: Playback
    @EnvironmentObject var store: MusicStore

    var body: some View {
        if let song = player.song {
            let liked = store.library.likes.contains(song.id)
            if player.embed != nil {
                HStack(spacing: 6) {
                    Color.black.frame(width: 200, height: 200)
                        .anchorPreference(key: VideoSlot.self, value: .bounds) { $0 }
                    VStack(spacing: 7) {
                        Button { player.expanded = true } label: {
                            VStack(spacing: 4) {
                                Image(systemName: "chevron.up")
                                Text(song.title).font(.kasa(14, bold: true)).lineLimit(2)
                                Text(song.artist).font(.kasa(12)).lineLimit(1).foregroundStyle(Color.muted)
                            }.frame(maxWidth: .infinity, minHeight: 70).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityIdentifier("mini.expand")
                        ViewThatFits(in: .horizontal) {
                            transport
                            HStack(spacing: 0) {
                                SymbolButton(player.playing || player.loading ? "pause.fill" : "play.fill",
                                             player.playing || player.loading ? "Pause" : "Play", size: 17) { player.toggle() }
                                SymbolButton("forward.fill", "Next track", size: 16) { player.next() }
                                    .disabled(!player.canAdvance)
                            }
                        }
                        ProgressView(value: min(1, player.position / max(1, player.duration)))
                            .padding(.horizontal, 10)
                    }.frame(maxWidth: .infinity)
                }.frame(height: 200).background(Color.raised, in: RoundedRectangle(cornerRadius: 13))
            } else {
                HStack(spacing: 0) {
                    Button {
                        if player.failure != nil { player.play() }
                        player.expanded = true
                    } label: {
                        HStack(spacing: 9) {
                            if song.source == .youtube {
                                VideoSurface(player: player.engine)
                                    .frame(width: 68, height: 40)
                                    .clipShape(RoundedRectangle(cornerRadius: 7))
                                    .allowsHitTesting(false)
                            } else {
                                Art(track: song, size: 42, radius: 7)
                            }
                            VStack(alignment: .leading, spacing: 1) {
                                Text(song.title).font(.kasa(14, bold: true)).lineLimit(1)
                                Text(player.failure == nil ? song.artist : "Tap to retry")
                                    .font(.kasa(12)).lineLimit(1).foregroundStyle(Color.muted)
                            }
                            Spacer(minLength: 0)
                        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("mini.expand")
                        .accessibilityLabel(player.failure == nil ? "Now playing, \(song.title), \(song.artist)" : "Retry \(song.title)")
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 0) {
                            SymbolButton(liked ? "heart.fill" : "heart", liked ? "Unlike" : "Like",
                                         size: 17, tint: liked ? .lagoon : .paper) {
                                Task { await store.toggleLike(song) }
                            }
                            transport
                        }
                        transport
                    }.frame(maxWidth: 176)
                }
                .padding(.leading, 8).padding(.trailing, 3)
                .frame(height: 58)
                .background(Color.raised, in: RoundedRectangle(cornerRadius: 13))
                .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(Color.line).allowsHitTesting(false))
                .overlay(alignment: .bottom) {
                    GeometryReader { proxy in
                        Capsule().fill(.white.opacity(0.16)).overlay(alignment: .leading) {
                            Capsule().fill(Color.lagoon)
                                .frame(width: proxy.size.width * CGFloat(min(1, max(0, player.position / max(1, player.duration)))))
                        }
                    }.frame(height: 2).padding(.horizontal, 11).allowsHitTesting(false)
                }
                .gesture(DragGesture(minimumDistance: 24).onEnded { value in
                    if value.translation.height < -28 { player.expanded = true }
                    else if value.translation.width < -58 && player.canAdvance { player.next() }
                    else if value.translation.width > 58 { player.previous() }
                })
            }
        }
    }

    private var transport: some View {
        HStack(spacing: 0) {
            SymbolButton("backward.fill", "Previous track", size: 17) { player.previous() }
            Button { player.toggle() } label: {
                ZStack {
                    Circle().fill(Color.lagoon).frame(width: 34, height: 34)
                    if player.loading {
                        ProgressView().tint(.deep).controlSize(.small)
                    } else {
                        Image(systemName: player.playing ? "pause.fill" : "play.fill")
                            .font(.system(size: 15, weight: .bold)).foregroundStyle(Color.deep)
                    }
                }.frame(width: 44, height: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("mini.play").accessibilityLabel(player.playing || player.loading ? "Pause" : "Play")
            SymbolButton("forward.fill", "Next track", size: 17) { player.next() }
                .disabled(!player.canAdvance).opacity(player.canAdvance ? 1 : 0.38)
        }
    }
}

struct NowPlaying: View {
    @EnvironmentObject var player: Playback
    @EnvironmentObject var store: MusicStore
    @State private var offset: Double?
    @State private var page = 0
    @State private var lyrics: LyricSheet?
    @State private var lyricError = false
    @State private var lyricAttempt = 0

    var body: some View {
        GeometryReader { proxy in
            if let song = player.song {
                let edge = min(420, max(180, min(proxy.size.width - 48, proxy.size.height * 0.47)))
                ZStack {
                    Color.deep.ignoresSafeArea()
                    Art(track: song, size: max(proxy.size.height, proxy.size.width))
                        .blur(radius: 68).opacity(0.47)
                        .frame(width: proxy.size.width, height: proxy.size.height).clipped().ignoresSafeArea().allowsHitTesting(false)
                    LinearGradient(colors: [Color.ink.opacity(0.25), .deep.opacity(0.98)], startPoint: .top, endPoint: .bottom)
                        .ignoresSafeArea()
                    VStack(spacing: 7) {
                        header(song)
                        if player.embed != nil {
                            Color.black
                                .frame(width: min(620, max(200, proxy.size.width - 32)),
                                       height: max(200, min(620, proxy.size.width - 32) * 9 / 16))
                                .anchorPreference(key: VideoSlot.self, value: .bounds) { $0 }
                        } else if song.source == .youtube {
                            VideoSurface(player: player.engine)
                                .aspectRatio(16.0 / 9.0, contentMode: .fit)
                                .frame(maxWidth: 620)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .allowsHitTesting(false).accessibilityLabel("Music video")
                                .padding(.horizontal, 22)
                        }
                        ScrollViewReader { scroll in
                            ScrollView {
                                playerContent(song, edge: edge)
                            }
                            .scrollIndicators(.hidden)
                            .onChange(of: page) { _, value in
                                withAnimation { scroll.scrollTo(value == 0 ? "song" : "extras", anchor: .top) }
                            }
                        }
                    }
                }
                .onChange(of: player.queue.current?.id) { _, _ in
                    offset = nil
                    lyrics = nil
                    lyricError = false
                    if song.source != .youtube && page == 1 { page = 0 }
                }
                .task(id: "\(player.queue.current?.id.uuidString ?? "")-\(page)-\(lyricAttempt)") {
                    guard page == 1, song.source == .youtube else { return }
                    lyricError = false
                    do {
                        let result: LyricSheet = try await store.api.get("lyrics", [
                            "title": song.title, "artist": song.artist, "duration": String(Int(min(player.duration, 86_400_000)))])
                        if !Task.isCancelled { lyrics = result }
                    } catch { if !Task.isCancelled { lyricError = true } }
                }
            }
        }
        .background(Color.deep.ignoresSafeArea())
        .accessibilityAction(.escape) { player.collapse() }
    }

    private func playerContent(_ song: Track, edge: CGFloat) -> some View {
        VStack(spacing: 20) {
            if song.source != .youtube {
                Art(track: song, size: edge, radius: 18)
                    .shadow(color: .black.opacity(0.4), radius: 24, y: 14)
                    .padding(.vertical, 8)
            }
            if let error = player.failure { feedback(error) }
            VStack(spacing: 10) {
                songInfo(song)
                timeline
                controls
            }
            HStack(spacing: 5) {
                OutputPicker().frame(width: 44, height: 44)
                Spacer()
                if let until = player.sleepUntil {
                    Text(until, style: .timer).font(.caption.monospacedDigit()).foregroundStyle(Color.lagoon).fixedSize()
                }
                SymbolButton("moon.zzz", "Sleep timer", tint: player.sleepUntil == nil ? .paper : .lagoon) { store.panel = .sleep }
                if song.source == .youtube {
                    SymbolButton("quote.bubble", "Lyrics", tint: page == 1 ? .lagoon : .paper) { page = page == 1 ? 0 : 1 }
                }
                SymbolButton("list.bullet", "Queue", tint: page == 2 ? .lagoon : .paper) { page = page == 2 ? 0 : 2 }
            }
            if page == 1 && song.source == .youtube { lyricPanel.id("extras") }
            else if page == 2 { QueueContent().id("extras") }
            else if let next = player.queue.upcoming.first {
                Button { page = 2 } label: {
                    HStack(spacing: 12) {
                        Art(track: next.track, size: 45, radius: 6)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("UP NEXT").font(.caption2.bold()).tracking(1.3).foregroundStyle(Color.lagoon)
                            Text(next.track.title).font(.kasa(15, bold: true)).lineLimit(1)
                        }
                        Spacer()
                        Image(systemName: "chevron.up").font(.caption)
                    }.padding(12).background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }.padding(.horizontal, 22).padding(.bottom, 36).frame(maxWidth: 630).id("song")
    }

    private func header(_ song: Track) -> some View {
        HStack {
            SymbolButton("chevron.down", "Collapse player") { player.collapse() }
                .accessibilityIdentifier("player.collapse")
            Spacer()
            VStack(spacing: 3) {
                Capsule().fill(Color.muted.opacity(0.5)).frame(width: 33, height: 4)
                Text("NOW PLAYING").font(.system(size: 11, weight: .bold)).tracking(1.7)
            }
            Spacer()
            Menu {
                TrackActions(track: song)
                Button("Clear queue", role: .destructive) { player.clear() }
            } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle()) }
                .accessibilityLabel("Song options").tint(.paper)
        }.padding(.horizontal, 13).padding(.top, 4).contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 24).onEnded { if $0.translation.height > 32 { player.collapse() } })
    }

    private func feedback(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.kasa(15, bold: true))
            HStack(spacing: 20) {
                Button { player.play() } label: { Text("Retry").frame(minWidth: 48, minHeight: 44).contentShape(Rectangle()) }
                if let song = player.song, song.source == .youtube, Track.validVideoID(song.id),
                   let url = URL(string: "https://www.youtube.com/watch?v=" + song.id) {
                    Link("YouTube", destination: url).frame(minHeight: 44)
                }
                if player.canAdvance {
                    Button { player.next() } label: { Text("Skip").frame(minWidth: 48, minHeight: 44).contentShape(Rectangle()) }
                }
            }.font(.kasa(14, bold: true)).frame(minHeight: 36)
        }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.raised, in: RoundedRectangle(cornerRadius: 12))
    }

    private func songInfo(_ track: Track) -> some View {
        let liked = store.library.likes.contains(track.id)
        return HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(track.title).font(.printTitle(25)).lineLimit(2).minimumScaleFactor(0.7)
                Text(track.artist).font(.kasa(17)).foregroundStyle(Color.muted).lineLimit(1)
            }
            Spacer()
            SymbolButton(liked ? "heart.fill" : "heart", liked ? "Remove like" : "Like song", size: 23,
                         tint: liked ? .lagoon : .paper) { Task { await store.toggleLike(track) } }
        }
    }

    private var timeline: some View {
        VStack(spacing: 0) {
            Slider(value: Binding(get: { min(offset ?? player.position, max(player.duration, 1)) },
                                  set: { offset = $0 }), in: 0...max(1, player.duration), onEditingChanged: { editing in
                if !editing, let target = offset { player.seek(target); offset = nil }
            })
            .disabled(player.duration <= 0 || player.failure != nil).tint(.lagoon)
            .accessibilityLabel("Song progress").accessibilityValue(clockText(offset ?? player.position))
            HStack {
                Text(clockText(offset ?? player.position))
                Spacer()
                Text(clockText(player.duration))
            }.font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
        }
    }

    private var controls: some View {
        HStack(spacing: 0) {
            SymbolButton("shuffle", "Shuffle", tint: player.queue.shuffled ? .lagoon : .muted) { player.queue.toggleShuffle() }
                .accessibilityValue(player.queue.shuffled ? "On" : "Off")
            Spacer(minLength: 0)
            SymbolButton("backward.fill", "Previous", size: 26) { player.previous() }
            Spacer(minLength: 0)
            Button { player.toggle() } label: {
                ZStack {
                    Circle().fill(Color.paper).frame(width: 66, height: 66)
                    if player.loading { ProgressView().tint(.ink) }
                    else {
                        Image(systemName: player.playing ? "pause.fill" : "play.fill")
                            .font(.system(size: 26, weight: .bold)).foregroundStyle(Color.deep)
                            .offset(x: player.playing ? 0 : 2)
                    }
                }
            }.accessibilityIdentifier("player.play").accessibilityLabel(player.playing || player.loading ? "Pause" : "Play")
            Spacer(minLength: 0)
            SymbolButton("forward.fill", "Next", size: 26) { player.next() }
                .disabled(!player.canAdvance).opacity(player.canAdvance ? 1 : 0.38)
            Spacer(minLength: 0)
            SymbolButton(player.queue.loop == .one ? "repeat.1" : "repeat", "Repeat",
                         tint: player.queue.loop == .off ? .muted : .lagoon) { player.cycleLoop() }
                .accessibilityValue(player.queue.loop == .off ? "Off" : player.queue.loop == .one ? "One" : "All")
        }
    }

    private var lyricPanel: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text("Lyrics").font(.printTitle(22))
            if lyricError {
                Text("Lyrics are unavailable right now.").foregroundStyle(Color.muted)
                Button { lyricError = false; lyricAttempt += 1 } label: {
                    Text("Try loading lyrics again").frame(minHeight: 44).contentShape(Rectangle())
                }
            } else if let lyrics {
                if lyrics.lines.isEmpty { Text(lyrics.instrumental ? "Instrumental" : "No lyrics available.") }
                else {
                    let active = lyrics.synced ? lyrics.lines.lastIndex(where: { $0.time <= player.position }) : nil
                    ForEach(lyrics.lines.indices, id: \.self) { i in
                        Button { player.seek(lyrics.lines[i].time) } label: {
                            Text(lyrics.lines[i].text).multilineTextAlignment(.leading).font(.kasa(20, bold: true))
                                .foregroundStyle(active == i ? Color.lagoon : lyrics.synced ? .muted : .paper)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain).disabled(!lyrics.synced)
                    }
                    Link("Lyrics by LRCLIB", destination: URL(string: "https://lrclib.net")!).font(.kasa(13))
                }
            } else { ProgressView() }
        }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.raised, in: RoundedRectangle(cornerRadius: 16))
    }
}

struct QueueContent: View {
    @EnvironmentObject var store: MusicStore
    @EnvironmentObject var player: Playback
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Up next").font(.printTitle(23))
            if player.queue.upcoming.isEmpty {
                Text("Your queue is empty. Use a song’s menu to add it.").foregroundStyle(Color.muted)
            }
            ForEach(player.queue.upcoming) { entry in
                HStack {
                    Button {
                        if store.panel != nil { store.panel = nil }
                        player.jump(to: entry.id)
                    } label: {
                        HStack {
                            Art(track: entry.track, size: 44, radius: 6)
                            VStack(alignment: .leading) {
                                Text(entry.track.title).font(.kasa(16, bold: true)).lineLimit(1)
                                Text(entry.track.artist).font(.kasa(14)).foregroundStyle(Color.muted).lineLimit(1)
                            }
                            Spacer()
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel("Play \(entry.track.title)")
                    Menu {
                        Button("Move up") { player.queue.move(entry.id, by: -1) }.disabled(entry == player.queue.upcoming.first)
                        Button("Move down") { player.queue.move(entry.id, by: 1) }.disabled(entry == player.queue.upcoming.last)
                        Button("Remove", role: .destructive) { player.queue.remove(entry.id) }
                    } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle()) }
                        .accessibilityLabel("Queue options for \(entry.track.title)")
                }
            }
        }
    }
}
