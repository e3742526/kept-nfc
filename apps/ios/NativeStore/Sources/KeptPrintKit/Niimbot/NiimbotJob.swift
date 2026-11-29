import Foundation

/// A B1 Pro job as the web layer sends it: the selected dot pages at the printer's resolution,
/// cropped to its usable width. Swift rasterizes them; no pixels cross the bridge.
public struct NiimbotJobRequest: Decodable, Sendable {
    public let width: Int
    public let height: Int
    public let copies: Int
    public let density: Int
    public let pages: [DotPage]

    /// Decodes and checks a bridge payload against the printer's limits.
    public static func decode(_ object: Any) throws -> NiimbotJobRequest {
        guard let data = try? jsonData(object) else { throw NiimbotError.invalidImage }
        return try decode(json: data)
    }

    public static func decode(json data: Data) throws -> NiimbotJobRequest {
        let job: NiimbotJobRequest
        do { job = try decodeJSON(NiimbotJobRequest.self, data) } catch { throw NiimbotError.invalidImage }
        guard (1...NiimbotPage.maximumWidth).contains(job.width), (1...NiimbotPage.maximumHeight).contains(job.height),
              (1...NiimbotPage.maximumCopies).contains(job.copies), (1...5).contains(job.density),
              (1...NiimbotPage.maximumPages).contains(job.pages.count)
        else { throw NiimbotError.invalidImage }
        // The layout keeps ink inside the usable width (`fitsNiimbotStock`). Refuse rather than
        // crop a QR that would not.
        do { for page in job.pages { try page.validate(width: job.width, height: job.height) } }
        catch { throw NiimbotError.invalidImage }
        return job
    }

    /// Every page rendered before the printer is touched, so a bad page fails the job before
    /// anything can print. A page is about 42 KB, so a full job stays under 2 MB.
    public func rasterize() throws -> [NiimbotPage] {
        try pages.map { page in
            try Task.checkCancellation()
            let raster = try MonoRaster.render(page, width: width, height: height)
            return try NiimbotPage(raster: raster)
        }
    }
}

extension NiimbotPage {
    public init(raster: MonoRaster) throws {
        try self.init(width: raster.width, height: raster.height, bitmap: raster.bits)
    }
}
