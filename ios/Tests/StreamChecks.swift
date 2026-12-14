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

@main
enum StreamChecks {
    @MainActor static func main() async throws {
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
