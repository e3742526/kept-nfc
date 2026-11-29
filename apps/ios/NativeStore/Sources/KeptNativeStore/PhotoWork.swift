import Foundation

/// Limits decoders across visible previews, inference, and background replay.
public actor PhotoWork {
    public static let shared = PhotoWork()
    /// The WebView asks for every visible thumbnail at once: a full selection is 20, and the image
    /// scheme admits 64 requests. A waiter holds no pixels, so the queue covers all of them.
    static let queueLimit = 64
    private struct Waiter {
        let id: UUID
        let continuation: CheckedContinuation<Void, Error>
    }

    private var active = 0
    private var visible: [Waiter] = []
    private var background: [Waiter] = []
    var waitingCount: Int { visible.count + background.count }

    public func run<T: Sendable>(
        interactive: Bool = true, _ action: @escaping @Sendable () throws -> T
    ) async throws -> T {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await acquire(id, interactive: interactive)
        } onCancel: {
            Task { await self.cancel(id) }
        }
        defer { release() }
        try Task.checkCancellation()
        // Once ImageIO is decoding, let it finish before allowing another decoder in.
        let result = try await Task.detached(priority: interactive ? .userInitiated : .utility) {
            try autoreleasepool(invoking: action)
        }.value
        return result
    }

    private func acquire(_ id: UUID, interactive: Bool) async throws {
        try Task.checkCancellation()
        if active < 2 {
            active += 1
            return
        }
        guard waitingCount < Self.queueLimit else { throw OutboxError.storage }
        try await withCheckedThrowingContinuation { continuation in
            let waiter = Waiter(id: id, continuation: continuation)
            if interactive { visible.append(waiter) } else { background.append(waiter) }
        }
    }

    private func release() {
        if !visible.isEmpty { visible.removeFirst().continuation.resume() }
        else if !background.isEmpty { background.removeFirst().continuation.resume() }
        else { active -= 1 }
    }

    private func cancel(_ id: UUID) {
        if let index = visible.firstIndex(where: { $0.id == id }) {
            visible.remove(at: index).continuation.resume(throwing: CancellationError())
        } else if let index = background.firstIndex(where: { $0.id == id }) {
            background.remove(at: index).continuation.resume(throwing: CancellationError())
        }
    }
}
