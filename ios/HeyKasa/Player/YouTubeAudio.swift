import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(AVFoundation)
import AVFoundation
#endif

protocol DeviceAudio: Sendable {
    func recording(_ id: String) async -> AudioRecording?
    func discard(_ id: String) async
}

/// Prepare one queue entry. Promoting a pending download shares the original transfer.
@MainActor
final class QueueAudio: DeviceAudio {
    private let source: DeviceAudio
    private var next: (id: String, work: Task<AudioRecording?, Never>)?

    init(_ source: DeviceAudio) { self.source = source }

    func keepOnly(_ id: String?) {
        if next?.id != id {
            next?.work.cancel()
            next = nil
        }
    }

    func update(_ id: String?, playing: Bool) {
        keepOnly(id)
        guard playing, let id, next == nil else { return }
        next = (id, Task(priority: .utility) { [source] in
            guard !Task.isCancelled else { return nil }
            return await source.recording(id)
        })
    }

    func recording(_ id: String) async -> AudioRecording? {
        guard !Task.isCancelled else { return nil }
        keepOnly(id)
        if let job = next?.work {
            next = nil
            let result = await withTaskCancellationHandler { await job.value }
                onCancel: { job.cancel() }
            guard !Task.isCancelled else { return nil }
            if let result, FileManager.default.fileExists(atPath: result.stream.path) { return result }
        }
        return await source.recording(id)
    }

    func discard(_ id: String) async { await source.discard(id) }
}

private final class AudioTransfer: NSObject, URLSessionDownloadDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let count = Int(task.taskDescription ?? "") ?? 0
        guard count < 3, let original = task.originalRequest, let from = original.url,
              let url = newRequest.url, YouTubeAudio.mediaURL(from), YouTubeAudio.mediaURL(url)
        else { completionHandler(nil); return }
        task.taskDescription = String(count + 1)
        var next = URLRequest(url: url)
        next.setValue(original.value(forHTTPHeaderField: "Range"), forHTTPHeaderField: "Range")
        completionHandler(next)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {}

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        if totalBytesWritten > YouTubeAudio.maxTrack { downloadTask.cancel() }
    }
}

actor YouTubeAudio: DeviceAudio {
    struct Format {
        let url: URL
        let bytes: Int64
        let tag: Int
        let opus: Bool
    }

    enum Issue: Error { case unavailable, temporary, badFile }
    static let maxTrack: Int64 = 64 * 1024 * 1024
    static let cacheLimit: Int64 = 128 * 1024 * 1024
    private static let origin = "https://www.youtube.com"
    private static let version = "1.02"
    private static let types = ["m4a", "caf"]
    private let directory: URL
    private let session: URLSession
    private let files = FileManager.default

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("track-audio", isDirectory: true)) {
        self.directory = directory
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 42
        config.httpAdditionalHeaders = ["User-Agent": "HeyKasa/1.0"]
        session = URLSession(configuration: config, delegate: AudioTransfer(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    static func mediaURL(_ url: URL) -> Bool {
        url.scheme == "https" && url.host?.lowercased().hasSuffix(".googlevideo.com") == true &&
        (url.port ?? 443) == 443 && url.user == nil && url.password == nil &&
        url.fragment == nil && url.path == "/videoplayback"
    }

    static func formats(_ data: Data, id: String) -> [Format] {
        typealias Object = [String: Any]
        guard Track.validVideoID(id), let reply = try? JSONSerialization.jsonObject(with: data) as? Object,
              let status = reply["playabilityStatus"] as? Object, status["status"] as? String == "OK",
              let details = reply["videoDetails"] as? Object, details["videoId"] as? String == id,
              details["isLive"] as? Bool != true, let seconds = Int64(details["lengthSeconds"] as? String ?? ""),
              (1...86400).contains(seconds), let stream = reply["streamingData"] as? Object,
              stream["licenseInfos"] == nil, let rows = stream["adaptiveFormats"] as? [Object] else { return [] }
        var seen = Set<URL>()
        var candidates = [Format]()
        for row in rows {
            guard row["drmFamilies"] == nil, row["signatureCipher"] == nil, row["cipher"] == nil,
                  (row["audioTrack"] as? Object)?["audioIsDefault"] as? Bool != false,
                  let type = row["mimeType"] as? String, let tag = row["itag"] as? Int,
                  let length = Int64(row["contentLength"] as? String ?? ""), (1024...maxTrack).contains(length),
                  let ms = Int64(row["approxDurationMs"] as? String ?? ""), ms > 0,
                  (seconds * 1000 - 1500 ... seconds * 1000 + 1500).contains(ms),
                  let path = row["url"] as? String, let url = URL(string: path), mediaURL(url) else { continue }
            let opus = type.hasPrefix("audio/webm;") && type.contains("opus")
            guard opus || (type.hasPrefix("audio/mp4;") && type.contains("mp4a.40.")),
                  seen.insert(url).inserted else { continue }
            candidates.append(Format(url: url, bytes: length, tag: tag, opus: opus))
        }
        let order = [140, 139, 251, 250, 249]
        func rank(_ value: Format) -> (Int64, Int) {
            (value.bytes > 12 * 1024 * 1024 ? value.bytes : 0, order.firstIndex(of: value.tag) ?? order.count)
        }
        return Array(candidates.sorted { rank($0) < rank($1) }.prefix(6))
    }

    static func retryable(_ error: Error) -> Bool {
        if case Issue.temporary = error { return true }
        guard let failure = error as? URLError else { return false }
        return [.timedOut, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost,
                .dnsLookupFailed, .notConnectedToInternet].contains(failure.code)
    }

    private func checked(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse else { throw Issue.unavailable }
        if http.statusCode == 200 || http.statusCode == 206 { return http }
        guard http.value(forHTTPHeaderField: "Retry-After") == nil else { throw Issue.unavailable }
        switch http.statusCode {
        case 408, 500, 502, 503, 504: throw Issue.temporary
        case 404, 410, 416: throw Issue.badFile
        default: throw Issue.unavailable
        }
    }

    private func retry<T>(_ operation: () async throws -> T) async throws -> T {
        for attempt in 0...2 {
            try Task.checkCancellation()
            do { return try await operation() }
            catch {
                guard attempt < 2, Self.retryable(error) else { throw error }
                try await Task.sleep(for: .milliseconds(attempt == 0 ? 400 : 1250))
            }
        }
        throw Issue.unavailable
    }

    private func metadata(_ request: URLRequest) async throws -> Data {
        try await retry {
            let (data, reply) = try await session.data(for: request)
            guard try checked(reply).statusCode == 200, data.count <= 4 * 1024 * 1024
            else { throw Issue.unavailable }
            return data
        }
    }

    private func resolve(id: String, page: URL) async throws -> [Format] {
        let html = try await metadata(URLRequest(url: page, timeoutInterval: 9))
        let prefix = String(decoding: html.prefix(192 * 1024), as: UTF8.self)
        guard let match = prefix.range(of: #""VISITOR_DATA"\s*:\s*"[A-Za-z0-9_%.=-]{1,1024}""#,
                                       options: .regularExpression),
              let visitor = prefix[match].split(separator: "\"").last else { return [] }
        try Task.checkCancellation()
        var request = URLRequest(url: URL(string: Self.origin + "/youtubei/v1/player?prettyPrint=false")!,
                                 timeoutInterval: 9)
        request.httpMethod = "POST"
        request.allHTTPHeaderFields = ["Content-Type": "application/json", "Origin": Self.origin,
            "X-YouTube-Client-Name": "101", "X-YouTube-Client-Version": Self.version,
            "X-Goog-Visitor-Id": String(visitor)]
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "context": ["client": ["clientName": "VISIONOS", "clientVersion": Self.version, "hl": "en"]],
            "videoId": id,
            "playbackContext": ["contentPlaybackContext": ["html5Preference": "HTML5_PREF_WANTS"]]
        ] as [String: Any])
        return Self.formats(try await metadata(request), id: id)
    }
    private func size(_ url: URL) -> Int64 {
        let attrs = try? files.attributesOfItem(atPath: url.path)
        return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    }

    private func valid(_ url: URL) -> Bool {
        guard (1024...Self.maxTrack).contains(size(url)),
              let file = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? file.close() }
        guard let header = try? file.read(upToCount: 8) else { return false }
        if url.pathExtension == "caf" { return header.starts(with: "caff".utf8) }
        return header.dropFirst(4).elementsEqual("ftyp".utf8)
    }

    func trim(keeping current: URL, limit: Int64 = cacheLimit) {
        guard let contents = try? files.contentsOfDirectory(at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        func date(_ url: URL) -> Date {
            (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        }
        var used = size(current)
        for file in contents.sorted(by: { date($0) > date($1) })
        where Self.types.contains(file.pathExtension) && file.lastPathComponent != current.lastPathComponent {
            let bytes = size(file)
            if used + bytes > limit { try? files.removeItem(at: file) }
            else { used += bytes }
        }
    }

    func discard(_ id: String) {
        guard Track.validVideoID(id) else { return }
        for ext in Self.types { try? files.removeItem(at: directory.appendingPathComponent(id + "." + ext)) }
    }

    private func save(_ format: Format, id: String) async throws -> URL {
        var request = URLRequest(url: format.url)
        let range = "0-\(format.bytes - 1)"
        request.setValue("bytes=" + range, forHTTPHeaderField: "Range")
        let (temp, reply) = try await session.download(for: request)
        defer { try? files.removeItem(at: temp) }
        try Task.checkCancellation()
        let http = try checked(reply)
        guard http.mimeType == (format.opus ? "audio/webm" : "audio/mp4"),
              http.statusCode == 200 || http.value(forHTTPHeaderField: "Content-Range") == "bytes \(range)/\(format.bytes)",
              http.expectedContentLength == -1 || http.expectedContentLength == format.bytes,
              size(temp) == format.bytes else { throw Issue.badFile }
        let ext = format.opus ? "caf" : "m4a"
        let staged = files.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
        defer { try? files.removeItem(at: staged) }
        if format.opus {
            let source = try Data(contentsOf: temp, options: .mappedIfSafe)
            guard let audio = try? OpusCAF.convert(source) else { throw Issue.badFile }
            try audio.write(to: staged)
        } else {
            try files.moveItem(at: temp, to: staged)
        }
        guard valid(staged) else { throw Issue.badFile }
        #if canImport(AVFoundation)
        let asset = AVURLAsset(url: staged)
        guard (try? await asset.load(.isPlayable)) == true else { throw Issue.badFile }
        #endif
        try Task.checkCancellation()
        let target = directory.appendingPathComponent(id + "." + ext)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        discard(id)
        try files.moveItem(at: staged, to: target)
        return target
    }

    private func download(id: String, page: URL) async throws -> URL? {
        let choices = try await resolve(id: id, page: page)
        for (index, format) in choices.enumerated() {
            try Task.checkCancellation()
            do {
                if index == choices.count - 1 { return try await retry { try await save(format, id: id) } }
                return try await save(format, id: id)
            } catch Issue.badFile { continue }
            catch {
                guard index < choices.count - 1, Self.retryable(error) else { throw error }
                try await Task.sleep(for: .milliseconds(index == 0 ? 400 : 1250))
            }
        }
        return nil
    }

    func recording(_ id: String) async -> AudioRecording? {
        guard Track.validVideoID(id), !Task.isCancelled,
              let page = URL(string: Self.origin + "/watch?v=" + id) else { return nil }
        var file = Self.types.map { directory.appendingPathComponent(id + "." + $0) }.first(where: valid)
        if file == nil {
            file = await withTaskGroup(of: URL?.self) { group -> URL? in
                group.addTask { try? await self.download(id: id, page: page) }
                group.addTask { try? await Task.sleep(for: .seconds(60)); return nil }
                defer { group.cancelAll() }
                return await group.next() ?? nil
            }
        }
        guard let target = file, !Task.isCancelled else { return nil }
        try? files.setAttributes([.modificationDate: Date()], ofItemAtPath: target.path)
        trim(keeping: target)
        return AudioRecording(provider: .youtube, stream: target, page: page, license: nil, credit: nil)
    }
}
