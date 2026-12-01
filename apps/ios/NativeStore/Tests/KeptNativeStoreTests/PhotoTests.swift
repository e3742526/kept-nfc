import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import KeptNativeStore

final class PhotoTests: XCTestCase {
    private let scope = "https://example.test|owner|epoch"
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: root)
    }

    private func photo(
        at url: URL, type: UTType = .jpeg, width: Int = 800, height: Int = 600,
        properties: [CFString: Any] = [:]
    ) throws {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 0.5)
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(writer, try XCTUnwrap(context.makeImage()), properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(writer))
    }

    func testPreviewOrientsWithoutUpscalingAndStripsGPS() throws {
        let source = root.appendingPathComponent("source.jpg")
        let preview = root.appendingPathComponent("preview.jpg")
        try photo(at: source, properties: [
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 12, kCGImagePropertyGPSLatitudeRef: "N"]
        ])
        let hash = try PhotoProcessor.sha256(source)
        let original = try XCTUnwrap(PhotoProcessor.info(source))
        XCTAssertEqual(original.width, 600)
        XCTAssertEqual(original.height, 800)
        XCTAssertEqual(try PhotoProcessor.render(source, to: preview, profile: .preview(256)), "image/jpeg")
        let reduced = try XCTUnwrap(PhotoProcessor.info(preview))
        XCTAssertEqual(reduced.width, 192)
        XCTAssertEqual(reduced.height, 256)
        let reader = try XCTUnwrap(CGImageSourceCreateWithURL(preview as CFURL, nil))
        let metadata = CGImageSourceCopyPropertiesAtIndex(reader, 0, nil) as? [String: Any]
        XCTAssertNil(metadata?[kCGImagePropertyGPSDictionary as String])
        XCTAssertEqual(try PhotoProcessor.sha256(source), hash)
        let small = root.appendingPathComponent("small.jpg")
        try photo(at: small, width: 64, height: 32)
        XCTAssertEqual(try PhotoProcessor.image(small, profile: .preview(512)).width, 64)
    }

    func testAssistantJPEGUsesServerEdgeAndPreservesOrientationWithoutMetadata() throws {
        let source = root.appendingPathComponent("assistant.jpg")
        try photo(at: source, width: 2400, height: 1200, properties: [
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 12, kCGImagePropertyGPSLatitudeRef: "N"]
        ])
        let original = try PhotoProcessor.sha256(source)
        let jpeg = try PhotoProcessor.inferenceJPEG(source, maxBytes: 1_572_864, profile: .assistant)
        XCTAssertLessThanOrEqual(jpeg.base64EncodedString().utf8.count, 2_097_152)
        let reader = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(reader, 0, nil))
        XCTAssertEqual(image.width, 512)
        XCTAssertEqual(image.height, 1024)
        let metadata = CGImageSourceCopyPropertiesAtIndex(reader, 0, nil) as? [String: Any]
        XCTAssertNil(metadata?[kCGImagePropertyGPSDictionary as String])
        XCTAssertEqual(try PhotoProcessor.sha256(source), original)
        XCTAssertThrowsError(try PhotoProcessor.inferenceJPEG(source, maxBytes: 20, profile: .assistant))
    }

    func testAssistantReusesAlreadySizedJPEGWithoutImageMetadata() throws {
        let small = root.appendingPathComponent("plain.jpg")
        // One neutral pixel in a bare JFIF JPEG with no EXIF, XMP, orientation or GPS tags.
        let plain = try XCTUnwrap(Data(base64Encoded:
            "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJwAH//Z"
        ))
        try plain.write(to: small)
        let info = try XCTUnwrap(PhotoProcessor.info(small))
        XCTAssertEqual(info.mime, "image/jpeg")
        XCTAssertEqual(info.width, 1)
        XCTAssertEqual(try PhotoProcessor.inferenceJPEG(small, maxBytes: 1_572_864, profile: .assistant), plain)
    }

    func testAssistantRendersSmallJPEGWithGPSAndOrientation() throws {
        let source = root.appendingPathComponent("gps.jpg")
        try photo(at: source, width: 80, height: 40, properties: [
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 12, kCGImagePropertyGPSLatitudeRef: "N"]
        ])
        let rendered = try PhotoProcessor.inferenceJPEG(source, maxBytes: 1_572_864, profile: .assistant)
        XCTAssertNotEqual(rendered, try Data(contentsOf: source))
        let reader = try XCTUnwrap(CGImageSourceCreateWithData(rendered as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(reader, 0, nil))
        XCTAssertEqual(image.width, 40)
        XCTAssertEqual(image.height, 80)
        let metadata = CGImageSourceCopyPropertiesAtIndex(reader, 0, nil) as? [String: Any]
        XCTAssertNil(metadata?[kCGImagePropertyGPSDictionary as String])
    }

    func testHEICPreviewKeepsOriginalFormatAndPixels() throws {
        guard (CGImageDestinationCopyTypeIdentifiers() as? [String])?.contains(UTType.heic.identifier) == true else {
            throw XCTSkip("HEIC encoding is unavailable on this host")
        }
        let source = root.appendingPathComponent("source.heic")
        let output = root.appendingPathComponent("display.jpg")
        try photo(at: source, type: .heic)
        let original = try XCTUnwrap(PhotoProcessor.info(source))
        XCTAssertEqual(original.mime, "image/heic")
        let hash = try PhotoProcessor.sha256(source)
        XCTAssertEqual(try PhotoProcessor.render(source, to: output, profile: .inference), "image/jpeg")
        XCTAssertEqual(PhotoProcessor.info(output)?.width, original.width)
        XCTAssertEqual(try PhotoProcessor.sha256(source), hash)
    }

    func testTransparentPreviewAndMalformedInput() throws {
        let source = root.appendingPathComponent("source.png")
        let preview = root.appendingPathComponent("preview.png")
        try photo(at: source, type: .png)
        XCTAssertEqual(try PhotoProcessor.render(source, to: preview, profile: .preview(512)), "image/png")
        XCTAssertEqual(PhotoProcessor.info(preview)?.mime, "image/png")
        let malformed = root.appendingPathComponent("malformed.jpg")
        try Data([0xff, 0xd8, 0xff]).write(to: malformed)
        XCTAssertThrowsError(try PhotoProcessor.image(malformed, profile: .inference))
        XCTAssertThrowsError(try PhotoProcessor.queryJPEG(Data()))
    }

    func testFileStageRetriesAndOriginalSurvivesRelaunch() throws {
        let source = root.appendingPathComponent("source.jpg")
        try photo(at: source)
        let expected = try Data(contentsOf: source)
        let outboxRoot = root.appendingPathComponent("outbox")
        let draft = UUID().uuidString.lowercased()
        let file = UUID().uuidString.lowercased()
        let metadata = StagedOriginal(id: file, name: "source.jpg", mime: "image/jpeg", role: "photo", bytes: expected.count)
        do {
            let outbox = try Outbox(root: outboxRoot)
            XCTAssertEqual(try outbox.stageFile(context: scope, draft: draft, file: file, from: source), expected.count)
            XCTAssertEqual(try outbox.stageFile(context: scope, draft: draft, file: file, from: source), expected.count)
            let other = root.appendingPathComponent("other.jpg")
            try photo(at: other, width: 90)
            XCTAssertThrowsError(try outbox.stageFile(context: scope, draft: draft, file: file, from: other))
            let result = try outbox.commit(context: scope, id: draft, payload: "{}", takenAt: "now", files: [metadata])
            XCTAssertEqual(result.files.first?.sha256, try PhotoProcessor.sha256(source))
        }
        try FileManager.default.removeItem(at: source)
        let partial = outboxRoot.appendingPathComponent("incoming-" + UUID().uuidString)
        try Data([1, 2]).write(to: partial)
        let outbox = try Outbox(root: outboxRoot)
        XCTAssertFalse(FileManager.default.fileExists(atPath: partial.path))
        let (url, _) = try outbox.original(context: scope, draft: draft, file: file)
        XCTAssertEqual(try Data(contentsOf: url), expected)
        XCTAssertThrowsError(try outbox.original(context: scope + "-other", draft: draft, file: file))
    }

    func testCancellingQueuedWorkLeavesRunningPhotosAndCapacityIntact() async throws {
        let work = PhotoWork()
        let gate = DispatchSemaphore(value: 0)
        let started = expectation(description: "both decoder slots occupied")
        started.expectedFulfillmentCount = 2
        func start() -> Task<Int, Error> {
            Task {
                try await work.run {
                    started.fulfill()
                    gate.wait()
                    return 1
                }
            }
        }
        let a = start()
        let b = start()
        defer { gate.signal(); gate.signal() }
        await fulfillment(of: [started], timeout: 2)
        let queued = Task { try await work.run { 2 } }
        for _ in 0..<200 where await work.waitingCount == 0 {
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let count = await work.waitingCount
        XCTAssertEqual(count, 1)
        queued.cancel()
        do {
            _ = try await queued.value
            XCTFail("cancelled work ran")
        } catch is CancellationError {}
        let remaining = await work.waitingCount
        XCTAssertEqual(remaining, 0)
        gate.signal()
        gate.signal()
        let finished = try await a.value + b.value
        XCTAssertEqual(finished, 2)
        let next = try await work.run { 3 }
        XCTAssertEqual(next, 3)
    }

    func testTheWorkQueueStaysBounded() async throws {
        let work = PhotoWork()
        let gate = DispatchSemaphore(value: 0)
        let tasks = (0..<(2 + PhotoWork.queueLimit)).map { _ in
            Task { try await work.run { gate.wait(); gate.signal() } }
        }
        for _ in 0..<2000 where await work.waitingCount < PhotoWork.queueLimit {
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let waiting = await work.waitingCount
        XCTAssertEqual(waiting, PhotoWork.queueLimit)
        do {
            try await work.run {}
            XCTFail("the full queue accepted more work")
        } catch { XCTAssertEqual(error as? OutboxError, .storage) }
        gate.signal()
        for task in tasks { try await task.value }
        let drained = await work.waitingCount
        XCTAssertEqual(drained, 0)
    }

    func testPreviewCoalescesAndScopeRevokesToken() async throws {
        let files = PhotoFiles(root: root)
        let path = try await files.importTarget()
        try photo(at: path)
        let asset = try await files.register(path, scope: scope, name: "source.jpg", mime: "image/jpeg")
        let token = try await files.previewToken(asset.id, scope: scope, pixels: 130)
        let sameToken = try await files.previewToken(asset.id, scope: scope, pixels: 200)
        XCTAssertEqual(token, sameToken)
        async let a = files.read(token, scope: scope)
        async let b = files.read(token, scope: scope)
        let (first, second) = try await (a, b)
        XCTAssertEqual(first.0, second.0)
        XCTAssertEqual(first.1, "image/jpeg")
        do {
            _ = try await files.read(token, scope: scope + "-other")
            XCTFail("another context resolved the token")
        } catch { XCTAssertEqual(error as? OutboxError, .missing) }
        await files.release(asset.id, scope: scope)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
        do {
            _ = try await files.read(token, scope: scope)
            XCTFail("released token resolved")
        } catch { XCTAssertEqual(error as? OutboxError, .missing) }
    }

    /// A full selection is 20 photos, and the WebView asks for every thumbnail at once.
    func testAFullSelectionOfPreviewsLoadsTogether() async throws {
        let files = PhotoFiles(root: root)
        var tokens: [UUID] = []
        for _ in 0..<20 {
            let path = try await files.importTarget()
            try photo(at: path, width: 2400, height: 1800)
            let asset = try await files.register(path, scope: scope, name: "photo.jpg", mime: "image/jpeg")
            tokens.append(try await files.previewToken(asset.id, scope: scope, pixels: 256))
        }
        let scope = self.scope
        let failures = await withTaskGroup(of: String?.self) { group in
            for token in tokens {
                group.addTask {
                    do { _ = try await files.read(token, scope: scope); return nil }
                    catch { return String(describing: error) }
                }
            }
            return await group.reduce(into: [String]()) { if let error = $1 { $0.append(error) } }
        }
        XCTAssertEqual(failures, [])
    }

    func testCoverQuotaEvictsLeastRecentlyUsed() async throws {
        let sample = root.appendingPathComponent("sample.jpg")
        try photo(at: sample, width: 80, height: 60)
        let bytes = try Data(contentsOf: sample)
        let files = PhotoFiles(root: root.appendingPathComponent("images"), diskLimit: bytes.count * 2)
        let older = UUID()
        let recent = UUID()
        _ = try await files.coverToken(scope: scope, place: older, version: "1", data: bytes)
        try await Task.sleep(nanoseconds: 5_000_000)
        _ = try await files.coverToken(scope: scope, place: recent, version: "1", data: bytes)
        try await Task.sleep(nanoseconds: 5_000_000)
        _ = try await files.coverToken(scope: scope, place: UUID(), version: "1", data: bytes)
        let evicted = try await files.coverToken(scope: scope, place: older, version: "1")
        let retained = try await files.coverToken(scope: scope, place: recent, version: "1")
        XCTAssertNil(evicted)
        XCTAssertNotNil(retained)
    }

    func testCoverReopensAndPreviousVersionStaysReadableUntilInvalidated() async throws {
        let sample = root.appendingPathComponent("sample.jpg")
        try photo(at: sample, width: 80, height: 60)
        let bytes = try Data(contentsOf: sample)
        let store = root.appendingPathComponent("images", isDirectory: true)
        let place = UUID()
        let first = PhotoFiles(root: store)
        let originalToken = try await first.coverToken(scope: scope, place: place, version: "one", data: bytes)
        XCTAssertNotNil(originalToken)
        let abandoned = try await first.importTarget()
        try bytes.write(to: abandoned)
        let reopened = PhotoFiles(root: store)
        let firstToken = try await reopened.coverToken(scope: scope, place: place, version: "one")
        let token = try XCTUnwrap(firstToken)
        XCTAssertFalse(FileManager.default.fileExists(atPath: abandoned.path))
        let cached = try await reopened.read(token, scope: scope)
        XCTAssertEqual(cached.0, bytes)
        let newToken = try await reopened.coverToken(scope: scope, place: place, version: "two", data: bytes)
        XCTAssertNotEqual(newToken, firstToken)
        let previous = try await reopened.coverToken(scope: scope, place: place, version: "one")
        XCTAssertEqual(previous, firstToken)
        try await reopened.forgetCover(scope: scope, place: place)
        for version in ["one", "two"] {
            let removed = try await reopened.coverToken(scope: scope, place: place, version: version)
            XCTAssertNil(removed)
        }
    }

    func testLaunchPurgesOtherScopesEvenWhenFilesWereAlreadyPrepared() async throws {
        let sample = root.appendingPathComponent("sample.jpg")
        try photo(at: sample, width: 80, height: 60)
        let data = try Data(contentsOf: sample)
        let store = root.appendingPathComponent("images")
        let previous = PhotoFiles(root: store)
        let place = UUID()
        _ = try await previous.coverToken(scope: "old", place: place, version: "1", data: data)
        _ = try await previous.coverToken(scope: scope, place: place, version: "1", data: data)

        let current = PhotoFiles(root: store)
        try await current.prepare()
        try await current.prepareForLaunch(scope: scope)
        let oldCover = try await current.coverToken(scope: "old", place: place, version: "1")
        let keptCover = try await current.coverToken(scope: scope, place: place, version: "1")
        XCTAssertNil(oldCover)
        XCTAssertNotNil(keptCover)
    }

    func testCoverDownloadCannotRepopulateAfterInvalidation() async throws {
        let sample = root.appendingPathComponent("sample.jpg")
        try photo(at: sample, width: 80, height: 60)
        let bytes = try Data(contentsOf: sample)
        let files = PhotoFiles(root: root.appendingPathComponent("images"))
        let scope = self.scope
        let place = UUID()
        for signedOut in [false, true] {
            let (started, begin) = AsyncStream<Void>.makeStream()
            let (released, finish) = AsyncStream<Void>.makeStream()
            let download = Task {
                try await files.fetchCoverToken(scope: scope, place: place, version: "old") {
                    begin.yield(())
                    begin.finish()
                    for await _ in released { break }
                    return bytes
                }
            }
            for await _ in started { break }
            if signedOut { try await files.clear(scope: scope) }
            else { try await files.forgetCover(scope: scope, place: place) }
            finish.yield(())
            finish.finish()
            do {
                _ = try await download.value
                XCTFail("Invalidated cover download succeeded")
            } catch { XCTAssertEqual(error as? OutboxError, .missing) }
            let token = try await files.coverToken(scope: scope, place: place, version: "old")
            XCTAssertNil(token)
        }
    }
}
