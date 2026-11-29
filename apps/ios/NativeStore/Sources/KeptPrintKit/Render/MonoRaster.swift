import CoreGraphics
import Foundation

/// A one-bit printer raster: 1 is a heated (black) dot, the first dot of a row is the most
/// significant bit, and each row is padded with white bits to a whole byte.
public struct MonoRaster: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let bits: Data

    public var rowBytes: Int { (width + 7) / 8 }

    public init(width: Int, height: Int, bits: Data) throws {
        guard width > 0, height > 0, bits.count == ((width + 7) / 8) * height else { throw PrintKitError.renderFailed }
        self.width = width
        self.height = height
        self.bits = bits
    }

    public func isBlack(x: Int, y: Int) -> Bool {
        bits[y * rowBytes + (x >> 3)] & (0x80 >> UInt8(x & 7)) != 0
    }

    /// Draws a page straight into a `width` × `height` dot grid, cropping at its right and
    /// bottom edges. Ink is exact. Text is antialiased and thresholded at half intensity, as the
    /// web canvas did before this moved to Swift.
    public static func render(_ page: DotPage, width: Int, height: Int) throws -> MonoRaster {
        guard (1...ThermalLimits.maximumDots).contains(width), (1...ThermalLimits.maximumDots).contains(height)
        else { throw PrintKitError.invalidDocument }
        let signpost = PrintSignposts.begin(.rasterize)
        defer { PrintSignposts.end(signpost) }

        // Ink only: fill the bits directly. Most B1 Pro pages are mostly rectangles, but every
        // label carries its identifier as text, so this is the exception rather than the rule.
        if page.text.isEmpty { return try inkOnly(page, width: width, height: height) }

        let stride = (width + 15) & ~15
        var gray = [UInt8](repeating: 255, count: stride * height)
        let drawn = gray.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: stride, space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: 1, y: -1)
            context.interpolationQuality = .none
            PageDrawer.draw(page, in: context, crispInk: true)
            return true
        }
        guard drawn else { throw PrintKitError.renderFailed }
        return try MonoRaster(width: width, height: height, bits: pack(gray, stride: stride, width: width, height: height))
    }

    static func pack(_ gray: [UInt8], stride: Int, width: Int, height: Int) -> Data {
        let rowBytes = (width + 7) / 8
        var bits = Data(count: rowBytes * height)
        bits.withUnsafeMutableBytes { output in
            gray.withUnsafeBytes { input in
                let source = input.bindMemory(to: UInt8.self)
                let target = output.bindMemory(to: UInt8.self)
                for y in 0..<height {
                    let row = y * stride
                    let out = y * rowBytes
                    for byte in 0..<rowBytes {
                        let start = byte * 8
                        let end = min(start + 8, width)
                        var value: UInt8 = 0
                        for x in start..<end where source[row + x] < 128 {
                            value |= 0x80 >> UInt8(x - start)
                        }
                        target[out + byte] = value
                    }
                }
            }
        }
        return bits
    }

    static func inkOnly(_ page: DotPage, width: Int, height: Int) throws -> MonoRaster {
        let rowBytes = (width + 7) / 8
        var bits = Data(count: rowBytes * height)
        bits.withUnsafeMutableBytes { output in
            let target = output.bindMemory(to: UInt8.self)
            for rect in page.ink {
                let x0 = max(0, rect.x), x1 = min(width, rect.x + rect.w)
                let y0 = max(0, rect.y), y1 = min(height, rect.y + rect.h)
                guard x0 < x1, y0 < y1 else { continue }
                for y in y0..<y1 {
                    let row = y * rowBytes
                    for x in x0..<x1 { target[row + (x >> 3)] |= 0x80 >> UInt8(x & 7) }
                }
            }
        }
        return try MonoRaster(width: width, height: height, bits: bits)
    }

    /// An 8-bit gray image of the raster, for previews and decoding checks.
    public func grayImage(quietZone: Int = 0) -> CGImage? {
        let outerWidth = width + 2 * quietZone
        let outerHeight = height + 2 * quietZone
        var pixels = [UInt8](repeating: 255, count: outerWidth * outerHeight)
        for y in 0..<height {
            for x in 0..<width where isBlack(x: x, y: y) {
                pixels[(y + quietZone) * outerWidth + x + quietZone] = 0
            }
        }
        guard let provider = CGDataProvider(data: Data(pixels) as CFData) else { return nil }
        return CGImage(
            width: outerWidth, height: outerHeight, bitsPerComponent: 8, bitsPerPixel: 8,
            bytesPerRow: outerWidth, space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
        )
    }
}
