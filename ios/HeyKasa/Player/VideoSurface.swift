import SwiftUI
import AVFoundation

/// Each layout owns a display layer. Playback owns the player and its item.
struct VideoSurface: UIViewRepresentable {
    let player: AVPlayer

    final class Canvas: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var display: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    func makeUIView(context: Context) -> Canvas {
        let view = Canvas()
        view.backgroundColor = .black
        view.display.videoGravity = .resizeAspect
        view.display.player = player
        return view
    }

    func updateUIView(_ view: Canvas, context: Context) {
        if view.display.player !== player { view.display.player = player }
    }

    static func dismantleUIView(_ view: Canvas, coordinator: ()) {
        view.display.player = nil
    }
}

import WebKit

/// Both player layouts describe a slot. One WebKit view stays mounted at the root.
struct VideoSlot: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct YouTubeSurface: UIViewRepresentable {
    let session: YouTubeSession
    func makeUIView(context: Context) -> WKWebView { session.view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

@MainActor
final class YouTubeSession: NSObject, WKNavigationDelegate {
    let view: WKWebView
    private weak var owner: Playback?
    private var monitor: Task<Void, Never>?
    private var playVersion = 0
    private var seekVersion = 0
    private var wantsPlay: Bool
    private var target: Double
    private var lastState = -1

    init?(id: String, owner: Playback, start: Double, autoplay: Bool) {
        guard Track.validVideoID(id), let bundle = Bundle.main.bundleIdentifier,
              let origin = URL(string: "https://" + bundle.lowercased()),
              let path = Bundle.main.url(forResource: "YouTubePlayer", withExtension: "html"),
              let template = try? String(contentsOf: path, encoding: .utf8) else { return nil }
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        self.owner = owner
        wantsPlay = autoplay
        target = start
        super.init()
        view.navigationDelegate = self
        let html = template.replacingOccurrences(of: "__VIDEO_ID__", with: id)
            .replacingOccurrences(of: "__START_SECONDS__", with: String(Int(max(0, min(start, 86400)))))
            .replacingOccurrences(of: "__APP_ORIGIN__", with: origin.absoluteString)
        view.loadHTMLString(html, baseURL: origin)
        monitor = Task { [weak self] in
            var waiting = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                guard let self, let owner = self.owner, owner.embed === self else { return }
                let p = self.playVersion, s = self.seekVersion
                let js = "window.kasa && window.kasa(\(p),\(self.wantsPlay),\(s),\(self.target))"
                let result = try? await self.view.evaluateJavaScript(js) as? [String: Any]
                guard !Task.isCancelled, owner.embed === self else { return }
                guard p == self.playVersion, s == self.seekVersion else { continue }
                if let code = result?["error"] as? Int, code != 0 {
                    owner.embedFailed(code)
                    return
                }
                guard result?["ready"] as? Bool == true else {
                    waiting += 1
                    if waiting >= 60 { owner.embedFailed(-1); return }
                    continue
                }
                waiting = 0
                let state = result?["blocked"] as? Bool == true ? 2 : (result?["state"] as? Int ?? -1)
                let changed = self.lastState != state
                self.lastState = state
                if state == 1 || state == 2 { self.wantsPlay = state == 1 }
                owner.embedChanged(state, changed: changed, time: result?["time"] as? Double,
                                   duration: result?["duration"] as? Double)
            }
        }
    }

    func play(_ value: Bool) {
        wantsPlay = value
        playVersion += 1
        lastState = -1
        if !value { view.pauseAllMediaPlayback(completionHandler: nil) }
    }

    func seek(_ seconds: Double) {
        target = seconds
        seekVersion += 1
    }

    func stop() {
        monitor?.cancel()
        monitor = nil
        view.navigationDelegate = nil
        view.pauseAllMediaPlayback(completionHandler: nil)
        view.stopLoading()
        view.loadHTMLString("", baseURL: nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if owner?.embed === self { owner?.embedFailed(-1) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Keep top-level navigation local. Only YouTube's frame loads remote pages.
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        let url = action.request.url
        if url?.scheme == "about" || url?.host == Bundle.main.bundleIdentifier?.lowercased() {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }
}
