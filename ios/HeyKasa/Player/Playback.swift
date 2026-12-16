import SwiftUI
import UIKit
import AVFoundation
import MediaPlayer

@MainActor
final class Playback: ObservableObject {
    @Published var queue = PlaybackQueue() {
        didSet {
            if queue.current?.id == oldValue.current?.id && !remoteTokens.isEmpty {
                refreshNextAudio()
                nowPlaying()
            }
        }
    }
    @Published var expanded = false
    @Published private(set) var playing = false
    @Published private(set) var loading = false
    @Published private(set) var position: Double = 0
    @Published private(set) var duration: Double = 0
    @Published private(set) var failure: String?
    @Published private(set) var sleepUntil: Date?
    enum Delivery { case hosted, audio, youtube }
    @Published private(set) var recording: AudioRecording?
    private let audioSearch = AudioSearch()
    private let deviceAudio = QueueAudio(YouTubeAudio())
    @Published private var hostedVideo = false
    private var requestedVideo = false
    var videoMode: Bool { delivery == .youtube || (delivery == .hosted && hostedVideo) }
    var allowAudioSearch: () -> Bool = { true }
    @Published private(set) var embed: YouTubeSession?
    @Published private(set) var delivery: Delivery?
    private let api: MediaAPI
    private var resolver: StreamResolver?
    private var resolution: Task<Void, Never>?
    private var transfer: UIBackgroundTaskIdentifier = .invalid
    private var pendingSeek: UUID?
    private var itemToken = UUID()
    var song: Track? { queue.current?.track }
    var didStart: ((Track) -> Void)?
    var isLiked: ((Track) -> Bool)?
    var setLiked: ((Track, Bool) async -> Void)?
    private var inBackground = false
    private weak var departing: YouTubeSession?
    private var coverTask: Task<Void, Never>?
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

    func scene(_ phase: ScenePhase) {
        inBackground = phase == .background
        if phase == .inactive { departing = (wantsPlay || playing || loading) ? embed : nil }
        if inBackground, videoMode, failure == nil {
            if let embed, departing === embed { wantsPlay = true }
            if wantsPlay || playing || loading {
                selectMode(video: false)
                if wantsPlay { try? activateAudio() }
            }
        }
        if phase != .inactive { departing = nil }
        if phase == .active, embed != nil { nowPlaying() }
        if phase == .active, let sleepUntil, sleepUntil <= Date() {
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

    func refreshNextAudio() {
        let track = queue.nextAudioTrack
        deviceAudio.update(allowAudioSearch() ? track?.id : nil, playing: playing)
    }

    func clear() {
        deviceAudio.keepOnly(nil)
        teardown()
        setSleep(nil)
        expanded = false
        queue = PlaybackQueue()
        duration = 0
        position = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func forgetImport(_ id: String) {
        let active = song?.id == id
        let continuePlaying = wantsPlay && queue.upcoming.contains { $0.track.id != id }
        queue.forget(trackID: id)
        guard active else { return }
        if song == nil { clear() }
        else { prepare(autoplay: continuePlaying) }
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

    // Bridge the gap before AVPlayer starts, including queue changes while locked.
    private func beginTransfer() {
        guard wantsPlay, transfer == .invalid else { return }
        transfer = UIApplication.shared.beginBackgroundTask(withName: "Load selected song") { [weak self] in
            self?.endTransfer()
        }
    }

    private func endTransfer() {
        guard transfer != .invalid else { return }
        UIApplication.shared.endBackgroundTask(transfer)
        transfer = .invalid
    }

    private func teardown() {
        endTransfer()
        resolution?.cancel()
        resolution = nil
        resolver?.cancel()
        resolver = nil
        embed?.stop()
        embed = nil
        delivery = nil
        recording = nil
        detachItem()
        failure = nil
        recorded = false
        wantsPlay = false
        shouldResume = false
        playing = false
        loading = false
        coverTask?.cancel()
        coverTask = nil
        artwork = nil
        for (command, target) in remoteTokens { command.removeTarget(target) }
        remoteTokens.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func prepare(autoplay: Bool = true, from start: Double = 0,
                         videoOnly: Bool = false, switching: Bool = false) {
        let keepHistory = switching && recorded
        if !switching { deviceAudio.keepOnly(allowAudioSearch() ? song?.id : nil) }
        teardown()
        recorded = keepHistory
        requestedVideo = videoOnly
        hostedVideo = false
        guard let track = song else { return }
        if !switching { duration = track.duration }
        position = start
        installCommands()
        loadCover(track)
        wantsPlay = autoplay
        loading = autoplay
        if track.source == .imported {
            guard let file = track.mediaURL, FileManager.default.fileExists(atPath: file.path) else {
                fail("This file is missing. Import it again from Files.")
                return
            }
            attach(file)
            return
        }

        let allow = allowAudioSearch()
        let route = StreamResolver(api: api, track: track, search: allow ? audioSearch : nil,
                                   deviceAudio: allow ? deviceAudio : nil)
        resolver = route
        if videoOnly {
            guard let video = route.fallback() else { fail(playbackError); return }
            attachStream(video)
            return
        }
        beginTransfer()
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
        case .audio(let match):
            delivery = .audio
            recording = match
            attach(match.stream)
        case .youtube:
            endTransfer()
            recording = nil
            delivery = .youtube
            if inBackground { wantsPlay = false; loading = false }
            if wantsPlay { try? activateAudio() }
            guard let id = song?.id,
                  let session = YouTubeSession(id: id, owner: self, start: position, autoplay: wantsPlay)
            else { fail(playbackError); return }
            embed = session
            nowPlaying()
        }
    }

    func embedChanged(_ state: Int, changed: Bool, time: Double?, duration length: Double?) {
        guard embed != nil, failure == nil else { return }
        if inBackground && state == 1 { pause(); return }
        let previousDuration = duration
        if let length, length.isFinite, length > 0 { duration = length }
        if let time, time.isFinite, time >= 0, state == 1 || state == 2 { position = time }
        guard changed else {
            if abs(duration - previousDuration) > 0.5 { nowPlaying() }
            return
        }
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
            ? "This video is unavailable. Try another version."
            : "This video couldn’t load. Check your connection and try again."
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
                if current.duration.seconds.isFinite {
                    if let recording = self.recording, recording.provider != .youtube,
                       current.status == .readyToPlay, let song = self.song,
                       abs(current.duration.seconds - song.duration) > 3 {
                        self.deliveryFailed()
                        return
                    }
                    self.duration = current.duration.seconds
                    self.nowPlaying()
                }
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

    func selectMode(video: Bool) {
        guard song?.source == .youtube, video != videoMode else { return }
        if delivery == .hosted && failure == nil { requestedVideo = video; hostedVideo = video; return }
        var time = position
        if pendingSeek == nil, let current = engine.currentItem?.currentTime().seconds,
           current.isFinite, current > 0 { time = current }
        prepare(autoplay: wantsPlay || playing || failure != nil, from: time,
                videoOnly: video, switching: true)
    }

    private func deliveryFailed() {
        guard failure == nil, resolution == nil else { return }
        guard delivery == .hosted || delivery == .audio, let route = resolver else {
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
        recording = nil
        delivery = nil
        if let song { duration = song.duration }
        nowPlaying()
        resolution = Task { [weak self] in
            let backup = try? await route.nextSource()
            guard let self, !Task.isCancelled, self.resolver === route else { return }
            self.resolution = nil
            if let backup { self.attachStream(backup) }
            else { self.fail(self.playbackError) }
        }
    }

    func toggle() { if playing || loading { pause() } else { play() } }

    func play() {
        guard song != nil, !(embed != nil && inBackground) else { return }
        shouldResume = false
        let ended = position > 0 && duration > 0 && position >= duration - 0.15
        if failure != nil || ended {
            prepare(from: ended ? 0 : position, videoOnly: requestedVideo, switching: failure != nil)
            return
        }
        wantsPlay = true
        loading = true
        if let embed { try? activateAudio(); embed.play(true); return }
        if resolution == nil { startEngine() } else { beginTransfer() }
    }

    private func activateAudio() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
        try session.setActive(true)
    }

    private func startEngine() {
        do {
            try activateAudio()
            if delivery != nil { armTimeout() }
            engine.play()
            observePlayback()
        } catch { fail("Audio output is unavailable. Try again.") }
    }

    func pause() {
        departing = nil
        endTransfer()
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
        if item.duration.seconds.isFinite, item.duration.seconds != duration {
            duration = item.duration.seconds
            nowPlaying()
        }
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
            endTransfer()
            startup?.cancel()
            startup = nil
            started()
        } else if loading && song?.source == .youtube {
            armTimeout()
        }
        nowPlaying()
    }

    private func started() {
        refreshNextAudio()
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
        let seconds = recording == nil ? 12 : 8
        let token = itemToken
        startup = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            guard let self, self.itemToken == token, self.loading else { return }
            self.deliveryFailed()
        }
    }

    private func installCommands() {
        let center = MPRemoteCommandCenter.shared()
        let entry = queue.current?.id
        func bind(_ command: MPRemoteCommand, _ handler: @escaping @MainActor (Playback) -> Void) {
            command.isEnabled = true
            let token = command.addTarget { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.queue.current?.id == entry else { return }
                    handler(self)
                }
                return .success
            }
            remoteTokens.append((command, token))
        }
        bind(center.playCommand) { $0.play() }
        bind(center.pauseCommand) { $0.pause() }
        bind(center.togglePlayPauseCommand) { $0.toggle() }
        bind(center.nextTrackCommand) { $0.next() }
        bind(center.previousTrackCommand) { $0.previous() }
        let shuffle = center.changeShuffleModeCommand
        shuffle.isEnabled = true
        let shuffleToken = shuffle.addTarget { [weak self] event in
            guard let event = event as? MPChangeShuffleModeCommandEvent else { return .commandFailed }
            let enabled = event.shuffleType != .off
            Task { @MainActor in
                guard let self, self.queue.current?.id == entry, self.queue.shuffled != enabled else { return }
                self.queue.toggleShuffle()
            }
            return .success
        }
        remoteTokens.append((shuffle, shuffleToken))
        let like = center.likeCommand
        like.localizedTitle = "Like"
        like.localizedShortTitle = "Like"
        like.isEnabled = setLiked != nil
        let likeToken = like.addTarget { [weak self] event in
            guard let event = event as? MPFeedbackCommandEvent else { return .commandFailed }
            let liked = !event.isNegative
            Task { @MainActor in
                guard let self, self.queue.current?.id == entry, let track = self.song else { return }
                await self.setLiked?(track, liked)
                self.refreshLike()
            }
            return .success
        }
        remoteTokens.append((like, likeToken))
        center.changePlaybackPositionCommand.isEnabled = duration > 0
        let token = center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime else { return .commandFailed }
            Task { @MainActor in
                guard let self, self.queue.current?.id == entry else { return }
                self.seek(time)
            }
            return .success
        }
        remoteTokens.append((center.changePlaybackPositionCommand, token))
    }

    func refreshLike() {
        guard !remoteTokens.isEmpty, let song else { return }
        MPRemoteCommandCenter.shared().likeCommand.isActive = isLiked?(song) == true
    }

    private func loadCover(_ track: Track) {
        if let image = track.localImage ?? UIImage(named: "Mark") {
            artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        guard let url = track.thumbnail else { return }
        let entry = queue.current?.id
        coverTask = Task { [weak self] in
            let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 10)
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  data.count <= 8 * 1024 * 1024, !Task.isCancelled,
                  let image = UIImage(data: data),
                  let cover = await image.byPreparingThumbnail(ofSize: CGSize(width: 900, height: 900)),
                  !Task.isCancelled, let self, self.queue.current?.id == entry else { return }
            // Lock Screen artwork is square. Center the same crop used in the library.
            let side = min(cover.size.width, cover.size.height)
            let size = CGSize(width: side, height: side)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let square = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                cover.draw(at: CGPoint(x: (side - cover.size.width) / 2, y: (side - cover.size.height) / 2))
            }
            self.artwork = MPMediaItemArtwork(boundsSize: size) { _ in square }
            if self.recorded || self.embed != nil || self.engine.currentItem != nil { self.nowPlaying() }
        }
    }

    private func nowPlaying() {
        guard let song else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: song.title, MPMediaItemPropertyArtist: song.artist,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: queue.index,
            MPNowPlayingInfoPropertyPlaybackQueueCount: queue.entries.count,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0
        ]
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = !(inBackground && embed != nil)
        center.togglePlayPauseCommand.isEnabled = center.playCommand.isEnabled
        center.changePlaybackPositionCommand.isEnabled = duration > 0 && !loading
        center.nextTrackCommand.isEnabled = canAdvance
        center.changeShuffleModeCommand.currentShuffleType = queue.shuffled ? .items : .off
        refreshLike()
    }
}
