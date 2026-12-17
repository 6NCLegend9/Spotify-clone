import Foundation

@MainActor
private final class TestAPI: MediaAPI {
    var replies: [String]
    var calls: [String] = []
    var receipts: [String] = []

    init(_ replies: [String]) { self.replies = replies }

    func mediaRequest(_ body: [String: Any]?, timeout: TimeInterval) async throws -> MediaReply {
        let action = body?["action"] as? String ?? "capability"
        calls.append(action)
        precondition(timeout > 0 && timeout <= 30)
        if action == "capability" {
            precondition(body == nil && timeout == 4)
        } else if action == "create" {
            precondition(body?["mode"] as? String == "video" && body?["profile"] as? String == "mp4-aac")
            precondition(body?["maxHeight"] as? Int == 1080 && body?["videoId"] as? String == "ABcd-ef_123")
        } else {
            receipts.append(body!["receipt"] as! String)
        }
        if action == "cancel" { return try decode(#"{"cancelled":true}"#) }
        precondition(!replies.isEmpty, "Unexpected request")
        let result = replies.removeFirst()
        if result == "offline" { throw URLError(.notConnectedToInternet) }
        return try decode(result)
    }

    private func decode(_ json: String) throws -> MediaReply {
        try JSONDecoder().decode(MediaReply.self, from: Data(json.utf8))
    }
}

@MainActor
private struct TestSearch: RecordingSearch {
    let recordings: [AudioRecording]
    func find(_ track: Track) async -> [AudioRecording] { recordings }
}

@main
enum StreamChecks {
    @MainActor static func testProviders() async throws {
        let song = Track(id: "ABcd-ef_123", title: "Artist – My Song", artist: "Artist", duration: 210)
        let row = """
        {"id":"aB12","title":"MY SONG","user":{"name":"Artist","is_available":true,"is_deactivated":false},
         "is_streamable":true,"duration":212,"is_available":true,"is_unlisted":false,
         "is_delete":false,"is_stream_gated":false,"access":{"stream":true},"permalink":"/artist/my-song"}
        """
        func choose(_ value: String) -> AudioRecording? {
            AudioRecording.select(Data("{\"data\":[\(value)]}".utf8), for: song, from: .audius)
        }
        guard let audio = choose(row) else { fatalError("Missing Audius match") }
        precondition(audio.stream.host == "api.audius.co" && audio.page.path == "/artist/my-song")
        for (old, new) in [
            ("MY SONG", "My Song (live)"), ("MY SONG", "My Song remix"), ("212", "213"),
            ("Artist", "Other artist"), ("aB12", "../fail"), ("\"stream\":true", "\"stream\":false"),
            ("\"is_stream_gated\":false", "\"is_stream_gated\":true"),
            ("\"is_unlisted\":false", "\"is_unlisted\":true")
        ] {
            precondition(choose(row.replacingOccurrences(of: old, with: new)) == nil)
        }
        precondition(choose(row + "," + row.replacingOccurrences(of: "aB12", with: "xy")) == nil)
        precondition(choose("not JSON") == nil)
        var unknown = song
        unknown.duration = 0
        precondition(!AudioRecording.eligible(unknown))
        let jam = """
        {"results":[{"source":"jamendo","creator":"Artist","category":"music","title":"My Song",
          "duration":210000,"license":"by","license_version":"3.0",
          "license_url":"https://creativecommons.org/licenses/by/3.0/",
          "foreign_landing_url":"https://www.jamendo.com/track/123",
          "url":"https://prod-1.storage.jamendo.com/?trackid=123&format=mp32"}]}
        """
        func open(_ json: String) -> AudioRecording? {
            AudioRecording.select(Data(json.utf8), for: song, from: .jamendo)
        }
        guard let second = open(jam) else { fatalError("Missing Jamendo match") }
        precondition(second.credit?.contains("CC BY 3.0") == true)
        for (old, new) in [("trackid=123", "trackid=321"), ("prod-1.", "example.com/"),
                           ("210000", "210"), ("by", "by-nc"), ("creativecommons.org", "example.org")] {
            precondition(open(jam.replacingOccurrences(of: old, with: new)) == nil)
        }
        let search = TestSearch(recordings: [audio, second])
        let route = StreamResolver(api: TestAPI(["offline"]), track: song, search: search)
        let one = try await route.resolve()
        let two = try await route.nextSource()
        let three = try await route.nextSource()
        precondition(one == .audio(audio) && two == .audio(second) && three == .youtube)
        precondition(route.fallback() == nil)
        let video = StreamResolver(api: TestAPI(["offline"]), track: song, search: search)
        _ = try await video.resolve()
        precondition(video.fallback() == .youtube && video.fallback() == nil)
        print("Passed exact recording, access, license, ambiguity, provider failover and video checks.")
    }

    @MainActor static func testDeviceAudio() async throws {
        let id = "ABcd-ef_123"
        let json = """
        {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"ABcd-ef_123","lengthSeconds":"210"},
         "streamingData":{"adaptiveFormats":[{"itag":140,"mimeType":"audio/mp4; codecs=mp4a.40.2",
          "contentLength":"4212000","approxDurationMs":"210341",
          "url":"https://audio.googlevideo.com/videoplayback?itag=140"}]}}
        """
        func accepted(_ input: String) -> Bool {
            YouTubeAudio.formats(Data(input.utf8), id: id).first?.bytes == 4212000
        }
        precondition(accepted(json))
        let webm = json.replacingOccurrences(of: "audio/mp4; codecs=mp4a.40.2", with: "audio/webm; codecs=opus")
            .replacingOccurrences(of: "140", with: "251")
        precondition(YouTubeAudio.formats(Data(webm.utf8), id: id).first?.opus == true)
        precondition(!accepted(webm.replacingOccurrences(of: "opus", with: "vorbis")))
        precondition(YouTubeAudio.retryable(URLError(.timedOut)))
        precondition(!YouTubeAudio.retryable(URLError(.userAuthenticationRequired)))
        precondition(!YouTubeAudio.retryable(YouTubeAudio.Issue.unavailable))
        precondition((try? OpusCAF.convert(Data([0x1a, 0x45, 0xdf, 0xa3, 0xff]))) == nil)
        for (key, value) in [(id, "ABcd-ef_124"), ("OK", "LOGIN_REQUIRED"), ("audio/mp4", "video/mp4"),
                             ("4212000", "999999999"), ("210341", "70000"), ("https:", "http:"),
                             (".com/", ".com.evil.invalid/"), ("\"itag\"", "\"cipher\":\"locked\",\"itag\"")] {
            precondition(!accepted(json.replacingOccurrences(of: key, with: value)))
        }

        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        let file = dir.appendingPathComponent(id + ".m4a")
        let old = dir.appendingPathComponent("old.m4a")
        try (Data(count: 4) + Data("ftyp".utf8) + Data(count: 1024)).write(to: file)
        try Data(count: 800).write(to: old)
        let cache = YouTubeAudio(directory: dir)
        await cache.trim(keeping: file, limit: 1500)
        precondition(!fm.fileExists(atPath: old.path))
        let song = Track(id: id, title: "My Song", artist: "Artist")
        let api = TestAPI(["offline"])
        let ahead = QueueAudio(cache)
        ahead.update(id, playing: true)
        ahead.update(id, playing: true)
        let route = StreamResolver(api: api, track: song, deviceAudio: ahead)
        guard case .audio(let recording) = try await route.resolve() else { fatalError("No cached file") }
        precondition(recording.provider == .youtube && recording.stream == file && api.calls.isEmpty)
        let fallback = try await route.nextSource()
        precondition(fallback == .youtube && !fm.fileExists(atPath: file.path) && api.calls == ["capability"])
        print("Passed mobile audio validation, local replay, eviction and failure recovery.")
    }

    @MainActor static func main() async throws {
        try await testDeviceAudio()
        try await testProviders()
        let song = Track(id: "ABcd-ef_123", title: "Track", artist: "Artist")
        let embed = StreamResolver.Source.youtube
        let expires = Int(Date().timeIntervalSince1970) + 3600
        let address = "https://media.example.org/v1/assets/" + String(repeating: "a", count: 32)
            + "?expires=\(expires)&signature=" + String(repeating: "b", count: 64)
        let hosted = StreamResolver.Source.hosted(URL(string: address)!)
        let online = #"{"enabled":true}"#
        let pending = #"{"state":"pending","receipt":"ticket1"}"#
        let ready = """
        {"state":"ready","receipt":"ticket2","asset":{"url":"\(address)",
         "expiresAt":\(expires * 1000),"mimeType":"video/mp4","codec":"h264/aac"}}
        """
        let api = TestAPI([online, pending, ready])
        let active = StreamResolver(api: api, track: song, pollInterval: .zero)
        let primary = try await active.resolve()
        precondition(primary == hosted && api.calls == ["capability", "create", "poll"])
        precondition(api.receipts == ["ticket1"])
        precondition(active.fallback() == embed && active.fallback() == nil)
        active.cancel()
        for _ in 0..<100 where api.calls.last != "cancel" { await Task.yield() }
        precondition(api.receipts == ["ticket1", "ticket2"])

        // Every new track gets a fresh capability check, even after an outage.
        let recovery = TestAPI(["offline", online, ready])
        let first = try await StreamResolver(api: recovery, track: song).resolve()
        let next = StreamResolver(api: recovery, track: song)
        let second = try await next.resolve()
        precondition(first == embed && second == hosted)
        next.cancel()

        for replies in [
            [#"{"enabled":false,"reason":"authentication_required"}"#],
            [#"{"enabled":false,"reason":"service_disabled"}"#],
            ["invalid JSON"], [online, "offline"], [online, pending, "offline"],
            [online, #"{"state":"failed","receipt":"ticket1"}"#],
            [online, ready.replacingOccurrences(of: "https://", with: "http://")],
            [online, ready.replacingOccurrences(of: "/v1/assets/", with: "/invalid/")],
            [online, ready.replacingOccurrences(of: "signature=", with: "missing=")],
            [online, ready.replacingOccurrences(of: String(expires * 1000), with: "1")],
            [online, ready.replacingOccurrences(of: "h264/aac", with: "vp9/opus")],
            [online, ready.replacingOccurrences(of: "ticket2", with: "")]
        ] {
            let route = StreamResolver(api: TestAPI(replies), track: song, pollInterval: .zero)
            let selected = try await route.resolve()
            precondition(selected == embed && route.fallback() == nil)
        }
        let slow = TestAPI([online, pending])
        let limited = StreamResolver(api: slow, track: song,
                                     pollInterval: .milliseconds(30), budget: .milliseconds(10))
        let timedOut = try await limited.resolve()
        precondition(timedOut == embed && !slow.calls.contains("poll"))

        let staleAPI = TestAPI([online, pending])
        let stale = StreamResolver(api: staleAPI, track: song)
        let task = Task { try await stale.resolve() }
        while !staleAPI.calls.contains("create") { await Task.yield() }
        stale.cancel()
        task.cancel()
        do { _ = try await task.value; fatalError("Cancelled selection returned a stream") }
        catch is CancellationError {}
        for _ in 0..<100 where staleAPI.calls.last != "cancel" { await Task.yield() }
        precondition(staleAPI.receipts == ["ticket1"] && stale.fallback() == nil)

        let file = Track(id: "file:local", title: "", artist: "", source: .imported)
        do {
            _ = try await StreamResolver(api: TestAPI([]), track: file).resolve()
            fatalError("An imported file reached the network")
        } catch StreamResolver.Failure.invalidTrack {}
        print("Passed hosted playback, YouTube fallback, recovery, pending jobs, cancellation and validation checks.")
    }
}
