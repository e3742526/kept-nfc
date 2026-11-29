import Foundation
import os

/// Signpost intervals for Instruments (Points of Interest → "Printing"). They carry no label
/// contents, only the phase and its duration.
enum PrintSignposts {
    enum Phase { case rasterize, pdf, connect, transmit }

    struct Interval {
        fileprivate let state: OSSignpostIntervalState?
        fileprivate let phase: Phase
    }

    private static let signposter = OSSignposter(subsystem: "info.keptinventory.nfc", category: "Printing")

    static func begin(_ phase: Phase) -> Interval {
        let id = signposter.makeSignpostID()
        switch phase {
        case .rasterize: return Interval(state: signposter.beginInterval("Rasterize", id: id), phase: phase)
        case .pdf: return Interval(state: signposter.beginInterval("PDF", id: id), phase: phase)
        case .connect: return Interval(state: signposter.beginInterval("Connect", id: id), phase: phase)
        case .transmit: return Interval(state: signposter.beginInterval("Transmit", id: id), phase: phase)
        }
    }

    static func end(_ interval: Interval) {
        guard let state = interval.state else { return }
        switch interval.phase {
        case .rasterize: signposter.endInterval("Rasterize", state)
        case .pdf: signposter.endInterval("PDF", state)
        case .connect: signposter.endInterval("Connect", state)
        case .transmit: signposter.endInterval("Transmit", state)
        }
    }
}
