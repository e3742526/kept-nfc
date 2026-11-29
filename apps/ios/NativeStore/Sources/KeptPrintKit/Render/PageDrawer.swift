import CoreGraphics
import CoreText
import Foundation

/// Draws a dot page into a context whose user space is y-down with one unit per printer dot.
/// The raster and the PDF share this code, so the two outputs cannot drift apart.
enum PageDrawer {
    /// The shared layout fits every run at this advance. Courier New's is 0.60009 em.
    static let glyphWidth = 0.6

    static func draw(_ page: DotPage, in context: CGContext, crispInk: Bool) {
        context.setFillColor(gray: 0, alpha: 1)
        if !page.ink.isEmpty {
            // QR modules and bars must keep their exact edges: no antialiasing on a raster.
            context.setShouldAntialias(!crispInk)
            context.fill(page.ink.map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) })
            context.setShouldAntialias(true)
        }
        guard !page.text.isEmpty else { return }
        context.setShouldSmoothFonts(false)
        var fonts: [String: CTFont] = [:]
        for run in page.text where !run.value.isEmpty {
            let bold = run.bold == true
            let key = "\(bold)|\(run.size)"
            let font = fonts[key] ?? courier(bold: bold, size: run.size)
            fonts[key] = font
            let attributes: [NSAttributedString.Key: Any] = [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
            ]
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: run.value, attributes: attributes))
            let measured = CTLineGetTypographicBounds(line, nil, nil, nil)
            let fitted = Double(run.value.count) * run.size * glyphWidth
            context.saveGState()
            context.translateBy(x: run.x, y: run.y)
            if run.rotate == 90 { context.rotate(by: .pi / 2) }
            // Like canvas `fillText` with a maximum width: condense a run that would overrun.
            if measured > fitted, measured > 0 { context.scaleBy(x: fitted / measured, y: 1) }
            context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            context.textPosition = .zero
            CTLineDraw(line, context)
            context.restoreGState()
        }
    }

    /// Courier New matches the web preview and canvas; Courier is the fallback on any system
    /// without it. Both advance 0.6 em.
    static func courier(bold: Bool, size: Double) -> CTFont {
        let names = bold ? ["CourierNewPS-BoldMT", "Courier-Bold"] : ["CourierNewPSMT", "Courier"]
        for name in names {
            let font = CTFontCreateWithName(name as CFString, size, nil)
            if CTFontCopyPostScriptName(font) as String == name { return font }
        }
        return CTFontCreateUIFontForLanguage(.userFixedPitch, size, nil)
            ?? CTFontCreateWithName("Courier" as CFString, size, nil)
    }
}
