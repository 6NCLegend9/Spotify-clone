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
