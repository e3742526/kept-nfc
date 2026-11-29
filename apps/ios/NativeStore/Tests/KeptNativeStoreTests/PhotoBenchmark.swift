import Foundation
import XCTest
@testable import KeptNativeStore

/// Opt-in host microbenchmark. The legacy driver models the bridge's chunking and encodes and
/// decodes the actual bytes. WKWebView and Capacitor IPC are measured separately in the app.
final class PhotoBenchmark: XCTestCase {
    func testStaging() throws {
        guard let fixtureList = ProcessInfo.processInfo.environment["KEPT_IMAGE_BENCHMARK_INPUTS"] else {
            throw XCTSkip("Set KEPT_IMAGE_BENCHMARK_INPUTS to newline-separated JPEG paths")
        }
        let fixtures = try fixtureList.split(whereSeparator: \.isNewline).map { path in
            let url = URL(fileURLWithPath: String(path))
            let info = try XCTUnwrap(PhotoProcessor.info(url))
            return (url, try Data(contentsOf: url), try PhotoProcessor.sha256(url), info)
        }
        XCTAssertFalse(fixtures.isEmpty)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let scope = "https://fixture.test|owner|epoch"

        func stage(_ indices: [Int], old: Bool) throws -> (Double, Int, Int) {
            let run = root.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: run) }
            let outbox = try Outbox(root: run)
            var bridgeBytes = 0
            var bridgeCalls = 0
            let start = DispatchTime.now().uptimeNanoseconds
            for offset in stride(from: 0, to: indices.count, by: 20) {
                let capture = UUID().uuidString.lowercased()
                var files: [StagedOriginal] = []
                let batch = indices[offset..<min(offset + 20, indices.count)]
                for index in batch {
                    let (url, bytes, _, info) = fixtures[index]
                    let file = UUID().uuidString.lowercased()
                    if old {
                        let step = Outbox.stagingChunkLimit
                        for start in stride(from: 0, to: bytes.count, by: step) {
                            let encoded = bytes[start..<min(bytes.count, start + step)].base64EncodedString()
                            bridgeBytes += encoded.utf8.count
                            bridgeCalls += 1
                            let decoded = try XCTUnwrap(Data(base64Encoded: encoded))
                            try outbox.stage(context: scope, draft: capture, file: file, offset: start, data: decoded)
                        }
                    } else {
                        bridgeCalls += 1
                        try outbox.stageFile(context: scope, draft: capture, file: file, from: url)
                    }
                    files.append(StagedOriginal(id: file, name: url.lastPathComponent, mime: info.mime,
                                                role: "photo", bytes: bytes.count))
                }
                let saved = try outbox.commit(context: scope, id: capture, payload: "{}", takenAt: "fixture", files: files)
                XCTAssertEqual(saved.files.map(\.sha256), batch.map { fixtures[$0].2 })
            }
            let elapsed = DispatchTime.now().uptimeNanoseconds - start
            let milliseconds = Double(elapsed) / 1_000_000
            return (milliseconds, bridgeCalls, bridgeBytes)
        }

        var workloads = fixtures.indices.map { ("single-\(fixtures[$0].3.width)x\(fixtures[$0].3.height)", [$0]) }
        workloads += [25, 100].map { count in
            ("batch-\(count)", (0..<count).map { $0 % fixtures.count })
        }
        for (label, indices) in workloads {
            let warmup = Array(indices.prefix(2))
            _ = try stage(warmup, old: true)
            _ = try stage(warmup, old: false)
            for pair in 0..<5 {
                for old in (pair.isMultiple(of: 2) ? [true, false] : [false, true]) {
                    let (ms, calls, bytes) = try stage(indices, old: old)
                    print("PHOTO_BENCH \(label) \(pair) \(old ? "legacy" : "file") \(ms) \(calls) \(bytes)")
                }
            }
        }
    }
}
