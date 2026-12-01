import Foundation

/// A connection to one printer. `NiimbotBluetooth` supplies the CoreBluetooth implementation.
@MainActor
protocol PrinterLink: AnyObject {
    /// Still connected and subscribed, with no failure or cancellation recorded.
    var isHealthy: Bool { get }
    func connect(_ id: UUID) async throws
    func cancel()
    func close()
}

/// One foreground printer operation at a time, and short reuse of a healthy connection.
///
/// After an operation that ends cleanly the link stays open for `idleSeconds`, so a status check
/// followed by a print, or the next part of a batch, skips connection, service discovery and the
/// greeting. A reused link that fails is closed and the operation runs once more on a fresh one.
/// That retry is only safe because operations throw solely while nothing can have printed:
/// `NiimbotV4.print` returns `.uncertain`, never throws, once a job may have started.
@MainActor
final class PrinterLinks<Link: PrinterLink> {
    private let make: () -> Link
    private let idleSeconds: TimeInterval
    private(set) var active: Link?
    private var idle: (link: Link, id: UUID, expiry: Task<Void, Never>)?

    init(idleSeconds: TimeInterval, make: @escaping () -> Link) {
        self.idleSeconds = idleSeconds
        self.make = make
    }

    var parked: Link? { idle?.link }

    /// A link that is never connected to a chosen printer, such as a discovery scan.
    func scan<T>(_ action: (Link) async throws -> T) async throws -> T {
        guard active == nil else { throw NiimbotError.busy }
        let link = make()
        active = link
        defer { close(link) }
        return try await action(link)
    }

    func use<T>(
        _ id: UUID, keep: (T) -> Bool, _ action: (Link, _ reused: Bool) async throws -> T
    ) async throws -> T {
        guard active == nil else { throw NiimbotError.busy }
        if let parked = idle, parked.id == id {
            parked.expiry.cancel()
            idle = nil
            if parked.link.isHealthy {
                active = parked.link
                do {
                    let result = try await action(parked.link, true)
                    finish(parked.link, id: id, keep: keep(result))
                    return result
                } catch {
                    close(parked.link)
                    // Recover a stale transport once. Printer state errors need user action.
                    switch error as? NiimbotError {
                    case .unavailable, .timeout, .disconnected, .rejected: break
                    default: throw error
                    }
                }
            } else {
                parked.link.close()
            }
        }
        dropIdle()
        let link = make()
        active = link
        do {
            let signpost = PrintSignposts.begin(.connect)
            do { try await link.connect(id) } catch {
                PrintSignposts.end(signpost)
                throw error
            }
            PrintSignposts.end(signpost)
            let result = try await action(link, false)
            finish(link, id: id, keep: keep(result))
            return result
        } catch {
            close(link)
            throw error
        }
    }

    /// Stops the active operation and drops a parked connection.
    func cancel() {
        active?.cancel()
        dropIdle()
    }

    private func finish(_ link: Link, id: UUID, keep: Bool) {
        if active === link { active = nil }
        guard keep, idleSeconds > 0, link.isHealthy else {
            link.close()
            return
        }
        dropIdle()
        let seconds = idleSeconds
        let expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
            guard let self, self.idle?.link === link else { return }
            self.idle = nil
            link.close()
        }
        idle = (link, id, expiry)
    }

    private func close(_ link: Link) {
        link.close()
        if active === link { active = nil }
        if idle?.link === link {
            idle?.expiry.cancel()
            idle = nil
        }
    }

    private func dropIdle() {
        guard let parked = idle else { return }
        idle = nil
        parked.expiry.cancel()
        parked.link.close()
    }
}
