import SwiftUI
import UniformTypeIdentifiers

@main
struct HeyKasaApp: App {
    @StateObject private var store = MusicStore()
    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(store.player)
                .preferredColorScheme(.dark)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: MusicStore
    @EnvironmentObject var player: Playback
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var removeFile: Track?
    var body: some View {
        ZStack(alignment: .bottom) {
            KasaBackdrop()
            ZStack {
                HomeScreen().sectionVisible(store.tab == 0)
                SearchScreen().sectionVisible(store.tab == 1)
                LibraryScreen(removeFile: $removeFile).sectionVisible(store.tab == 2)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 2) {
                    if player.song != nil && !player.expanded {
                        MiniPlayer().padding(.horizontal, 10)
                    }
                    BottomTabs()
                }
                .background(LinearGradient(colors: [.deep.opacity(0.35), .deep, .deep], startPoint: .top, endPoint: .bottom).ignoresSafeArea())
            }.allowsHitTesting(!player.expanded).accessibilityHidden(player.expanded)
            if player.expanded && player.song != nil {
                NowPlaying().transition(reduce || player.song?.source == .youtube ? .opacity : .move(edge: .bottom))
            }
            if let notice = store.notice, store.panel == nil {
                Text(notice).font(.kasa(15, bold: true)).foregroundStyle(Color.deep)
                    .padding(.horizontal, 20).padding(.vertical, 12).background(Color.paper, in: Capsule())
                    .padding(.bottom, player.song == nil ? 78 : 142)
                    .transition(.opacity).allowsHitTesting(false)
            }
        }
        .overlayPreferenceValue(VideoSlot.self) { slot in
            GeometryReader { proxy in
                if let session = player.embed, let slot {
                    let rect = proxy[slot]
                    // Fit the entire player into the native preview without reloading it.
                    let scale = max(0.01, min(1, rect.width / 360, rect.height / 200))
                    YouTubeSurface(session: session)
                        .id(ObjectIdentifier(session))
                        .frame(width: rect.width / scale, height: rect.height / scale)
                        .scaleEffect(scale)
                        .position(x: rect.midX, y: rect.midY)
                        .accessibilityHidden(true)
                }
            }.allowsHitTesting(false)
        }
        .animation(reduce ? nil : .snappy(duration: 0.32), value: player.expanded)
        .sensoryFeedback(.selection, trigger: store.tab)
        .animation(reduce ? nil : .easeInOut(duration: 0.2), value: store.notice)
        .font(.kasa()).foregroundStyle(Color.paper).tint(.lagoon)
        .task { await store.boot() }
        .onChange(of: player.expanded) { _, expanded in
            if expanded {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
        }
        .onChange(of: phase) { _, value in
            player.scene(active: value == .active)
            if value == .active { Task { await store.refreshIfStale() } }
            if value == .background {
                if player.embed != nil { player.pause() }
                store.checkpoint()
            }
        }
        .sheet(item: $store.panel, onDismiss: {
            if store.importAfterDismiss {
                store.importAfterDismiss = false
                store.importing = true
            }
        }) { panel in
            PanelHost(panel: panel)
                .presentationBackground(Color.ink)
                .presentationDragIndicator(.visible)
                .preferredColorScheme(.dark)
                .font(.kasa()).foregroundStyle(Color.paper).tint(.lagoon)
        }
        .fileImporter(isPresented: $store.importing, allowedContentTypes: [.audio], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): Task { await store.importFiles(urls) }
            case .failure(let error): store.show(error)
            }
        }
        .alert("HeyKasa", isPresented: Binding(get: { store.errorText != nil && store.panel == nil },
                                                 set: { if !$0 { store.errorText = nil } })) {
            Button("OK") { store.errorText = nil }
        } message: { Text(store.errorText ?? "") }
        .confirmationDialog("Remove this song and its local copy from HeyKasa?",
                            isPresented: Binding(get: { removeFile != nil }, set: { if !$0 { removeFile = nil } }),
                            titleVisibility: .visible, presenting: removeFile) { song in
            Button("Remove \(song.title)", role: .destructive) { store.removeImport(song) }
        }
    }
}

private extension View {
    func sectionVisible(_ visible: Bool) -> some View {
        // Keep tab state while placing the active scroll view above all hidden
        // UIKit scroll containers, including their accessibility hit regions.
        opacity(visible ? 1 : 0)
            .allowsHitTesting(visible)
            .accessibilityHidden(!visible)
            .zIndex(visible ? 1 : 0)
    }
}

struct BottomTabs: View {
    @EnvironmentObject var store: MusicStore
    private let names = ["Home", "Search", "Your Library", "Create"]
    private let symbols = ["house", "magnifyingglass", "books.vertical", "plus"]
    var body: some View {
        HStack(spacing: 0) {
            ForEach(names.indices, id: \.self) { i in
                let selected = i == store.tab
                Button {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    if i == 3 { store.panel = .create } else { store.tab = i }
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: symbols[i] + (selected && (i == 0 || i == 2) ? ".fill" : ""))
                            .font(.system(size: 21, weight: selected ? .bold : .medium))
                        Text(names[i]).font(.kasa(11, bold: true)).lineLimit(1).minimumScaleFactor(0.75)
                    }.frame(maxWidth: .infinity, minHeight: 55)
                        .foregroundStyle(selected ? Color.lagoon : .muted).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("tab.\(i)")
                    .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.padding(.top, 4).padding(.horizontal, 5)
    }
}
