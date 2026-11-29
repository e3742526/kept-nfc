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
            try outbox.stageFile(context: scope, draft: draft, file: file, from: source)
            try outbox.stageFile(context: scope, draft: draft, file: file, from: source)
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

    func testCoverReopensAndReplacementRevokesOldToken() async throws {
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
        let removed = try await reopened.coverToken(scope: scope, place: place, version: "one")
        XCTAssertNil(removed)
        try await reopened.clear(scope: scope)
        let signedOut = try await reopened.coverToken(scope: scope, place: place, version: "two")
        XCTAssertNil(signedOut)
    }
}
