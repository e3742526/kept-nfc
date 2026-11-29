import Foundation

/// Owns foreground transfers that must stop when the authenticated session ends.
@MainActor
public final class SessionTransfers {
    private var tasks: [UUID: Task<Void, Error>] = [:]

    public init() {}

    public func run(_ operation: @escaping @MainActor () async throws -> Void) async throws {
        let id = UUID()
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

    public func cancelAll() {
        for task in tasks.values { task.cancel() }
    }
}
