import Foundation

/// Repackage a single unencrypted WebM Opus track as Core Audio without re-encoding.
/// Only standard mono/stereo, unlaced, fixed 20 ms packets are accepted.
enum OpusCAF {
    enum Invalid: Error { case container, packet }

    private struct Reader {
        let bytes: Data
        var cursor: Int
        let end: Int

        mutating func number(key: Bool) throws -> Int {
            guard cursor < end else { throw Invalid.container }
            let first = bytes[cursor]
            let width = first.leadingZeroBitCount + 1
            guard width <= (key ? 4 : 8), width <= end - cursor else { throw Invalid.container }
            var value = Int(first)
            if !key { value &= (1 << (8 - width)) - 1 }
            cursor += 1
            for _ in 1..<width {
                value = (value << 8) | Int(bytes[cursor])
                cursor += 1
            }
            if !key && value == (1 << (7 * width)) - 1 { return -1 }
            return value
        }

        mutating func element() throws -> (Int, Range<Int>) {
            let id = try number(key: true)
            var length = try number(key: false)
            if id == 0x18538067 && length == -1 { length = end - cursor }
            guard length >= 0, length <= end - cursor else { throw Invalid.container }
            let range = cursor..<(cursor + length)
            cursor += length
            return (id, range)
        }
    }

    private static func append<T: FixedWidthInteger>(_ value: T, to bytes: inout Data) {
        var big = value.bigEndian
        withUnsafeBytes(of: &big) { bytes.append(contentsOf: $0) }
    }

    static func convert(_ webm: Data) throws -> Data {
        guard webm.starts(with: [0x1a, 0x45, 0xdf, 0xa3]), webm.count <= 64 * 1024 * 1024 else {
            throw Invalid.container
        }
        var packets = Data(), sizes = Data()
        packets.reserveCapacity(webm.count)
        var tracks = 0, channels = 0, skip = 0, count = 0
        var opus = false
        func parse(_ range: Range<Int>, level: Int) throws {
            guard level <= 4 else { throw Invalid.container }
            var reader = Reader(bytes: webm, cursor: range.lowerBound, end: range.upperBound)
            while reader.cursor < reader.end {
                try Task.checkCancellation()
                let (id, body) = try reader.element()
                let start = body.lowerBound
                switch id {
                case 0x18538067, 0x1654ae6b, 0x1f43b675, 0xa0: // Segment, Tracks, Cluster, BlockGroup
                    try parse(body, level: level + 1)
                case 0xae:
                    tracks += 1
                    guard tracks == 1 else { throw Invalid.container }
                    try parse(body, level: level + 1)
                case 0x6d80: throw Invalid.container // ContentEncodings
                case 0x86: opus = webm[body].elementsEqual("A_OPUS".utf8)
                case 0x63a2:
                    guard body.count >= 19, webm[body].starts(with: "OpusHead".utf8),
                          webm[start + 18] == 0 else { throw Invalid.container }
                    channels = Int(webm[start + 9])
                    skip = Int(webm[start + 10]) | (Int(webm[start + 11]) << 8)
                case 0xa3, 0xa1:
                    guard opus, (1...2).contains(channels), (5...1279).contains(body.count),
                          webm[start] == 0x81, webm[start + 3] & 0x06 == 0 else { throw Invalid.packet }
                    let toc = Int(webm[start + 4]), config = toc >> 3
                    let twentyMS = config < 12 ? config % 4 == 1 : (config < 16 ? config % 2 == 1 : config % 4 == 3)
                    guard toc & 3 == 0, twentyMS else { throw Invalid.packet }
                    let length = body.count - 4
                    if length >= 128 { sizes.append(UInt8((length >> 7) | 0x80)) }
                    sizes.append(UInt8(length & 0x7f))
                    packets.append(webm[(start + 4)..<body.upperBound])
                    count += 1
                default: break
                }
            }
        }
        try parse(0..<webm.count, level: 0)
        guard tracks == 1, count * 960 > skip, opus else { throw Invalid.container }
        var out = Data("caff".utf8)
        out.reserveCapacity(104 + packets.count + sizes.count)
        append(UInt32(0x00010000), to: &out)
        out.append(contentsOf: "desc".utf8)
        append(Int64(32), to: &out)
        append(Double(48000).bitPattern, to: &out)
        out.append(contentsOf: "opus".utf8)
        for value in [0, 0, 960, channels, 0] { append(UInt32(value), to: &out) }
        out.append(contentsOf: "data".utf8)
        append(Int64(4 + packets.count), to: &out)
        append(UInt32(0), to: &out)
        out.append(packets)
        out.append(contentsOf: "pakt".utf8)
        append(Int64(24 + sizes.count), to: &out)
        append(Int64(count), to: &out)
        append(Int64(count * 960 - skip), to: &out)
        append(UInt32(skip), to: &out)
        append(UInt32(0), to: &out)
        out.append(sizes)
        return out
    }
}
