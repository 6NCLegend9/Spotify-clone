import AVFoundation
import UIKit
import ImageIO

private let importCovers: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 20
    cache.totalCostLimit = 32 * 1024 * 1024
    return cache
}()

extension Track {
    var localImage: UIImage? {
        if source == .imported, let artwork, artwork == (artwork as NSString).lastPathComponent {
            if let image = importCovers.object(forKey: artwork as NSString) { return image }
            guard let image = UIImage(contentsOfFile: Disk.music.appendingPathComponent(artwork).path) else { return nil }
            let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
            importCovers.setObject(image, forKey: artwork as NSString, cost: cost)
            return image
        }
        return nil
    }

    static func importAudio(_ sourceURL: URL) async throws -> Track {
        let access = sourceURL.startAccessingSecurityScopedResource()
        defer { if access { sourceURL.stopAccessingSecurityScopedResource() } }
        let fileID = UUID().uuidString
        let dir = Disk.music
        let manager = FileManager.default
        try manager.createDirectory(at: dir, withIntermediateDirectories: true)
        let ext = sourceURL.pathExtension.lowercased()
        guard !ext.isEmpty, ext.count <= 8, ext.allSatisfy({ $0.isLetter || $0.isNumber }) else {
            throw KasaError.message("Choose a music file from Files.")
        }
        let url = dir.appendingPathComponent(fileID).appendingPathExtension(ext)
        let coverURL = dir.appendingPathComponent(fileID + ".jpg")
        var accepted = false
        defer {
            if !accepted {
                try? manager.removeItem(at: url)
                try? manager.removeItem(at: coverURL)
            }
        }
        try manager.copyItem(at: sourceURL, to: url)
        let asset = AVURLAsset(url: url)
        let seconds = try await asset.load(.duration).seconds
        let audio = try await asset.loadTracks(withMediaType: .audio)
        guard seconds.isFinite, seconds > 0, !audio.isEmpty, try await asset.load(.isPlayable) else {
            throw KasaError.message("This file doesn’t contain playable audio.")
        }
        var title = sourceURL.deletingPathExtension().lastPathComponent
        var artist = "On my iPhone"
        var artwork: String?
        for item in (try? await asset.load(.commonMetadata)) ?? [] {
            if item.commonKey == .commonKeyTitle, let value = try? await item.load(.stringValue), !value.trimmed.isEmpty {
                title = value
            }
            if item.commonKey == .commonKeyArtist, let value = try? await item.load(.stringValue), !value.trimmed.isEmpty {
                artist = value
            }
            if item.commonKey == .commonKeyArtwork, let data = try? await item.load(.dataValue),
               let image = CGImageSourceCreateWithData(data as CFData, nil),
               let thumb = CGImageSourceCreateThumbnailAtIndex(image, 0, [
                 kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 800,
                 kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary),
               let jpeg = UIImage(cgImage: thumb).jpegData(compressionQuality: 0.86) {
                try jpeg.write(to: coverURL, options: .atomic)
                artwork = coverURL.lastPathComponent
            }
        }
        accepted = true
        return Track(id: "file:" + fileID, title: title, artist: artist, duration: seconds,
                     source: .imported, file: url.lastPathComponent, artwork: artwork)
    }
}
