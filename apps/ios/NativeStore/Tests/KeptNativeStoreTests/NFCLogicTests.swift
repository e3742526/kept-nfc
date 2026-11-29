import Foundation
import XCTest
@testable import KeptNativeStore

final class NFCLogicTests: XCTestCase {
    private let origin = URL(string: "https://kept.example.com")!

    func testLabelValidationAcceptsApprovedOriginAndFoldsShortCode() {
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/l/7kq4mz", expectedOrigin: origin),
            .approved(code: "7KQ4MZ")
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://KEPT.EXAMPLE.COM/l/oIl4mz", expectedOrigin: origin),
            .approved(code: "0114MZ")
        )
    }

    func testLabelValidationRejectsForeignOriginsAndMalformedPayloads() {
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://other.example.com/l/7KQ4MZ", expectedOrigin: origin),
            .foreign
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com:8443/l/7KQ4MZ", expectedOrigin: origin),
            .foreign
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "http://kept.example.com/l/7KQ4MZ", expectedOrigin: origin),
            .malformed
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/l/7KQ4MZ?x=1", expectedOrigin: origin),
            .malformed
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/l/7KQ4MZ#top", expectedOrigin: origin),
            .malformed
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/other/7KQ4MZ", expectedOrigin: origin),
            .malformed
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "not a url", expectedOrigin: origin),
            .malformed
        )
    }

    func testLabelValidationAcceptsNumberedAliasesAndTheLabelAddress() {
        let labels = URL(string: "https://labels.example.org")!
        XCTAssertEqual(
            NFCLabelValidation.validate(
                urlText: "https://labels.example.org/l/bin-a09z-0001", expectedOrigins: [origin, labels]
            ),
            .approved(code: "BIN-A09Z-0001")
        )
        // Base36 keeps O, I and L.
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/l/LOC-OIL1-0042", expectedOrigin: origin),
            .approved(code: "LOC-OIL1-0042")
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://kept.example.com/l/BIN-A09Z-0000", expectedOrigin: origin),
            .malformed
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://labels.example.org/l/7KQ4MZ", expectedOrigin: origin),
            .foreign
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(urlText: "https://labels.example.org/l/7KQ4MZ", expectedOrigins: []),
            .malformed
        )
    }

    func testGuardedNumberedLinkKeepsItsBatchGuard() {
        XCTAssertEqual(
            NFCLabelValidation.validate(
                urlText: "https://kept.example.com/l/TMP-OIL1-0042-0A0203040506", expectedOrigin: origin
            ),
            .approved(code: "TMP-OIL1-0042-0a0203040506")
        )
        XCTAssertEqual(
            NFCLabelValidation.validate(
                urlText: "https://kept.example.com/l/TMP-OIL1-0042-0A020304050X", expectedOrigin: origin
            ),
            .malformed
        )
    }

    func testLabelOriginAcceptsOnlyAnHttpsOrigin() {
        XCTAssertEqual(
            NFCLabelValidation.labelOrigin("https://Labels.Example.org:443/"),
            URL(string: "https://labels.example.org")
        )
        XCTAssertNil(NFCLabelValidation.labelOrigin("http://labels.example.org"))
        XCTAssertNil(NFCLabelValidation.labelOrigin("https://labels.example.org/l"))
        XCTAssertNil(NFCLabelValidation.labelOrigin("https://user@labels.example.org"))
    }

    func testRepeatDebouncerSuppressesSameTagWithinWindowAndAllowsOthers() {
        var debouncer = NFCRepeatDebouncer(window: 2.5)
        let start = Date(timeIntervalSince1970: 1_700_000_000)

        XCTAssertTrue(debouncer.shouldAccept(fingerprint: "tag-a", at: start))
        XCTAssertFalse(debouncer.shouldAccept(fingerprint: "tag-a", at: start.addingTimeInterval(1.0)))
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: "tag-b", at: start.addingTimeInterval(1.2)))
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: "tag-a", at: start.addingTimeInterval(1.5)))
        XCTAssertFalse(debouncer.shouldAccept(fingerprint: "tag-a", at: start.addingTimeInterval(2.5)))
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: "tag-a", at: start.addingTimeInterval(4.1)))

        debouncer.reset()
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: "tag-a", at: start.addingTimeInterval(4.2)))
    }

    func testRecordFingerprintKeepsTheExistingEncodingAndRecordOrder() {
        let r1 = NDEFRecordSnapshot(
            typeNameFormat: 1,
            type: Data("U".utf8),
            identifier: Data(),
            payload: Data("\u{04}kept.example.com/l/7KQ4MZ".utf8)
        )
        let r2 = NDEFRecordSnapshot(
            typeNameFormat: 2,
            type: Data("text/plain".utf8),
            identifier: Data([0x00, 0xff]),
            payload: Data([0x00, 0x7c, 0x0a, 0x80])
        )
        XCTAssertEqual(NDEFRecordSnapshot.fingerprint([]),
                       "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(NDEFRecordSnapshot.fingerprint([r1]),
                       "dbe9dd446eb2cb090384bde0eb911aa6f09323992febd5218d4cf5a12eaf7367")
        XCTAssertEqual(NDEFRecordSnapshot.fingerprint([r1, r2]),
                       "b70fde6bf3794b55407680ed94c234d859b356d92c282f56a27225aecd6d877c")
        XCTAssertEqual(NDEFRecordSnapshot.fingerprint([r2, r1]),
                       "2e1bbd60da6d5171c911edce36fbb5116eabfc0ef02ea3782595adcd774fc6dd")
    }

    func testTagFingerprintKeepsChipIdentitySeparateFromContent() {
        let content = NDEFRecordSnapshot.fingerprint([
            NDEFRecordSnapshot(typeNameFormat: 1, type: Data("U".utf8), identifier: Data(),
                               payload: Data("\u{04}kept.example.com/l/7KQ4MZ".utf8))
        ])
        let identifier = Data([0x00, 0x04, 0xff])
        XCTAssertEqual(
            NDEFRecordSnapshot.tagFingerprint(content: content, technology: "mifare", identifier: identifier),
            "905b09e95a7e843da45c8aba658771c78d7198b9d845b50665f353457f40651c"
        )
        XCTAssertEqual(
            NDEFRecordSnapshot.tagFingerprint(content: content, technology: "iso15693", identifier: identifier),
            "3d225f870822c2a6bc2dc96ff8eeba6da239f5518744dfaa6faeca2a1186e08a"
        )
        let blank = NDEFRecordSnapshot.fingerprint([])
        let firstChip = NDEFRecordSnapshot.tagFingerprint(content: blank, technology: "mifare", identifier: identifier)
        let secondChip = NDEFRecordSnapshot.tagFingerprint(content: blank, technology: "mifare", identifier: Data([1]))
        let now = Date()
        var debouncer = NFCRepeatDebouncer(window: 2.5)
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: firstChip, at: now))
        XCTAssertFalse(debouncer.shouldAccept(fingerprint: firstChip, at: now))
        XCTAssertTrue(debouncer.shouldAccept(fingerprint: secondChip, at: now))
        XCTAssertEqual(
            NDEFRecordSnapshot.tagFingerprint(content: content, technology: "mifare", identifier: Data()),
            content
        )
    }

    func testFindSessionGateRejectsStaleAndEmptySessions() {
        var gate = NFCFindSessionGate()
        XCTAssertFalse(gate.begin(""))
        XCTAssertFalse(gate.begin(String(repeating: "a", count: 65)))
        XCTAssertTrue(gate.acceptsCancel(sessionId: nil))
        XCTAssertFalse(gate.acceptsCommand(sessionId: nil))

        XCTAssertTrue(gate.begin("session-a"))
        XCTAssertEqual(gate.activeSessionId, "session-a")
        XCTAssertFalse(gate.begin("session-b"))

        XCTAssertTrue(gate.acceptsCommand(sessionId: "session-a"))
        XCTAssertFalse(gate.acceptsCommand(sessionId: "session-b"))
        XCTAssertFalse(gate.acceptsCommand(sessionId: nil))
        XCTAssertFalse(gate.acceptsCommand(sessionId: ""))

        XCTAssertTrue(gate.acceptsCancel(sessionId: "session-a"))
        XCTAssertFalse(gate.acceptsCancel(sessionId: "session-b"))
        XCTAssertTrue(gate.acceptsCancel(sessionId: nil))

        gate.end(sessionId: "session-b")
        XCTAssertEqual(gate.activeSessionId, "session-a")

        gate.end(sessionId: "session-a")
        XCTAssertNil(gate.activeSessionId)
        XCTAssertFalse(gate.acceptsCommand(sessionId: "session-a"))

        XCTAssertTrue(gate.begin("session-b"))
        XCTAssertEqual(gate.activeSessionId, "session-b")
    }
}
