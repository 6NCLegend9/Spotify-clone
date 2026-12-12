import Foundation

/// Only the existing authenticated API session handles job requests and receipts.
/// AVPlayer receives a short-lived delivery URL or a separate private HLS URL.
@MainActor
protocol MediaAPI: AnyObject {
    func mediaRequest(_ body: [String: Any]?, timeout: TimeInterval) async throws -> MediaReply
}

struct MediaReply: Decodable {
    let enabled: Bool?
    let state: String?
    let receipt: String?
    let asset: Asset?

    struct Asset: Decodable {
        let url: String
        let expiresAt: Double
        let mimeType: String
        let codec: String

        var playableURL: URL? {
            guard mimeType == "video/mp4", codec == "h264/aac",
                  expiresAt > Date().timeIntervalSince1970 * 1000,
                  let parts = URLComponents(string: url),
                  parts.scheme == "https", let host = parts.host, !host.isEmpty,
                  parts.user == nil, parts.password == nil, parts.fragment == nil,
                  parts.percentEncodedPath.range(of: #"^/v1/assets/[a-f0-9]{32}$"#, options: .regularExpression) != nil,
                  let query = parts.queryItems,
                  query.contains(where: { $0.name == "signature" && $0.value?.isEmpty == false }),
                  query.contains(where: { $0.name == "expires" && $0.value?.isEmpty == false })
            else { return nil }
            return parts.url
        }
    }
}

/// One instance per song attempt. A working PC stream stays in place until the
/// next selection, when a fresh resolver checks the deployment again.
@MainActor
final class StreamResolver {
    enum Source: Equatable {
        case hosted(URL)
        case pc(URL)

        var url: URL {
            switch self {
            case .hosted(let url), .pc(let url): return url
            }
        }
    }

    enum Failure: Error { case unavailable, invalidTrack }

    private let api: MediaAPI
    private let track: Track
    private var pcURL: URL?
    private var receipt: String?
    private var cancelled = false
    private let pollInterval: Duration
    private let budget: Duration

    init(api: MediaAPI, track: Track, pcOrigin: String?,
         pollInterval: Duration = .milliseconds(1500), budget: Duration = .seconds(30)) {
        self.api = api
        self.track = track
        pcURL = track.streamURL(origin: pcOrigin)
        self.pollInterval = pollInterval
        self.budget = budget
    }

    func resolve() async throws -> Source {
        guard track.source == .youtube, Track.validVideoID(track.id) else { throw Failure.invalidTrack }
        do {
            try checkActive()
            let capability = try await api.mediaRequest(nil, timeout: 4)
            try checkActive()
            guard capability.enabled == true else { throw Failure.unavailable }

            let deadline = ContinuousClock.now + budget
            var body: [String: Any] = ["action": "create", "videoId": track.id,
                                      "mode": "video", "profile": "mp4-aac", "maxHeight": 1080]
            while true {
                try checkActive()
                let left = (deadline - ContinuousClock.now).components
                let seconds = Double(left.seconds) + Double(left.attoseconds) / 1e18
                guard seconds > 0 else { throw Failure.unavailable }
                let response = try await api.mediaRequest(body, timeout: seconds)
                if let ticket = response.receipt?.nonempty { receipt = ticket }
                try checkActive()
                guard let ticket = response.receipt?.nonempty, ContinuousClock.now < deadline else {
                    throw Failure.unavailable
                }
                switch response.state {
                case "pending":
                    try await Task.sleep(for: min(pollInterval, max(.zero, deadline - ContinuousClock.now)))
                    body = ["action": "poll", "receipt": ticket]
                case "ready":
                    guard let url = response.asset?.playableURL else { throw Failure.unavailable }
                    return .hosted(url)
                default:
                    throw Failure.unavailable
                }
            }
        } catch {
            if cancelled || Task.isCancelled {
                releaseJob()
                throw CancellationError()
            }
            guard let backup = fallback() else { throw Failure.unavailable }
            return backup
        }
    }

    /// Used both for an unreachable API and a failed or stalled hosted AVPlayerItem.
    func fallback() -> Source? {
        releaseJob()
        guard !cancelled, let url = pcURL else { return nil }
        pcURL = nil
        return .pc(url)
    }

    func cancel() {
        cancelled = true
        releaseJob()
    }

    private func checkActive() throws {
        try Task.checkCancellation()
        if cancelled { throw CancellationError() }
    }

    private func releaseJob() {
        guard let ticket = receipt else { return }
        receipt = nil
        Task { [api] in
            _ = try? await api.mediaRequest(["action": "cancel", "receipt": ticket], timeout: 5)
        }
    }
}
