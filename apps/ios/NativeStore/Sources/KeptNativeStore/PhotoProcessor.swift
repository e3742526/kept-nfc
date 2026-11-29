import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

public enum PhotoProcessor {
    public static let maxOriginalBytes = 25 * 1024 * 1024
    public static let maxQueryBytes = 24 * 1024 * 1024
    public static let maxJPEGBytes = 8 * 1024 * 1024
    public static let version = 1

    public struct Info: Sendable {
        public let width: Int
        public let height: Int
        public let mime: String
    }

    public enum Profile: Hashable, Sendable {
        case preview(Int)
        case inference
        case assistant
        case uploadCover

        var edge: Int {
            switch self {
            case .preview(let edge): return edge <= 256 ? 256 : 512
            case .inference: return 2048
            case .assistant: return 1024
            case .uploadCover: return 4096
            }
        }

        var preservesAlpha: Bool { self != .inference && self != .assistant }
        var quality: Double { self == .uploadCover ? 0.92 : 0.85 }
    }

    private static let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    private static let imageTypes: Set<String> = [
        "public.jpeg", "public.png", "org.webmproject.webp", "public.heic", "public.heif",
        "public.avif", "com.compuserve.gif"
    ]

    public static func info(_ url: URL) -> Info? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions) else { return nil }
        return properties(source)?.info
    }

    public static func image(_ url: URL, profile: Profile) throws -> CGImage {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions) else {
            throw OutboxError.invalid
        }
        return try downsample(source, profile: profile).image
    }

    public static func render(_ url: URL, to output: URL, profile: Profile) throws -> String {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions) else {
            throw OutboxError.invalid
        }
        let (image, mime) = try downsample(source, profile: profile)
        let png = profile.preservesAlpha && hasAlpha(image)
        let type = png ? UTType.png : .jpeg
        // The historical upload cap outputs PNG for PNG inputs and JPEG for other input types.
        let outputType = profile == .uploadCover ? (mime == "image/png" ? .png : .jpeg) : type
        guard let writer = CGImageDestinationCreateWithURL(
            output as CFURL, outputType.identifier as CFString, 1, nil
        ) else { throw OutboxError.storage }
        try encode(image, with: writer, type: outputType, quality: profile.quality)
        return outputType == .png ? "image/png" : "image/jpeg"
    }

    public static func queryJPEG(_ bytes: Data) throws -> Data {
        guard !bytes.isEmpty, bytes.count <= maxQueryBytes,
              let source = CGImageSourceCreateWithData(bytes as CFData, sourceOptions)
        else { throw OutboxError.invalid }
        let image = try downsample(source, profile: .inference).image
        return try inferenceJPEG(image, maxBytes: maxJPEGBytes, qualities: [Profile.inference.quality])
    }

    public static func inferenceJPEG(_ url: URL, maxBytes: Int, profile: Profile = .inference) throws -> Data {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions) else {
            throw OutboxError.invalid
        }
        if profile == .assistant,
           let (index, info) = properties(source), info.mime == "image/jpeg",
           max(info.width, info.height) <= profile.edge,
           let fields = CGImageSourceCopyPropertiesAtIndex(source, index, sourceOptions) as? [CFString: Any],
           fields[kCGImagePropertyGPSDictionary] == nil,
           fields[kCGImagePropertyExifDictionary] == nil,
           fields[kCGImagePropertyIPTCDictionary] == nil,
           (fields[kCGImagePropertyOrientation] as? Int ?? 1) == 1,
           let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
           (1...maxBytes).contains(size) {
            // The assistant server already normalizes every photo. Reuse small JPEGs without
            // image metadata. Photos with tags, orientation instructions, or GPS are rendered.
            let tags = CGImageSourceCopyMetadataAtIndex(source, index, nil)
                .flatMap { CGImageMetadataCopyTags($0) }
            if (tags.map(CFArrayGetCount) ?? 0) == 0 {
                let original = try Data(contentsOf: url, options: .mappedIfSafe)
                if (1...maxBytes).contains(original.count) { return original }
            }
        }
        let image = try downsample(source, profile: profile).image
        return try inferenceJPEG(image, maxBytes: maxBytes, qualities: [profile.quality, 0.70, 0.55])
    }

    private static func inferenceJPEG(_ image: CGImage, maxBytes: Int, qualities: [Double]) throws -> Data {
        for quality in qualities {
            let output = NSMutableData()
            guard let writer = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
            else { throw OutboxError.storage }
            try encode(image, with: writer, type: .jpeg, quality: quality)
            if output.length <= maxBytes { return output as Data }
        }
        throw OutboxError.invalid
    }

    public static func sha256(_ url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let block = try handle.read(upToCount: 256 * 1024), !block.isEmpty {
            hasher.update(data: block)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private static func properties(_ source: CGImageSource) -> (index: Int, info: Info)? {
        guard let identifier = CGImageSourceGetType(source) as String?, imageTypes.contains(identifier),
              let mime = UTType(identifier)?.preferredMIMEType else { return nil }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, sourceOptions) as? [String: Any],
              let width = properties[kCGImagePropertyPixelWidth as String] as? Int,
              let height = properties[kCGImagePropertyPixelHeight as String] as? Int,
              width > 0, height > 0, width <= 100_000_000 / height else { return nil }
        let orientation = properties[kCGImagePropertyOrientation as String] as? Int ?? 1
        let side = (5...8).contains(orientation) ? (height, width) : (width, height)
        return (index, Info(width: side.0, height: side.1, mime: mime))
    }

    private static func downsample(_ source: CGImageSource, profile: Profile) throws -> (image: CGImage, mime: String) {
        guard let metadata = properties(source) else { throw OutboxError.invalid }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(profile.edge, max(metadata.info.width, metadata.info.height)),
            kCGImageSourceShouldCacheImmediately: true
        ] as CFDictionary
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, metadata.index, options)
        else { throw OutboxError.invalid }
        return (image, metadata.info.mime)
    }

    private static func hasAlpha(_ image: CGImage) -> Bool {
        switch image.alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly: return true
        default: return false
        }
    }

    private static func encode(
        _ image: CGImage, with writer: CGImageDestination, type: UTType, quality: Double
    ) throws {
        var pixels = image
        if type == .jpeg && hasAlpha(image) {
            let color = CGColorSpace(name: CGColorSpace.sRGB)!
            guard let background = CGContext(data: nil, width: image.width, height: image.height,
                bitsPerComponent: 8, bytesPerRow: 0, space: color,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw OutboxError.invalid }
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            background.setFillColor(gray: 1, alpha: 1)
            background.fill(bounds)
            background.draw(image, in: bounds)
            guard let flattened = background.makeImage() else { throw OutboxError.invalid }
            pixels = flattened
        }
        CGImageDestinationAddImage(writer, pixels, [
            kCGImageDestinationLossyCompressionQuality: quality
        ] as CFDictionary)
        guard CGImageDestinationFinalize(writer) else { throw OutboxError.storage }
    }
}
