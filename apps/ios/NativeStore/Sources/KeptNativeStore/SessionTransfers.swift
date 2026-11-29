import Foundation

/// Owns foreground transfers that must stop when the authenticated session ends.
@MainActor
public final class SessionTransfers {
    private var tasks: [UUID: Task<Void, Error>] = [:]
    // Bridge messages can arrive at the MainActor in either order. Remember recent early cancels.
    private var cancelled: [UUID] = []
    private let cancellationLimit = 64

    public init() {}

    public func run(
        id: UUID = UUID(), _ operation: @escaping @MainActor () async throws -> Void
    ) async throws {
        if let index = cancelled.firstIndex(of: id) {
            cancelled.remove(at: index)
            throw CancellationError()
        }
        guard tasks[id] == nil else { throw OutboxError.invalid }
        let task = Task {
            try Task.checkCancellation()
            try await operation()
        }
        tasks[id] = task
        defer { tasks[id] = nil }
        try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    public func cancel(id: UUID) {
        if let task = tasks[id] {
            task.cancel()
        } else if !cancelled.contains(id) {
            if cancelled.count == cancellationLimit { cancelled.removeFirst() }
            cancelled.append(id)
        }
    }

    public func cancelAll() {
        for task in tasks.values { task.cancel() }
        cancelled.removeAll()
    }
}
