import Foundation
import XCTest
@testable import KeptNativeStore

private final class PendingTransferProtocol: URLProtocol, @unchecked Sendable {
    static let started = Notification.Name("PendingTransferProtocol.started")
    static let stopped = Notification.Name("PendingTransferProtocol.stopped")

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { NotificationCenter.default.post(name: Self.started, object: nil) }
    override func stopLoading() { NotificationCenter.default.post(name: Self.stopped, object: nil) }
}

final class SessionTransfersTests: XCTestCase {
    @MainActor
    func testEndingSessionCancelsFileBackedURLSessionWorkAndAllowsNewWork() async throws {
        let transfers = SessionTransfers()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PendingTransferProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = try XCTUnwrap(URL(string: "https://kept.example.test/fixture"))
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("fixture".utf8).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }

        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        try await cancel(transfers) { _ = try await session.upload(for: request, fromFile: source) }
        // The next session can start new work with the same tracker.
        try await cancel(transfers) { _ = try await session.download(from: url) }
    }

    @MainActor
    func testCancellingOneRequestLeavesOtherTransfersRunning() async throws {
        let transfers = SessionTransfers()
        let requested = UUID()
        let started = expectation(description: "AI work started")
        let otherStarted = expectation(description: "Other work started")
        let otherFinished = expectation(description: "Other work finished")
        let (resume, continuation) = AsyncStream.makeStream(of: Void.self)
        let task = Task {
            try await transfers.run(id: requested) {
                started.fulfill()
                try await Task.sleep(for: .seconds(30))
            }
        }
        let other = Task {
            try await transfers.run {
                otherStarted.fulfill()
                for await _ in resume { break }
                try Task.checkCancellation()
                otherFinished.fulfill()
            }
        }
        defer { task.cancel(); other.cancel() }
        await fulfillment(of: [started, otherStarted], timeout: 3)
        transfers.cancel(id: requested)
        do {
            try await task.value
            XCTFail("Cancelled work succeeded")
        } catch is CancellationError {}
        continuation.yield(())
        continuation.finish()
        await fulfillment(of: [otherFinished], timeout: 3)
        try await other.value

        let early = UUID()
        transfers.cancel(id: early)
        do {
            try await transfers.run(id: early) { XCTFail("Early cancellation was lost") }
            XCTFail("Cancelled work succeeded")
        } catch is CancellationError {}
        try await transfers.run {}
    }

    @MainActor
    private func cancel(
        _ transfers: SessionTransfers, operation: @escaping @MainActor () async throws -> Void
    ) async throws {
        let started = expectation(forNotification: PendingTransferProtocol.started, object: nil)
        let stopped = expectation(forNotification: PendingTransferProtocol.stopped, object: nil)
        let task = Task { try await transfers.run(operation) }
        defer { task.cancel() }
        await fulfillment(of: [started], timeout: 3)
        transfers.cancelAll()
        await fulfillment(of: [stopped], timeout: 3)
        do {
            try await task.value
            XCTFail("A cancelled transfer cannot succeed")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .cancelled)
        }
    }
}
