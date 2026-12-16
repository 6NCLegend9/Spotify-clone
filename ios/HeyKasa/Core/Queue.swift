import Foundation

/// Every occurrence gets its own identity, including two copies of the same recording.
struct PlaybackQueue {
    struct Entry: Identifiable, Equatable {
        let id = UUID()
        let track: Track
    }

    enum Loop: Int { case off, all, one }
    private(set) var entries: [Entry] = []
    private(set) var index = 0
    private(set) var shuffled = false
    private var original: [UUID] = []
    var loop = Loop.off
    var current: Entry? { entries.indices.contains(index) ? entries[index] : nil }
    var nextAudioTrack: Track? {
        guard let current, loop != .one else { return nil }
        let entry = index + 1 < entries.count ? entries[index + 1] : (loop == .all ? entries.first : nil)
        guard let track = entry?.track, track.source == .youtube, track.id != current.track.id,
              Track.validVideoID(track.id) else { return nil }
        return track
    }
    var upcoming: [Entry] { Array(entries.dropFirst(index + 1)) }

    mutating func start(_ tracks: [Track], at start: Int, random: Bool = false) {
        guard tracks.indices.contains(start) else { return }
        entries = tracks.map { Entry(track: $0) }
        original = entries.map(\.id)
        index = start
        shuffled = false
        if random { toggleShuffle() }
    }

    mutating func toggleShuffle() {
        guard let active = current else { return }
        shuffled.toggle()
        if shuffled {
            entries = [active] + entries.filter { $0.id != active.id }.shuffled()
            index = 0
        } else {
            let positions = Dictionary(uniqueKeysWithValues: original.enumerated().map { ($1, $0) })
            entries.sort { positions[$0.id, default: 0] < positions[$1.id, default: 0] }
            index = entries.firstIndex(of: active) ?? 0
        }
    }

    mutating func enqueue(_ track: Track, next: Bool) {
        let new = Entry(track: track)
        let anchor = current?.id
        entries.insert(new, at: next ? min(index + 1, entries.count) : entries.count)
        if next, let anchor, let i = original.firstIndex(of: anchor) { original.insert(new.id, at: i + 1) }
        else { original.append(new.id) }
    }

    mutating func remove(_ id: UUID) {
        guard let i = entries.firstIndex(where: { $0.id == id }), i > index else { return }
        entries.remove(at: i)
        original.removeAll { $0 == id }
    }

    /// An import can appear both before and after the current entry, even in shuffle.
    mutating func forget(trackID: String) {
        let removed = Set(entries.filter { $0.track.id == trackID }.map(\.id))
        guard !removed.isEmpty else { return }
        let preceding = entries.prefix(index).filter { !removed.contains($0.id) }.count
        entries.removeAll { removed.contains($0.id) }
        original.removeAll { removed.contains($0) }
        index = min(preceding, max(0, entries.count - 1))
    }

    mutating func move(_ id: UUID, by delta: Int) {
        guard let i = entries.firstIndex(where: { $0.id == id }), i > index,
              i + delta > index, entries.indices.contains(i + delta) else { return }
        entries.swapAt(i, i + delta)
        if !shuffled { original = entries.map(\.id) }
    }

    mutating func select(_ id: UUID) {
        if let i = entries.firstIndex(where: { $0.id == id }) { index = i }
    }

    mutating func advance(ended: Bool) -> Bool {
        guard current != nil else { return false }
        if ended && loop == .one { return true }
        if index + 1 < entries.count { index += 1; return true }
        if loop == .all { index = 0; return true }
        return false
    }

    mutating func previous() {
        if index > 0 { index -= 1 }
        else if loop == .all { index = max(0, entries.count - 1) }
    }
}
