import SwiftUI
import AVFoundation
import MediaPlayer

@MainActor
final class Playback: ObservableObject {
    @Published var queue = PlaybackQueue() {
        didSet {
            if !remoteTokens.isEmpty { MPRemoteCommandCenter.shared().nextTrackCommand.isEnabled = canAdvance }
        }
    }
    @Published var expanded = false
    @Published private(set) var playing = false
    @Published private(set) var loading = false
    @Published private(set) var position: Double = 0
    @Published private(set) var duration: Double = 0
    @Published private(set) var failure: String?
    @Published private(set) var sleepUntil: Date?
    enum Delivery { case hosted, youtube }
    @Published private(set) var embed: YouTubeSession?
    @Published private(set) var delivery: Delivery?
    private let api: MediaAPI
    private var resolver: StreamResolver?
    private var resolution: Task<Void, Never>?
    private var pendingSeek: UUID?
    private var itemToken = UUID()
    var song: Track? { queue.current?.track }
    var didStart: ((Track) -> Void)?
    let engine = AVPlayer()
    private var observer: Any?
    private var itemState: NSKeyValueObservation?
    private var timeState: NSKeyValueObservation?
    private var notifications: [NSObjectProtocol] = []
    private var ended: NSObjectProtocol?
    private var failedToEnd: NSObjectProtocol?
    private var sleepTask: Task<Void, Never>?
    private var startup: Task<Void, Never>?
    private var shouldResume = false
    private var wantsPlay = false
    private var recorded = false
    private var remoteTokens: [(MPRemoteCommand, Any)] = []
    private var artwork: MPMediaItemArtwork?

    init(api: MediaAPI) {
        self.api = api
        engine.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
        observer = engine.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                                                  queue: .main) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        timeState = engine.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.observePlayback() }
        }
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName: AVAudioSession.interruptionNotification,
                                                 object: nil, queue: .main) { [weak self] notice in
            let type = notice.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let flags = notice.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            Task { @MainActor in
                guard let self else { return }
                if type == AVAudioSession.InterruptionType.began.rawValue {
                    let resume = self.wantsPlay
                    self.pause()
                    self.shouldResume = resume
                } else if self.shouldResume && AVAudioSession.InterruptionOptions(rawValue: flags).contains(.shouldResume) {
                    self.shouldResume = false
                    self.play()
                }
            }
        })
        notifications.append(center.addObserver(forName: AVAudioSession.routeChangeNotification,
                                                 object: nil, queue: .main) { [weak self] notice in
            if notice.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                Task { @MainActor in self?.pause() }
            }
        })
    }

    func start(_ tracks: [Track], at index: Int = 0, shuffle: Bool = false) {
        guard tracks.indices.contains(index) else { return }
        queue.start(tracks, at: index, random: shuffle)
        if song?.source == .youtube { expanded = true }
        prepare()
    }

    func restore(_ track: Track, position: Double) {
        guard song == nil else { return }
        queue.start([track], at: 0)
        prepare(autoplay: false, from: position)
    }

    func enqueue(_ track: Track, next: Bool = false) {
        if song == nil { start([track]); return }
        queue.enqueue(track, next: next)
    }

    func jump(to id: UUID) {
        guard queue.entries.contains(where: { $0.id == id }) else { return }
        queue.select(id)
        prepare()
    }

    func next(ended: Bool = false) {
        if queue.advance(ended: ended) { prepare() }
        else if ended {
            pause()
            position = duration
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    var canAdvance: Bool { queue.index + 1 < queue.entries.count || queue.loop == .all }

    func previous() {
        if position > 3 && failure == nil { seek(0); return }
        queue.previous()
        prepare()
    }

    func cycleLoop() {
        switch queue.loop {
        case .off: queue.loop = .all
        case .all: queue.loop = .one
        case .one: queue.loop = .off
        }
    }

    func scene(active: Bool) {
        if active, let sleepUntil, sleepUntil <= Date() {
            pause()
            setSleep(nil)
        }
    }

    func collapse() {
        // Only the layout changes. The same visible player continues in the dock.
        expanded = false
    }

    func setSleep(_ minutes: Int?) {
        sleepTask?.cancel()
        sleepUntil = nil
        guard let minutes else { return }
        sleepUntil = Date().addingTimeInterval(Double(minutes) * 60)
        sleepTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(minutes * 60)) } catch { return }
            self?.pause()
            self?.sleepUntil = nil
        }
    }

    func clear() {
        teardown()
        setSleep(nil)
        expanded = false
        queue = PlaybackQueue()
        duration = 0
        position = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func detachItem() {
        itemToken = UUID()
        pendingSeek = nil
        engine.pause()
        itemState = nil
        if let ended { NotificationCenter.default.removeObserver(ended) }
        ended = nil
        if let failedToEnd { NotificationCenter.default.removeObserver(failedToEnd) }
        failedToEnd = nil
        engine.replaceCurrentItem(with: nil)
        startup?.cancel()
        startup = nil
    }

    private func teardown() {
        resolution?.cancel()
        resolution = nil
        resolver?.cancel()
        resolver = nil
        embed?.stop()
        embed = nil
        delivery = nil
        detachItem()
        failure = nil
        recorded = false
        wantsPlay = false
        shouldResume = false
        playing = false
        loading = false
        artwork = nil
        for (command, target) in remoteTokens { command.removeTarget(target) }
        remoteTokens.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func prepare(autoplay: Bool = true, from start: Double = 0) {
        teardown()
        guard let track = song else { return }
        duration = track.duration
        position = start
        installCommands()
        wantsPlay = autoplay
        loading = autoplay
        if track.source == .imported {
            guard let file = track.mediaURL, FileManager.default.fileExists(atPath: file.path) else {
                fail("This file is missing. Import it again from Files.")
                return
            }
            if let image = track.localImage {
                artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            }
            attach(file)
            return
        }

        let route = StreamResolver(api: api, track: track)
        resolver = route
        resolution = Task { [weak self] in
            do {
                let source = try await route.resolve()
                guard let self, !Task.isCancelled, self.resolver === route else { return }
                self.resolution = nil
                self.attachStream(source)
            } catch {
                guard let self, !Task.isCancelled, self.resolver === route else { return }
                self.resolution = nil
                self.fail(self.playbackError)
            }
        }
    }

    private func attachStream(_ source: StreamResolver.Source) {
        switch source {
        case .hosted(let url):
            delivery = .hosted
            attach(url)
        case .youtube:
            delivery = .youtube
            guard let id = song?.id,
                  let session = YouTubeSession(id: id, owner: self, start: position, autoplay: wantsPlay)
            else { fail(playbackError); return }
            embed = session
        }
    }

    func embedChanged(_ state: Int, changed: Bool, time: Double?, duration length: Double?) {
        guard embed != nil, failure == nil else { return }
        if let length, length.isFinite, length > 0 { duration = length }
        if let time, time.isFinite, time >= 0, state == 1 || state == 2 { position = time }
        guard changed else { return }
        switch state {
        case 0:
            next(ended: true)
            return
        case 1:
            wantsPlay = true
            playing = true
            loading = false
            started()
        case 2, 5:
            wantsPlay = false
            playing = false
            loading = false
        case 3:
            playing = false
            loading = wantsPlay
        default: break
        }
        nowPlaying()
    }

    func embedFailed(_ code: Int) {
        embed?.stop()
        embed = nil
        let message = [100, 101, 150].contains(code)
            ? "This video is unavailable in the player. Try another version or open YouTube."
            : "YouTube couldn’t load. Check your connection and try again."
        fail(message)
    }

    private func attach(_ url: URL) {
        let item = AVPlayerItem(url: url)
        if delivery != nil { item.preferredForwardBufferDuration = 10 }
        let nonce = itemToken
        itemState = item.observe(\.status, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self, self.itemToken == nonce, let current = self.engine.currentItem else { return }
                if current.status == .failed { self.deliveryFailed(); return }
                if current.duration.seconds.isFinite { self.duration = current.duration.seconds }
            }
        }
        ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime,
                                                        object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard self?.itemToken == nonce else { return }
                self?.next(ended: true)
            }
        }
        failedToEnd = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime,
                                                              object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.itemToken == nonce else { return }
                self.deliveryFailed()
            }
        }
        engine.replaceCurrentItem(with: item)
        if position > 0 { seek(position) }
        if wantsPlay { startEngine() }
        else { nowPlaying() }
    }

    private func deliveryFailed() {
        guard failure == nil else { return }
        guard delivery == .hosted, let backup = resolver?.fallback() else {
            fail(playbackError)
            return
        }
        // Only the item changes. Keep queue identity, time, pause intent, the
        // expanded/mini layout and the existing play-history entry.
        if pendingSeek == nil, let time = engine.currentItem?.currentTime().seconds,
           time.isFinite, time > 0 { position = time }
        detachItem()
        playing = false
        loading = wantsPlay
        attachStream(backup)
    }

    func toggle() { if playing || loading { pause() } else { play() } }

    func play() {
        guard song != nil else { return }
        shouldResume = false
        let ended = position > 0 && duration > 0 && position >= duration - 0.15
        if failure != nil || ended { prepare(from: ended ? 0 : position); return }
        wantsPlay = true
        loading = true
        if let embed { embed.play(true); return }
        if resolution == nil { startEngine() }
    }

    private func startEngine() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
            try session.setActive(true)
            if delivery != nil { armTimeout() }
            engine.play()
            observePlayback()
        } catch { fail("Audio output is unavailable. Try again.") }
    }

    func pause() {
        startup?.cancel()
        startup = nil
        shouldResume = false
        wantsPlay = false
        embed?.play(false)
        engine.pause()
        playing = false
        loading = false
        nowPlaying()
    }

    func seek(_ value: Double) {
        guard value.isFinite else { return }
        position = min(max(0, value), max(0, duration))
        embed?.seek(position)
        // When resolving, attach() applies the latest seek to the eventual item.
        if engine.currentItem != nil {
            let id = UUID()
            pendingSeek = id
            engine.seek(to: CMTime(seconds: position, preferredTimescale: 600)) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.pendingSeek == id else { return }
                    self.pendingSeek = nil
                }
            }
        }
        nowPlaying()
    }

    private func tick() {
        guard let item = engine.currentItem else { return }
        if item.duration.seconds.isFinite { duration = item.duration.seconds }
        if item.status == .failed { deliveryFailed(); return }
        if pendingSeek == nil, item.status == .readyToPlay, item.currentTime().seconds.isFinite {
            position = max(0, item.currentTime().seconds)
        }
    }

    private func observePlayback() {
        guard engine.currentItem != nil else { return }
        playing = wantsPlay && engine.timeControlStatus == .playing
        loading = wantsPlay && !playing && failure == nil
        if playing {
            startup?.cancel()
            startup = nil
            started()
        } else if loading && song?.source == .youtube {
            armTimeout()
        }
        nowPlaying()
    }

    private func started() {
        guard !recorded, let song else { return }
        recorded = true
        didStart?(song)
    }

    private func fail(_ reason: String) {
        resolver?.cancel()
        pause()
        failure = reason
    }

    private var playbackError: String {
        song?.source == .youtube
            ? "Couldn’t load this video. Check your connection and try again."
            : "This audio file couldn’t be played."
    }

    private func armTimeout() {
        guard startup == nil else { return }
        let seconds = 12
        let token = itemToken
        startup = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            guard let self, self.itemToken == token, self.loading else { return }
            self.deliveryFailed()
        }
    }

    private func installCommands() {
        let center = MPRemoteCommandCenter.shared()
        func bind(_ command: MPRemoteCommand, _ handler: @escaping @MainActor (Playback) -> Void) {
            command.isEnabled = true
            let token = command.addTarget { [weak self] _ in
                Task { @MainActor in if let self { handler(self) } }
                return .success
            }
            remoteTokens.append((command, token))
        }
        bind(center.playCommand) { $0.play() }
        bind(center.pauseCommand) { $0.pause() }
        bind(center.togglePlayPauseCommand) { $0.toggle() }
        bind(center.nextTrackCommand) { $0.next() }
        bind(center.previousTrackCommand) { $0.previous() }
        center.changePlaybackPositionCommand.isEnabled = true
        let token = center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime else { return .commandFailed }
            Task { @MainActor in self?.seek(time) }
            return .success
        }
        remoteTokens.append((center.changePlaybackPositionCommand, token))
    }

    private func nowPlaying() {
        guard let song else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: song.title, MPMediaItemPropertyArtist: song.artist,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0
        ]
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPRemoteCommandCenter.shared().nextTrackCommand.isEnabled = canAdvance
    }
}
