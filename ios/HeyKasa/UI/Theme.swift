import SwiftUI

extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double((hex >> 16) & 255) / 255,
                  green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255, opacity: 1)
    }
    static let ink = Color(hex: 0x071328)
    static let deep = Color(hex: 0x040A18)
    static let surface = Color(hex: 0x0C1C38)
    static let raised = Color(hex: 0x122749)
    static let panel = Color(hex: 0x19325A)
    static let paper = Color(hex: 0xF2EEE6)
    static let muted = Color(hex: 0xA9B8CC)
    static let lagoon = Color(hex: 0x3CC8D8)
    static let ocean = Color(hex: 0x0E7385)
    static let line = Color.white.opacity(0.10)
}

extension Font {
    static func printTitle(_ size: CGFloat) -> Font {
        .custom("ShipporiMinchoB1-Bold", size: size, relativeTo: .title2)
    }
    static func kasa(_ size: CGFloat = 15, bold: Bool = false) -> Font {
        .custom(bold ? "ZenKakuGothicNew-Bold" : "ZenKakuGothicNew-Medium", size: size, relativeTo: .body)
    }
}

struct Waves: View {
    var body: some View {
        Canvas { ctx, size in
            for row in 0...Int(size.height / 10) + 1 {
                for column in -1...Int(size.width / 40) + 1 {
                    let center = CGPoint(x: CGFloat(column * 40 + (row % 2) * 20), y: CGFloat(row * 10))
                    for r: CGFloat in [20, 14, 8] {
                        let ring = Path(ellipseIn: CGRect(x: center.x-r, y: center.y-r, width: r*2, height: r*2))
                        if r == 20 { ctx.fill(ring, with: .color(.ink)) }
                        ctx.stroke(ring, with: .color(.lagoon), lineWidth: 1.05)
                    }
                }
            }
        }.allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct KasaBackdrop: View {
    var body: some View {
        ZStack(alignment: .top) {
            LinearGradient(colors: [Color(hex: 0x103649), .ink, .deep], startPoint: .topLeading, endPoint: .bottomTrailing)
            Waves().frame(height: 320).opacity(0.16)
                .mask(LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom))
        }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct Wordmark: View {
    var body: some View {
        HStack(spacing: 4) {
            Image("Mark").resizable().scaledToFit().frame(width: 27, height: 27)
            Text("HeyKasa").font(.printTitle(20)).foregroundStyle(Color.paper)
        }.accessibilityElement(children: .combine)
    }
}

struct Art: View {
    let track: Track?
    var size: CGFloat
    var radius: CGFloat = 10
    var body: some View {
        ZStack {
            LinearGradient(colors: [.ocean, .panel], startPoint: .topLeading, endPoint: .bottomTrailing)
            Image("Mark").resizable().scaledToFit().padding(size * 0.25)
            if let url = track?.thumbnail {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() }
                }
            } else if let image = track?.localImage {
                Image(uiImage: image).resizable().scaledToFill()
            }
        }
        .frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(.white.opacity(0.09)))
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct RemoteArt: View {
    let url: String?
    var size: CGFloat = 56
    var round = false
    var body: some View {
        ZStack {
            Color.raised
            Image("Mark").resizable().scaledToFit().padding(size / 4)
            AsyncImage(url: RemoteItem.safeImage(url)) { phase in
                if let image = phase.image { image.resizable().scaledToFill() }
            }
        }.frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: round ? size/2 : 9))
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct SymbolButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 19
    var tint: Color = .paper
    let action: () -> Void
    init(_ symbol: String, _ label: String, size: CGFloat = 19, tint: Color = .paper, action: @escaping () -> Void) {
        self.symbol = symbol; self.label = label; self.size = size; self.tint = tint; self.action = action
    }
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: size, weight: .medium))
                .foregroundStyle(tint).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(label)
    }
}

struct Primary: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.kasa(16, bold: true)).foregroundStyle(Color.deep)
            .frame(maxWidth: .infinity, minHeight: 50).background(Color.lagoon, in: Capsule())
            .contentShape(Capsule())
            .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
}

struct Chips: View {
    let scope: String
    let labels: [String]
    @Binding var selection: Int
    @ScaledMetric(relativeTo: .body) private var rowHeight: CGFloat = 44
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 7) {
                ForEach(labels.indices, id: \.self) { i in
                    Button { selection = i } label: {
                        Text(labels[i]).font(.kasa(14, bold: true)).lineLimit(1)
                            .foregroundStyle(selection == i ? Color.deep : .paper)
                            .padding(.horizontal, 15).frame(minHeight: 35)
                            .background(selection == i ? Color.lagoon : .white.opacity(0.09), in: Capsule())
                            .frame(height: max(44, rowHeight)).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .accessibilityIdentifier("\(scope).filter.\(i)")
                        .accessibilityAddTraits(selection == i ? .isSelected : [])
                }
            }
        }
        .frame(height: max(44, rowHeight))
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollIndicators(.hidden)
    }
}

struct TrackActions: View {
    @EnvironmentObject var store: MusicStore
    let track: Track
    var body: some View {
        let liked = store.library.likes.contains(track.id)
        Button { Task { await store.toggleLike(track) } } label: {
            Label(liked ? "Remove from Liked Songs" : "Like song", systemImage: liked ? "heart.slash" : "heart")
        }
        Button { store.panel = .add(track) } label: { Label("Add to playlist", systemImage: "text.badge.plus") }
        Button { store.queue(track, next: true) } label: { Label("Play next", systemImage: "text.insert") }
        Button { store.queue(track) } label: { Label("Add to queue", systemImage: "text.append") }
        if track.source == .youtube {
            Button { Task { await store.radio(track) } } label: { Label("Song radio", systemImage: "dot.radiowaves.left.and.right") }
            if let id = track.channelID?.nonempty {
                Button { store.panel = .browse(RemoteItem(id: id, title: track.artist, thumbnail: track.artwork), true) }
                label: { Label("Go to artist", systemImage: "person.crop.circle") }
            }
            ShareLink(item: Service.origin.appendingPathComponent("song/" + track.id))
        }
    }
}

private struct PlaybackBars: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let playing: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 15, paused: reduceMotion || !playing)) { tick in
            let phase = reduceMotion || !playing ? 0 : tick.date.timeIntervalSinceReferenceDate * 6
            HStack(alignment: .center, spacing: 3) {
                ForEach(0..<4, id: \.self) { i in
                    let level = CGFloat(sin(phase + Double(i) * 2.2))
                    Capsule().fill(Color.lagoon)
                        .frame(width: 3, height: playing ? 14 + level * 8 : 6)
                }
            }
        }
        .frame(width: 52, height: 52)
        .background(Color.deep.opacity(0.65), in: RoundedRectangle(cornerRadius: 7))
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct TrackRow: View {
    @EnvironmentObject var store: MusicStore
    @EnvironmentObject var player: Playback
    let track: Track
    var remove: (() -> Void)?
    var up: (() -> Void)?
    var down: (() -> Void)?
    var playID: String?
    let play: () -> Void
    var body: some View {
        let current = player.song?.id == track.id
        HStack(spacing: 0) {
            Button(action: play) {
                HStack(spacing: 12) {
                    Art(track: track, size: 52, radius: 7)
                        .overlay { if current { PlaybackBars(playing: player.playing) } }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title).font(.kasa(16, bold: true)).lineLimit(1)
                            .foregroundStyle(current ? Color.lagoon : .paper)
                        Text(track.artist).font(.kasa(14)).foregroundStyle(Color.muted).lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if store.library.likes.contains(track.id) {
                        Image(systemName: "heart.fill").font(.system(size: 13)).foregroundStyle(Color.lagoon)
                    } else if track.duration > 0 {
                        Text(clockText(track.duration)).font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
                    }
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityLabel("Play \(track.title) by \(track.artist)")
                .accessibilityIdentifier(playID ?? "track.play.\(track.id)")
            Menu {
                TrackActions(track: track)
                if let up { Button(action: up) { Label("Move up", systemImage: "arrow.up") } }
                if let down { Button(action: down) { Label("Move down", systemImage: "arrow.down") } }
                if let remove {
                    Button(role: .destructive, action: remove) { Label("Remove from playlist", systemImage: "minus.circle") }
                }
            } label: { Image(systemName: "ellipsis").frame(width: 44, height: 48).contentShape(Rectangle()) }
                .accessibilityLabel("Options for \(track.title)").tint(.paper)
        }.frame(minHeight: 61)
    }
}

struct TrackRows: View {
    @EnvironmentObject var store: MusicStore
    let tracks: [Track]
    var scope = "library"
    var onSelect: (() -> Void)? = nil
    var body: some View {
        LazyVStack(spacing: 4) {
            ForEach(tracks.indices, id: \.self) { i in
                TrackRow(track: tracks[i], playID: "\(scope).play.\(i)", play: {
                    onSelect?()
                    store.play(tracks, i)
                })
            }
        }
    }
}

struct NoMusic: View {
    let symbol: String
    let title: String
    let message: String
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 31)).foregroundStyle(Color.lagoon)
            Text(title).font(.printTitle(22))
            Text(message).foregroundStyle(Color.muted).font(.kasa())
        }.multilineTextAlignment(.center).padding(24).frame(maxWidth: .infinity)
    }
}
