import Foundation
import Security

enum KasaError: LocalizedError {
    case unavailable, expired, denied, invalidResponse, message(String)
    var errorDescription: String? {
        switch self {
        case .unavailable: return "HeyKasa is offline. Music on this iPhone is still available."
        case .denied: return "We couldn’t sign you in. Check your email, password and verification."
        case .expired: return "Your session has expired. Please sign in again."
        case .invalidResponse: return "HeyKasa returned an unexpected response. Please try again."
        case .message(let text): return text
        }
    }
}

private enum SessionKeychain {
    private static var key: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier ?? "app.heykasa.ios",
         kSecAttrAccount as String: Service.origin.absoluteString]
    }
    static func load() -> [HTTPCookie] {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let values = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [[String: Any]]
        else { return [] }
        return values.compactMap { row in
            let fields = Dictionary(uniqueKeysWithValues: row.map { (HTTPCookiePropertyKey(rawValue: $0.key), $0.value) })
            return HTTPCookie(properties: fields)
        }
    }

    static func replace(_ cookies: [HTTPCookie]) throws {
        if cookies.isEmpty {
            let status = SecItemDelete(key as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                throw KasaError.message("Couldn’t clear the saved session. Unlock this iPhone and try again.")
            }
            return
        }
        // Persist just the fields needed to reconstruct these first-party cookies.
        let values = cookies.map { cookie -> [String: Any] in
            var fields: [String: Any] = [
                HTTPCookiePropertyKey.name.rawValue: cookie.name,
                HTTPCookiePropertyKey.value.rawValue: cookie.value,
                HTTPCookiePropertyKey.domain.rawValue: cookie.domain,
                HTTPCookiePropertyKey.path.rawValue: cookie.path
            ]
            if cookie.isSecure { fields[HTTPCookiePropertyKey.secure.rawValue] = "TRUE" }
            if let expiry = cookie.expiresDate { fields[HTTPCookiePropertyKey.expires.rawValue] = expiry }
            return fields
        }
        let data = try PropertyListSerialization.data(fromPropertyList: values, format: .binary, options: 0)
        var fields: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(key as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            fields.merge(key) { old, _ in old }
            status = SecItemAdd(fields as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw KasaError.message("Unable to save your sign-in on this device.") }
    }
}

private final class SameOrigin: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class Service: MediaAPI {
    nonisolated static let origin: URL = {
        let live = URL(string: "https://heykasa.vercel.app")!
        #if DEBUG
        if let raw = ProcessInfo.processInfo.environment["HEYKASA_API_ORIGIN"],
           let url = URL(string: raw), url.host?.nonempty != nil, url.user == nil, url.password == nil,
           url.query == nil, url.fragment == nil, url.path == "" || url.path == "/",
           url.scheme == "https" || (url.scheme == "http" && ["localhost","127.0.0.1"].contains(url.host ?? "")) {
            return url
        }
        #endif
        return live
    }()

    private var session: URLSession
    private static func client() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 45
        return URLSession(configuration: config, delegate: SameOrigin(), delegateQueue: nil)
    }
    init() {
        session = Self.client()
        for cookie in SessionKeychain.load() { session.configuration.httpCookieStorage?.setCookie(cookie) }
    }

    private func send<T: Decodable>(_ request: URLRequest) async throws -> T {
        let owner = session
        let (data, response) = try await owner.data(for: request)
        try Task.checkCancellation()
        guard owner === session else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse else { throw KasaError.invalidResponse }
        guard (200...299).contains(http.statusCode) else {
            switch http.statusCode {
            case 401: throw KasaError.expired
            case 402, 502...504: throw KasaError.unavailable
            case 429: throw KasaError.message("Too many requests. Try again in a minute.")
            default:
                let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                let message = body?["message"] as? String ?? (body?["error"] as? [String: Any])?["message"] as? String
                throw KasaError.message(message ?? "The request failed (HTTP \(http.statusCode)). Please try again.")
            }
        }
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw KasaError.invalidResponse }
    }

    func get<T: Decodable>(_ route: String, _ parameters: [String: String] = [:]) async throws -> T {
        var parts = URLComponents(url: Self.origin.appendingPathComponent("api/" + route), resolvingAgainstBaseURL: false)!
        if !parameters.isEmpty {
            parts.queryItems = parameters.map { URLQueryItem(name: $0.key, value: $0.value) }
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let url = parts.url else { throw KasaError.invalidResponse }
        return try await send(URLRequest(url: url))
    }

    func change<T: Decodable>(_ route: String, _ body: [String: Any], method: String = "POST",
                              timeout: TimeInterval? = nil) async throws -> T {
        var request = URLRequest(url: Self.origin.appendingPathComponent("api/" + route))
        request.httpMethod = method
        if let timeout { request.timeoutInterval = timeout }
        request.setValue(Self.origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await send(request)
    }

    func mediaRequest(_ body: [String: Any]?, timeout: TimeInterval) async throws -> MediaReply {
        if let body { return try await change("media/resolve", body, timeout: timeout) }
        var request = URLRequest(url: Self.origin.appendingPathComponent("api/media/resolve"))
        request.timeoutInterval = timeout
        return try await send(request)
    }

    private struct CSRF: Decodable { let csrfToken: String }
    private struct Redirect: Decodable { let url: String }

    private func auth(_ action: String, fields: [String: String]) async throws {
        let csrf: CSRF = try await get("auth/csrf")
        var pairs = fields
        pairs["csrfToken"] = csrf.csrfToken
        pairs["json"] = "true"
        pairs["callbackUrl"] = "/"
        var params = URLComponents()
        params.queryItems = pairs.map { URLQueryItem(name: $0.key, value: $0.value) }
        var request = URLRequest(url: Self.origin.appendingPathComponent("api/auth/" + action))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = params.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(using: .utf8)
        let redirect: Redirect
        do { redirect = try await send(request) }
        catch KasaError.expired { throw KasaError.denied }
        guard let url = URLComponents(string: redirect.url),
              url.host == Self.origin.host, url.scheme == Self.origin.scheme, url.port == Self.origin.port,
              !(url.queryItems ?? []).contains(where: { $0.name == "error" || $0.name == "csrf" })
        else { throw KasaError.denied }
    }

    func identity() async throws -> Listener? {
        let response: SessionResponse = try await get("auth/session")
        if response.user != nil {
            let cookies = session.configuration.httpCookieStorage?.cookies(for: Self.origin) ?? []
            try SessionKeychain.replace(cookies.filter { $0.name.contains("next-auth.session-token") })
        } else { try SessionKeychain.replace([]) }
        return response.user
    }

    func login(email: String, password: String) async throws -> Listener {
        try reset()
        do {
            try await auth("callback/credentials", fields: ["email": email.trimmed, "password": password])
            guard let user = try await identity() else { throw KasaError.denied }
            return user
        } catch {
            try? reset()
            throw error
        }
    }
    func logout() async throws {
        try? await auth("signout", fields: [:])
        try reset()
    }
    func reset() throws {
        session.invalidateAndCancel()
        session = Self.client()
        try SessionKeychain.replace([])
    }

    func songs(_ ids: [String]) async throws -> [Track] {
        let requests = Array(Set(ids.filter(Track.validVideoID)))
        var found: [Track] = []
        for start in stride(from: 0, to: requests.count, by: 50) {
            let chunk = requests[start..<min(start + 50, requests.count)]
            let batch: CollectionResponse = try await get("youtube-videos", ["id": chunk.joined(separator: ",")])
            found += batch.tracks.compactMap(\.track)
        }
        return found
    }
}
