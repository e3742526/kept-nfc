import Foundation

/// One filled rectangle in printer dots, from the top-left corner of the page. QR modules and
/// barcode bars arrive as whole-dot rectangles and are drawn exactly, without antialiasing.
public struct DotRect: Codable, Equatable, Sendable {
    public let x: Int
    public let y: Int
    public let w: Int
    public let h: Int

    public init(x: Int, y: Int, w: Int, h: Int) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

/// One Courier text run. `(x, y)` is the start of its baseline in dots, `size` its em in dots,
/// and `rotate: 90` turns it clockwise about that point. The layout fits text at 0.6 em a glyph.
public struct DotText: Codable, Equatable, Sendable {
    public let value: String
    public let x: Double
    public let y: Double
    public let size: Double
    public let bold: Bool?
    public let rotate: Int?

    public init(value: String, x: Double, y: Double, size: Double, bold: Bool? = nil, rotate: Int? = nil) {
        self.value = value
        self.x = x
        self.y = y
        self.size = size
        self.bold = bold
        self.rotate = rotate
    }
}

/// A finished page from the shared label layout (`apps/web/src/components/labels/thermal`).
/// Swift draws it and never lays a label out again. On the bridge, `ink` is a flat array of
/// `x, y, w, h` quadruples (`nativeDotPage` in `native.ts`).
public struct DotPage: Codable, Equatable, Sendable {
    public let ink: [DotRect]
    public let text: [DotText]

    public init(ink: [DotRect], text: [DotText]) {
        self.ink = ink
        self.text = text
    }

    private enum CodingKeys: String, CodingKey { case ink, text }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let flat = try container.decode([Int].self, forKey: .ink)
        guard flat.count % 4 == 0, flat.count / 4 <= ThermalLimits.maximumInkPerPage else {
            throw DecodingError.dataCorruptedError(forKey: .ink, in: container, debugDescription: "ink")
        }
        ink = stride(from: 0, to: flat.count, by: 4).map {
            DotRect(x: flat[$0], y: flat[$0 + 1], w: flat[$0 + 2], h: flat[$0 + 3])
        }
        text = try container.decode([DotText].self, forKey: .text)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(ink.flatMap { [$0.x, $0.y, $0.w, $0.h] }, forKey: .ink)
        try container.encode(text, forKey: .text)
    }
}

public struct ThermalDocument: Codable, Equatable, Sendable {
    public struct Millimetres: Codable, Equatable, Sendable {
        public let w: Double
        public let h: Double
    }

    public struct Dots: Codable, Equatable, Sendable {
        public let w: Int
        public let h: Int
    }

    public let dpi: Int
    public let mm: Millimetres
    public let dots: Dots
    public let pages: [DotPage]
}

public enum PrintKitError: LocalizedError, Equatable {
    case invalidDocument
    case renderFailed

    public var errorDescription: String? {
        switch self {
        case .invalidDocument: return "The label layout could not be read."
        case .renderFailed: return "The labels could not be rendered."
        }
    }
}

/// Bounds for anything that crosses the bridge, so a malformed request cannot allocate a huge
/// raster or spend unbounded time drawing. The largest real page is 4 × 6 in at 300 DPI.
public enum ThermalLimits {
    public static let maximumDpi = 600
    public static let maximumDots = 4_800
    public static let maximumMillimetres = 1_000.0
    public static let maximumPages = 500
    public static let maximumInkPerPage = 60_000
    public static let maximumTextPerPage = 400
    public static let maximumTextLength = 200
}

extension DotPage {
    func validate(width: Int, height: Int) throws {
        guard ink.count <= ThermalLimits.maximumInkPerPage, text.count <= ThermalLimits.maximumTextPerPage,
              ink.allSatisfy({ rect in
                  (0..<width).contains(rect.x) && (0..<height).contains(rect.y)
                      && (1...(width - rect.x)).contains(rect.w) && (1...(height - rect.y)).contains(rect.h)
              }),
              text.allSatisfy({ line in
                  line.value.count <= ThermalLimits.maximumTextLength
                      && [line.x, line.y, line.size].allSatisfy(\.isFinite)
                      && line.size > 0 && line.size <= Double(ThermalLimits.maximumDots)
                      && abs(line.x) <= Double(ThermalLimits.maximumDots) && abs(line.y) <= Double(ThermalLimits.maximumDots)
                      && (line.rotate == nil || line.rotate == 90)
              })
        else { throw PrintKitError.invalidDocument }
    }
}

extension ThermalDocument {
    public func validate() throws {
        guard (1...ThermalLimits.maximumDpi).contains(dpi),
              (1...ThermalLimits.maximumDots).contains(dots.w), (1...ThermalLimits.maximumDots).contains(dots.h),
              mm.w.isFinite, mm.h.isFinite, mm.w > 0, mm.h > 0,
              mm.w <= ThermalLimits.maximumMillimetres, mm.h <= ThermalLimits.maximumMillimetres,
              (1...ThermalLimits.maximumPages).contains(pages.count),
              // The dot grid must be the physical page at this resolution, as the layout makes it.
              abs(Double(dots.w) - mm.w * Double(dpi) / 25.4) <= 1, abs(Double(dots.h) - mm.h * Double(dpi) / 25.4) <= 1
        else { throw PrintKitError.invalidDocument }
        for page in pages { try page.validate(width: dots.w, height: dots.h) }
    }

    /// Decodes a bridge payload (a JSON object) and checks its bounds.
    public static func decode(_ object: Any) throws -> ThermalDocument {
        try decode(json: jsonData(object))
    }

    public static func decode(json data: Data) throws -> ThermalDocument {
        let document = try decodeJSON(ThermalDocument.self, data)
        try document.validate()
        return document
    }
}

func jsonData(_ object: Any) throws -> Data {
    guard JSONSerialization.isValidJSONObject(object) else { throw PrintKitError.invalidDocument }
    return try JSONSerialization.data(withJSONObject: object)
}

func decodeJSON<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
    do {
        return try JSONDecoder().decode(type, from: data)
    } catch {
        throw PrintKitError.invalidDocument
    }
}
