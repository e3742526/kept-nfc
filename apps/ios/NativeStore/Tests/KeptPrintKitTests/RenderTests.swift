import CoreGraphics
import Foundation
import ImageIO
import Vision
import XCTest
@testable import KeptPrintKit

/// Fixtures are the exact bridge payloads of the web layout (`thermal/native.test.ts` keeps them
/// in step). Vision is the independent decoder: SheepKeep's own scanner is not involved.
final class RenderTests: XCTestCase {
    struct Fixture: Decodable {
        struct Job: Decodable {
            let width: Int
            let height: Int
        }

        let qr: [String]
        let code128: String?
        let document: ThermalDocument
        let niimbot: Job?
    }

    static let names = [
        "b1pro-50x20-drawer", "b1pro-50x20-two-labels", "b1pro-2x1-calibration", "cups-4x6-code128-203",
        "cups-4x6-cut-2x2-300", "micro-30x20-203",
    ]

    func fixture(_ name: String) throws -> (Fixture, Any) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
        let data = try Data(contentsOf: url)
        return (try JSONDecoder().decode(Fixture.self, from: data), try JSONSerialization.jsonObject(with: data))
    }

    func decoded(_ image: CGImage) throws -> [(VNBarcodeSymbology, String)] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr, .code128]
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { result in result.payloadStringValue.map { (result.symbology, $0) } }
    }

    func testEveryInkDotIsExactAndNothingPrintsOutsideInkOrText() throws {
        for name in Self.names {
            let (fixture, _) = try fixture(name)
            let document = fixture.document
            try document.validate()
            for page in document.pages {
                let raster = try MonoRaster.render(page, width: document.dots.w, height: document.dots.h)
                var allowed = [Bool](repeating: false, count: raster.width * raster.height)
                for rect in page.ink {
                    for y in rect.y..<(rect.y + rect.h) {
                        for x in rect.x..<(rect.x + rect.w) {
                            XCTAssertTrue(raster.isBlack(x: x, y: y), "\(name): ink at \(x),\(y)")
                            allowed[y * raster.width + x] = true
                        }
                    }
                }
                // A text run may only darken its own em box (with a little slack for overhang).
                for run in page.text {
                    let length = Double(run.value.count) * run.size * 0.6
                    let box = CGRect(x: -2, y: -run.size - 2, width: length + 4, height: run.size * 1.4 + 4)
                    let transform = run.rotate == 90
                        ? CGAffineTransform(translationX: run.x, y: run.y).rotated(by: .pi / 2)
                        : CGAffineTransform(translationX: run.x, y: run.y)
                    let bounds = box.applying(transform).integral
                    for y in max(0, Int(bounds.minY))..<min(raster.height, Int(bounds.maxY)) {
                        for x in max(0, Int(bounds.minX))..<min(raster.width, Int(bounds.maxX)) {
                            allowed[y * raster.width + x] = true
                        }
                    }
                }
                var stray = 0
                for y in 0..<raster.height {
                    for x in 0..<raster.width where raster.isBlack(x: x, y: y) && !allowed[y * raster.width + x] {
                        stray += 1
                    }
                }
                XCTAssertEqual(stray, 0, "\(name): dots outside ink and text")
                XCTAssertTrue(page.text.isEmpty || raster.bits.reduce(0) { $0 + $1.nonzeroBitCount }
                    > page.ink.reduce(0) { $0 + $1.w * $1.h } / 2, "\(name): text was drawn")
            }
        }
    }

    func testRasterQRAndCode128DecodeIndependently() throws {
        for name in Self.names {
            let (fixture, _) = try fixture(name)
            var found: [(VNBarcodeSymbology, String)] = []
            for page in fixture.document.pages {
                let raster = try MonoRaster.render(page, width: fixture.document.dots.w, height: fixture.document.dots.h)
                found += try decoded(XCTUnwrap(raster.grayImage(quietZone: 16)))
            }
            XCTAssertEqual(Set(found.filter { $0.0 == .qr }.map(\.1)), Set(fixture.qr), name)
            if let barcode = fixture.code128 {
                XCTAssertTrue(found.contains { $0.0 == .code128 && $0.1 == barcode }, "\(name): Code 128")
            }
        }
    }

    func testNiimbotJobsRasterizeAtTheUsableWidthAndRefuseInkOutsideIt() throws {
        for name in Self.names {
            let (fixture, object) = try fixture(name)
            guard let size = fixture.niimbot, let payload = (object as? [String: Any])?["niimbot"] else { continue }
            let job = try NiimbotJobRequest.decode(payload)
            if name == "b1pro-2x1-calibration" {
                XCTAssertEqual([job.width, job.height], [576, 300])
            } else {
                XCTAssertEqual([job.width, job.height], [567, 236])
            }
            let pages = try job.rasterize()
            XCTAssertEqual(pages.count, fixture.document.pages.count)
            XCTAssertEqual(pages.first.map { [$0.width, $0.height] }, [size.width, size.height])
            var qr: Set<String> = []
            for (page, source) in zip(pages, job.pages) {
                let raster = try MonoRaster.render(source, width: job.width, height: job.height)
                XCTAssertEqual(page.pixels, Array(raster.bits))
                XCTAssertFalse(page.rowPackets().isEmpty)
                let codes = try decoded(XCTUnwrap(raster.grayImage()))
                qr.formUnion(codes.filter { $0.0 == .qr }.map(\.1))
            }
            XCTAssertEqual(qr, Set(fixture.qr), name)
        }
        let wide: [String: Any] = [
            "width": 567, "height": 236, "copies": 1, "density": 3,
            "pages": [["ink": [560, 0, 8, 1], "text": []]],
        ]
        XCTAssertThrowsError(try NiimbotJobRequest.decode(wide))
        let overHead: [String: Any] = [
            "width": 577, "height": 300, "copies": 1, "density": 3,
            "pages": [["ink": [], "text": []]],
        ]
        XCTAssertThrowsError(try NiimbotJobRequest.decode(overHead))
        var tooMany = wide
        tooMany["pages"] = Array(repeating: ["ink": [], "text": []], count: 41)
        XCTAssertThrowsError(try NiimbotJobRequest.decode(tooMany))
        tooMany["pages"] = [["ink": [], "text": []]]
        tooMany["copies"] = 21
        XCTAssertThrowsError(try NiimbotJobRequest.decode(tooMany))
    }

    func testBitsArePackedMostSignificantFirstWithWhitePadding() throws {
        let page = DotPage(ink: [DotRect(x: 7, y: 0, w: 3, h: 1), DotRect(x: 0, y: 1, w: 1, h: 1)], text: [])
        let raster = try MonoRaster.render(page, width: 10, height: 2)
        XCTAssertEqual(Array(raster.bits), [0x01, 0xC0, 0x80, 0x00])
        // The drawn path (with text) and the direct path (ink only) pack identically.
        let drawn = try MonoRaster.render(DotPage(ink: page.ink, text: [DotText(value: " ", x: 0, y: 0, size: 1)]), width: 10, height: 2)
        XCTAssertEqual(drawn.bits, raster.bits)
    }

    func testPDFKeepsThePhysicalPageAndItsCodesReadAtPrinterResolution() throws {
        for name in Self.names {
            let (fixture, _) = try fixture(name)
            let document = fixture.document
            let data = try ThermalPDF.render(document, title: "SheepKeep labels")
            let pdf = try XCTUnwrap(CGPDFDocument(CGDataProvider(data: data as CFData)!))
            XCTAssertEqual(pdf.numberOfPages, document.pages.count, name)
            var found: [String] = []
            for index in 1...pdf.numberOfPages {
                let page = try XCTUnwrap(pdf.page(at: index))
                let box = page.getBoxRect(.mediaBox)
                XCTAssertEqual(box.width, document.mm.w * 72 / 25.4, accuracy: 0.001, name)
                XCTAssertEqual(box.height, document.mm.h * 72 / 25.4, accuracy: 0.001, name)
                // Rasterize the vector page the way a printer driver would, at its resolution.
                let scale = Double(document.dpi) / 72
                let width = Int((box.width * scale).rounded()) + 32
                let height = Int((box.height * scale).rounded()) + 32
                let context = try XCTUnwrap(CGContext(
                    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
                ))
                context.setFillColor(gray: 1, alpha: 1)
                context.fill(CGRect(x: 0, y: 0, width: width, height: height))
                context.translateBy(x: 16, y: 16)
                context.scaleBy(x: scale, y: scale)
                context.drawPDFPage(page)
                found += try decoded(XCTUnwrap(context.makeImage())).filter { $0.0 == .qr }.map(\.1)
            }
            XCTAssertEqual(Set(found), Set(fixture.qr), name)
        }
    }

    func testMalformedDocumentsAreRefusedBeforeDrawing() throws {
        let (fixture, object) = try fixture("cups-4x6-code128-203")
        XCTAssertNoThrow(try ThermalDocument.decode((object as! [String: Any])["document"]!))
        func refused(_ change: (inout [String: Any]) -> Void) {
            var document = (object as! [String: Any])["document"] as! [String: Any]
            change(&document)
            XCTAssertThrowsError(try ThermalDocument.decode(document))
        }
        refused { $0["dots"] = ["w": 100_000, "h": 1218] }
        refused { $0["dpi"] = 300 } // The dot grid no longer matches the physical page.
        refused { $0["pages"] = [] }
        refused { $0["pages"] = [["ink": [-1, 0, 1, 1], "text": []]] }
        refused { $0["pages"] = [["ink": [Int.max, 0, 1, 1], "text": []]] }
        refused { $0["pages"] = [["ink": [0, 0, 1], "text": []]] }
        refused { $0["pages"] = [["ink": [], "text": [["value": "x", "x": 0, "y": 0, "size": 9, "rotate": 45]]]] }
        refused { $0["pages"] = [["ink": [0.5, 0, 1, 1], "text": []]] }
        XCTAssertEqual(fixture.document.dots.w, 812)
    }

    /// `KEPT_PRINT_DUMP=<folder> swift test --filter RenderTests/testDump` writes each raster as a
    /// PNG, for checking text and alignment by eye.
    func testDump() throws {
        guard let folder = ProcessInfo.processInfo.environment["KEPT_PRINT_DUMP"] else { throw XCTSkip("dump") }
        for name in Self.names {
            let (fixture, _) = try fixture(name)
            for (index, page) in fixture.document.pages.enumerated() {
                let raster = try MonoRaster.render(page, width: fixture.document.dots.w, height: fixture.document.dots.h)
                let url = URL(fileURLWithPath: folder).appendingPathComponent("\(name)-\(index + 1).png")
                let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil))
                CGImageDestinationAddImage(destination, try XCTUnwrap(raster.grayImage()), nil)
                XCTAssertTrue(CGImageDestinationFinalize(destination))
            }
        }
    }

    /// `KEPT_PRINT_BENCH=1 swift test -c release --filter RenderTests/testBenchmark`
    func testBenchmark() throws {
        guard ProcessInfo.processInfo.environment["KEPT_PRINT_BENCH"] != nil else { throw XCTSkip("benchmark") }
        for name in Self.names {
            let (fixture, object) = try fixture(name)
            let document = fixture.document
            let rounds = 50
            let clock = ContinuousClock()
            let raster = clock.measure {
                for _ in 0..<rounds {
                    for page in document.pages { _ = try? MonoRaster.render(page, width: document.dots.w, height: document.dots.h) }
                }
            }
            let pdf = clock.measure { for _ in 0..<rounds { _ = try? ThermalPDF.render(document) } }
            let decode = clock.measure {
                for _ in 0..<rounds { _ = try? ThermalDocument.decode((object as! [String: Any])["document"]!) }
            }
            let perPage = { (duration: Duration) in
                Double(duration.components.attoseconds) / 1e15 / Double(rounds * document.pages.count)
                    + Double(duration.components.seconds) * 1000 / Double(rounds * document.pages.count)
            }
            print(String(format: "BENCH %@ pages=%d raster=%.2fms/page pdf=%.2fms/page decode=%.2fms/page",
                         name, document.pages.count, perPage(raster), perPage(pdf), perPage(decode)))
        }
    }
}
