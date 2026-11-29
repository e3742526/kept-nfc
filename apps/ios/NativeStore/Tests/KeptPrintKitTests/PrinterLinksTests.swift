import Foundation
import XCTest
@testable import KeptPrintKit

@MainActor
final class PrinterLinksTests: XCTestCase {
    final class FakeLink: PrinterLink {
        var isHealthy = true
        var connected: UUID?
        var closed = false
        var cancelled = false
        var connectError: Error?

        func connect(_ id: UUID) async throws {
            if let connectError { throw connectError }
            connected = id
        }

        func cancel() { cancelled = true }
        func close() { closed = true }
    }

    var made: [FakeLink] = []
    func links(idle: TimeInterval = 20) -> PrinterLinks<FakeLink> {
        PrinterLinks(idleSeconds: idle) { [unowned self] in
            let link = FakeLink()
            self.made.append(link)
            return link
        }
    }

    let printer = UUID()

    func testACleanJobParksTheLinkAndTheNextJobReusesItWithoutGreeting() async throws {
        let pool = links()
        var greeted: [Bool] = []
        for _ in 0..<3 {
            _ = try await pool.use(printer, keep: { true }) { _, reused in greeted.append(!reused) }
        }
        XCTAssertEqual(made.count, 1)
        XCTAssertEqual(greeted, [true, false, false])
        XCTAssertFalse(made[0].closed)
        XCTAssertNil(pool.active)
    }

    func testUncertainOrFailedJobsNeverKeepTheLink() async throws {
        let pool = links()
        _ = try await pool.use(printer, keep: { false }) { _, _ in () }
        XCTAssertTrue(made[0].closed)
        XCTAssertNil(pool.parked)
        do {
            _ = try await pool.use(printer, keep: { true }) { _, _ in throw NiimbotError.rejected }
            XCTFail("A fresh link's failure is reported")
        } catch {}
        XCTAssertEqual(made.count, 2)
        XCTAssertTrue(made[1].closed)
        XCTAssertNil(pool.parked)
    }

    func testAStaleReusedLinkReconnectsOnceBecauseNothingCanHavePrinted() async throws {
        let pool = links()
        _ = try await pool.use(printer, keep: { true }) { _, _ in () }
        var attempts: [Bool] = []
        let value = try await pool.use(printer, keep: { _ in true }) { _, reused -> Int in
            attempts.append(reused)
            if reused { throw NiimbotError.timeout }
            return 7
        }
        XCTAssertEqual(value, 7)
        XCTAssertEqual(attempts, [true, false])
        XCTAssertEqual(made.count, 2)
        XCTAssertTrue(made[0].closed)
    }

    func testCancellationOnAReusedLinkIsNotRetried() async throws {
        let pool = links()
        _ = try await pool.use(printer, keep: { true }) { _, _ in () }
        var attempts = 0
        do {
            _ = try await pool.use(printer, keep: { true }) { _, _ in
                attempts += 1
                throw NiimbotError.cancelled
            }
            XCTFail("Cancellation is reported")
        } catch {}
        XCTAssertEqual(attempts, 1)
        XCTAssertEqual(made.count, 1)
    }

    func testUnhealthyOrDifferentPrinterLinksAreNotReused() async throws {
        let pool = links()
        _ = try await pool.use(printer, keep: { true }) { _, _ in () }
        made[0].isHealthy = false
        _ = try await pool.use(printer, keep: { true }) { _, reused in XCTAssertFalse(reused) }
        XCTAssertTrue(made[0].closed)
        _ = try await pool.use(UUID(), keep: { true }) { _, reused in XCTAssertFalse(reused) }
        XCTAssertEqual(made.count, 3)
        XCTAssertTrue(made[1].closed, "Parking another printer drops the previous link")
    }

    func testIdleLinksExpireAndCancelDropsThem() async throws {
        let pool = links(idle: 0.05)
        _ = try await pool.use(printer, keep: { true }) { _, _ in () }
        XCTAssertNotNil(pool.parked)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertNil(pool.parked)
        XCTAssertTrue(made[0].closed)

        let other = links()
        _ = try await other.use(printer, keep: { true }) { _, _ in () }
        other.cancel()
        XCTAssertNil(other.parked)
        XCTAssertTrue(made[1].closed)
    }

    func testOneOperationAtATime() async throws {
        let pool = links()
        let started = expectation(description: "started")
        let release = AsyncStream<Void>.makeStream()
        let job = Task {
            try await pool.use(printer, keep: { true }) { _, _ in
                started.fulfill()
                for await _ in release.stream { break }
            }
        }
        await fulfillment(of: [started], timeout: 2)
        do {
            _ = try await pool.scan { _ in () }
            XCTFail("A second operation is refused")
        } catch let error as NiimbotError {
            XCTAssertEqual(error, .busy)
        }
        pool.cancel()
        XCTAssertTrue(made[0].cancelled)
        release.continuation.yield()
        try await job.value
    }
}
