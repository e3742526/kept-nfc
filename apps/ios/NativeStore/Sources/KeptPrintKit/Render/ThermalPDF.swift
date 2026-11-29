import CoreGraphics
import Foundation

/// Exact-size PDF pages from a thermal document: vector rectangles and Courier text on a page of
/// the physical label size, with no margins. AirPrint and the share sheet take it as it is.
public enum ThermalPDF {
    public static func render(_ document: ThermalDocument, title: String? = nil) throws -> Data {
        try document.validate()
        let signpost = PrintSignposts.begin(.pdf)
        defer { PrintSignposts.end(signpost) }
        let data = NSMutableData()
        var page = CGRect(x: 0, y: 0, width: document.mm.w * 72 / 25.4, height: document.mm.h * 72 / 25.4)
        var info: [CFString: Any] = [kCGPDFContextCreator: "SheepKeep"]
        if let title { info[kCGPDFContextTitle] = String(title.prefix(100)) }
        guard let consumer = CGDataConsumer(data: data as CFMutableData),
              let context = CGContext(consumer: consumer, mediaBox: &page, info as CFDictionary)
        else { throw PrintKitError.renderFailed }
        let dot = 72 / Double(document.dpi)
        for drawing in document.pages {
            context.beginPDFPage(nil)
            context.saveGState()
            context.translateBy(x: 0, y: page.height)
            context.scaleBy(x: dot, y: -dot)
            PageDrawer.draw(drawing, in: context, crispInk: false)
            context.restoreGState()
            context.endPDFPage()
        }
        context.closePDF()
        return data as Data
    }
}
