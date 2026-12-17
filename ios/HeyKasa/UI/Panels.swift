import SwiftUI

struct PanelHost: View {
    @EnvironmentObject var store: MusicStore
    let panel: Panel

    var body: some View {
        NavigationStack {
            ZStack {
                KasaBackdrop()
                content.frame(maxWidth: 680)
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Wordmark() }
                ToolbarItem(placement: .topBarTrailing) {
                    SymbolButton("xmark", "Close", size: 16) { store.panel = nil }.disabled(store.busy)
                        .accessibilityIdentifier("panel.close")
                }
            }
            .toolbarBackground(.hidden, for: .navigationBar)
            .overlay(alignment: .bottom) {
                if let message = store.notice {
                    Text(message).font(.kasa(14, bold: true)).foregroundStyle(Color.deep)
                        .padding(14).background(Color.paper, in: Capsule()).padding().allowsHitTesting(false)
                }
            }
            .alert("HeyKasa", isPresented: Binding(get: { store.errorText != nil },
                                                   set: { if !$0 { store.errorText = nil } })) {
                Button("OK") { store.errorText = nil }
            } message: { Text(store.errorText ?? "") }
        }.interactiveDismissDisabled(store.busy)
    }

    @ViewBuilder private var content: some View {
        switch panel {
        case .songs(let title, let tracks):
            CollectionView(title: title, songs: tracks)
        case .likes:
            CollectionView(title: "Liked Songs", songs: [], savedIDs: store.library.likes)
        case .history:
            CollectionView(title: "Recently played", songs: [], savedIDs: store.library.history)
        case .playlist(let id):
            if let list = store.library.playlists.first(where: { $0.id == id }) {
                CollectionView(title: list.name, songs: [], list: list)
            } else {
                NoMusic(symbol: "music.note.list", title: "Playlist unavailable", message: "This playlist is no longer in your library.")
            }
        case .browse(let item, let artist): BrowseCollection(item: item, isArtist: artist)
        default:
            ScrollView {
                VStack(alignment: .leading, spacing: 19) {
                    switch panel {
                    case .account: AccountSettings()
                    case .login: SignIn()
                    case .create:
                        Text("Create").font(.printTitle(30))
                        CollectionRow(title: "New playlist", subtitle: "Collect your favorite songs", symbol: "music.note.list", color: .ocean) {
                            store.panel = .newList(nil)
                        }
                        CollectionRow(title: "Import music", subtitle: "Copy audio from Files", symbol: "square.and.arrow.down", color: .raised) {
                            store.importAfterDismiss = true
                            store.panel = nil
                        }
                        CollectionRow(title: "Join a Jam", subtitle: "Listen together on HeyKasa web", symbol: "person.2.fill", color: .panel) {
                            store.panel = .join
                        }
                    case .join: JoinJam()
                    case .newList(let song): NewPlaylist(track: song)
                    case .add(let song): AddToPlaylist(track: song)
                    case .queue: QueueContent()
                    case .sleep: SleepTimer()
                    default: EmptyView()
                    }
                }.padding(22).frame(maxWidth: .infinity, alignment: .leading)
            }.scrollDismissesKeyboard(.interactively)
        }
    }
}

private struct AccountSettings: View {
    @EnvironmentObject var store: MusicStore
    @EnvironmentObject var player: Playback
    var body: some View {
        Text(store.user?.label ?? "Your account").font(.printTitle(28))
        if let user = store.user {
            if let email = user.email { Text(email).foregroundStyle(Color.muted) }
            Button(store.busy ? "Signing out…" : "Sign out") { Task { await store.logout() } }
                .buttonStyle(.bordered).disabled(store.busy)
        } else {
            Text("Sign in for HeyKasa streaming, playlists and likes. Guest playlists stay on this iPhone.")
                .foregroundStyle(Color.muted)
            Button("Log in") { store.panel = .login }.buttonStyle(Primary())
        }
        Divider()
        VStack(alignment: .leading, spacing: 6) {
            Toggle("Private listening", isOn: Binding(get: { store.privateMode }, set: store.setPrivate))
                .disabled(store.serverPrivate)
            Text(store.privacyPending ? "Activity stays private until we can verify your account settings." :
                    store.serverPrivate ? "Private session is enabled in your HeyKasa account." :
                    "Skip listening history, recent searches and resume position on this iPhone.")
                .font(.kasa(14)).foregroundStyle(Color.muted)
        }
        Text("HeyKasa downloads audio for the current and next songs on Wi-Fi or mobile data. The temporary cache holds up to 128 MiB. Private listening skips downloads.")
            .font(.kasa(13)).foregroundStyle(Color.muted)
        Text("If needed, HeyKasa searches Audius and Openverse by title and artist. Private listening skips these searches. Made using the Openverse API. Openverse does not endorse or certify HeyKasa.")
            .font(.kasa(13)).foregroundStyle(Color.muted)
        if player.song != nil {
            if let recording = player.recording, recording.provider != .youtube {
                DisclosureGroup("Song credits") {
                    Link(recording.provider.rawValue, destination: recording.page)
                    if let license = recording.license, let credit = recording.credit {
                        Link(credit, destination: license).font(.kasa(13)).foregroundStyle(Color.muted)
                    }
                }.id(recording.page)
            }
            Button { store.panel = .queue } label: { Label("Play queue", systemImage: "list.bullet").panelTarget() }
            Button { store.panel = .sleep } label: { Label("Sleep timer", systemImage: "moon.zzz").panelTarget() }
        }
        if let snapshot = store.snapshot {
            Label(store.usingSnapshot ? "Saved catalog · \(snapshot.count.formatted()) songs" : "Live catalog",
                  systemImage: store.usingSnapshot ? "internaldrive" : "arrow.triangle.2.circlepath")
                .foregroundStyle(Color.lagoon).font(.kasa(14))
        }
        Button {
            Task {
                await store.refresh()
                store.toast(store.offline ? "HeyKasa is offline. Your saved library is available." : "Library refreshed")
            }
        } label: {
            Label(store.refreshing ? "Refreshing…" : "Refresh library", systemImage: "arrow.clockwise").panelTarget()
        }.disabled(store.refreshing || store.busy)
        Divider()
        Text("HeyKasa on the web").font(.printTitle(20))
        if store.offline {
            Text("Online services are unavailable. Sign-in, lyrics and these links may not work.")
                .font(.kasa(14)).foregroundStyle(Color.muted)
        }
        WebLink(title: "Friends", path: "friends")
        WebLink(title: "Your Year", path: "your-year")
        WebLink(title: "Account settings", path: "settings")
        WebLink(title: "Privacy", path: "privacy")
        WebLink(title: "Terms", path: "terms")
        Text("Imported songs are available to all listeners on this iPhone. HeyKasa doesn’t upload the files.")
            .font(.kasa(14)).foregroundStyle(Color.muted)
    }
}

private struct WebLink: View {
    let title: String
    let path: String
    var body: some View {
        Link(destination: Service.origin.appendingPathComponent(path)) {
            Label(title, systemImage: "arrow.up.right.square").panelTarget()
        }
    }
}

private struct SignIn: View {
    @EnvironmentObject var store: MusicStore
    @State private var email = ""
    @State private var password = ""
    @FocusState private var passwordActive: Bool
    var body: some View {
        Text("Welcome back").font(.printTitle(30))
        Text(store.offline ? "Sign-in is currently unavailable. You can keep listening as a guest and try again later." :
               "Log in with your HeyKasa email and password.").foregroundStyle(Color.muted)
        TextField("Email address", text: $email).keyboardType(.emailAddress)
            .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.next).onSubmit { passwordActive = true }.kasaField()
        SecureField("Password", text: $password).textContentType(.password)
            .focused($passwordActive).submitLabel(.go).onSubmit { submit() }.kasaField()
        Button(store.busy ? "Signing in…" : "Log in", action: submit)
            .buttonStyle(Primary()).disabled(store.busy || email.trimmed.isEmpty || password.isEmpty)
        WebLink(title: "Reset password on the web", path: "reset-password")
        WebLink(title: "Create a HeyKasa account", path: "signup")
        Button { store.panel = nil } label: { Text("Continue as guest").panelTarget() }.disabled(store.busy)
    }
    private func submit() {
        guard !store.busy, !email.trimmed.isEmpty, !password.isEmpty else { return }
        passwordActive = false
        Task {
            do { try await store.login(email: email, password: password) }
            catch { store.show(error) }
            password = ""
        }
    }
}

private struct NewPlaylist: View {
    @EnvironmentObject var store: MusicStore
    let track: Track?
    @State private var name = ""
    @State private var sync = true
    private var canSync: Bool { store.user != nil && (track == nil || track?.source == .youtube) }
    var body: some View {
        Text("New playlist").font(.printTitle(28))
        if let track {
            HStack { Art(track: track, size: 56); Text(track.title).lineLimit(2) }
        }
        TextField("Playlist name", text: $name).submitLabel(.done).onSubmit { create() }.kasaField()
        if name.count > 80 { Text("Use 80 characters or fewer.").foregroundStyle(Color.orange) }
        if canSync { Toggle("Save to my HeyKasa account", isOn: $sync) }
        Text(canSync && sync ? "Synced playlists can contain catalog tracks." :
                "This playlist stays on this iPhone and can include imported music.")
            .font(.kasa(14)).foregroundStyle(Color.muted)
        Button(store.busy ? "Creating…" : "Create playlist", action: create).buttonStyle(Primary())
            .disabled(store.busy || name.trimmed.isEmpty || name.count > 80)
    }
    private func create() {
        guard !store.busy, !name.trimmed.isEmpty, name.count <= 80 else { return }
        Task {
            do { try await store.createList(name: name, track: track, sync: sync && canSync) }
            catch { store.show(error) }
        }
    }
}

private struct AddToPlaylist: View {
    @EnvironmentObject var store: MusicStore
    let track: Track
    var body: some View {
        Text("Add to playlist").font(.printTitle(27))
        Text(track.title).lineLimit(2).foregroundStyle(Color.muted)
        Button("New playlist") { store.panel = .newList(track) }.buttonStyle(Primary())
        if track.source != .youtube { Text("Choose a playlist on this iPhone.").foregroundStyle(Color.muted) }
        ForEach(store.library.playlists.filter {
            $0.editable(by: store.user) && ($0.isLocal || track.source == .youtube)
        }) { list in
            ListRow(list: list) {
                Task {
                    do { try await store.add(track, to: list) }
                    catch { store.show(error) }
                }
            }.disabled(store.busy)
        }
    }
}

private struct SleepTimer: View {
    @EnvironmentObject var store: MusicStore
    @EnvironmentObject var player: Playback
    var body: some View {
        Text("Sleep timer").font(.printTitle(28))
        if let end = player.sleepUntil {
            Text("Music will pause at \(end.formatted(date: .omitted, time: .shortened)).").foregroundStyle(Color.muted)
            Button("Turn timer off") { player.setSleep(nil); store.panel = nil }.buttonStyle(.bordered)
        }
        ForEach([5, 10, 15, 30, 45, 60, 90], id: \.self) { minutes in
            Button {
                player.setSleep(minutes)
                store.panel = nil
                store.toast("Pausing in \(minutes) minutes")
            } label: {
                Label("\(minutes) minutes", systemImage: "moon.stars")
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }
    }
}

private struct JoinJam: View {
    @Environment(\.openURL) private var openURL
    @State private var code = ""
    private var normalized: String { code.trimmed.uppercased() }
    var body: some View {
        Text("Join a Jam").font(.printTitle(28))
        Text("Enter your host’s six-character code. The room opens on HeyKasa web, where you may need to log in again.")
            .foregroundStyle(Color.muted)
        TextField("Jam code", text: $code).textInputAutocapitalization(.characters)
            .autocorrectionDisabled().font(.title2.monospaced()).kasaField()
        Button("Open room in browser") {
            openURL(Service.origin.appendingPathComponent("jam/" + normalized))
        }.buttonStyle(Primary()).disabled(normalized.count != 6 || !normalized.allSatisfy { "ABCDEFGHJKMNPQRSTUVWXYZ23456789".contains($0) })
    }
}

private extension View {
    func panelTarget() -> some View {
        frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }
    func kasaField() -> some View {
        padding(.horizontal, 16).frame(minHeight: 54)
            .background(Color.raised, in: RoundedRectangle(cornerRadius: 13))
            .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(Color.line))
    }
}
