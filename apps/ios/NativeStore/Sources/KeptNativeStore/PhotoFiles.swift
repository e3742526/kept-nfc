import CryptoKit
import Foundation

/// Owns only temporary selections and regenerable images. The outbox owns durable originals.
public actor PhotoFiles {
    public struct Asset: Sendable {
        public let id: UUID
        public let name: String
        public let size: Int
        public let mime: String
        public let info: PhotoProcessor.Info?
    }

    private struct Source {
        let scope: String
        let asset: Asset
        let url: URL
        var readers = 0
        var released = false
    }

    private struct Preview: Hashable, Sendable {
        let asset: UUID
        let edge: Int
    }

    private enum Export {
        case preview(Preview)
        case cover(URL)
    }

    private struct Render {
        let id: UUID
        let task: Task<URL, Error>
        var users: Set<UUID>
    }

    private struct CoverLocation: Hashable {
        let scope: String
        let place: UUID
    }

    private let root: URL
    private let fs = FileManager.default
    private let diskLimit: Int
    private var sources: [UUID: Source] = [:]
    private var exports: [UUID: (scope: String, image: Export)] = [:]
    private var rendering: [Preview: Render] = [:]
    private var prepared = false
    private var launchPrepared = false
    private var coverDownloads: [CoverLocation: UUID] = [:]

    public init(root: URL, diskLimit: Int = 32 * 1024 * 1024) {
        self.root = root
        self.diskLimit = diskLimit
    }

    private var intake: URL { root.appendingPathComponent("intake", isDirectory: true) }
    private var cache: URL { root.appendingPathComponent("derivatives-v\(PhotoProcessor.version)", isDirectory: true) }

    public func prepare() throws {
        guard !prepared else { return }
        try directory(root)
        try? fs.removeItem(at: intake)
        for path in try fs.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            where path.lastPathComponent.hasPrefix("derivatives-v") && path.lastPathComponent != cache.lastPathComponent {
            try? fs.removeItem(at: path)
        }
        try directory(intake)
        try directory(cache)
        for path in try fs.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil)
            where path.pathExtension == "partial" || path.lastPathComponent.hasPrefix("preview-") {
            try? fs.removeItem(at: path)
        }
        try trim()
        prepared = true
    }

    public func importTarget() throws -> URL {
        try prepare()
        return intake.appendingPathComponent(UUID().uuidString)
    }

    public func register(_ url: URL, scope: String, name: String, mime: String) throws -> Asset {
        guard url.deletingLastPathComponent().path == intake.path,
              let id = UUID(uuidString: url.lastPathComponent), sources[id] == nil
        else { throw OutboxError.invalid }
        defer { if sources[id] == nil { try? fs.removeItem(at: url) } }
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, (1...PhotoProcessor.maxOriginalBytes).contains(size),
              mime.hasPrefix("image/"), sources.count < 40,
              sources.values.reduce(size, { $0 + $1.asset.size }) <= 500 * 1024 * 1024
        else { throw OutboxError.invalid }
        do { try protect(url) } catch { throw mapStorageError(error) }
        let info = PhotoProcessor.info(url)
        let asset = Asset(id: id, name: String(name.prefix(120)), size: size, mime: info?.mime ?? mime, info: info)
        sources[id] = Source(scope: scope, asset: asset, url: url)
        return asset
    }

    public func withSource<T: Sendable>(
        _ id: UUID, scope: String, _ operation: @Sendable (URL, Asset) async throws -> T
    ) async throws -> T {
        guard let source = sources[id], source.scope == scope, !source.released else {
            throw OutboxError.missing
        }
        sources[id]?.readers += 1
        defer {
            sources[id]?.readers -= 1
            removeReleased(id)
        }
        return try await operation(source.url, source.asset)
    }

    public func release(_ id: UUID, scope: String) {
        guard sources[id]?.scope == scope else { return }
        sources[id]?.released = true
        let tokens = exports.compactMap { token, entry in
            if case .preview(let preview) = entry.image, preview.asset == id { return token }
            return nil as UUID?
        }
        for token in tokens { exports.removeValue(forKey: token) }
        for (preview, job) in rendering where preview.asset == id { job.task.cancel() }
        removeReleased(id)
    }

    private func removeReleased(_ id: UUID) {
        guard let source = sources[id], source.released, source.readers == 0 else { return }
        sources.removeValue(forKey: id)
        try? fs.removeItem(at: source.url)
        for edge in [256, 512] {
            try? fs.removeItem(at: previewPath(Preview(asset: id, edge: edge)))
        }
    }

    public func previewToken(_ id: UUID, scope: String, pixels: Int) throws -> UUID {
        guard let source = sources[id], source.scope == scope, !source.released,
              source.asset.info != nil else { throw OutboxError.missing }
        let preview = Preview(asset: id, edge: pixels <= 256 ? 256 : 512)
        if let token = exports.first(where: {
            if case .preview(let existing) = $0.value.image { return existing == preview }
            return false
        })?.key { return token }
        return try export(.preview(preview), scope: scope)
    }

    private func export(_ image: Export, scope: String) throws -> UUID {
        guard exports.count < 256 else { throw OutboxError.storage }
        let token = UUID()
        exports[token] = (scope, image)
        return token
    }

    public func read(_ token: UUID, scope: String) async throws -> (Data, String) {
        guard let entry = exports[token], entry.scope == scope else { throw OutboxError.missing }
        let path: URL
        switch entry.image {
        case .preview(let preview): path = try await render(preview, scope: scope)
        case .cover(let url): path = url
        }
        try Task.checkCancellation()
        guard exports[token]?.scope == scope else { throw OutboxError.missing }
        let data = try Data(contentsOf: path)
        try? fs.setAttributes([.modificationDate: Date()], ofItemAtPath: path.path)
        let png = data.starts(with: [0x89, 0x50, 0x4e, 0x47])
        guard png || data.starts(with: [0xff, 0xd8, 0xff]) else { throw OutboxError.invalid }
        return (data, png ? "image/png" : "image/jpeg")
    }

    private func previewPath(_ preview: Preview) -> URL {
        cache.appendingPathComponent("preview-\(preview.asset.uuidString)-\(preview.edge)")
    }

    private func render(_ preview: Preview, scope: String) async throws -> URL {
        let path = previewPath(preview)
        if fs.fileExists(atPath: path.path) { return path }
        let user = UUID()
        let task: Task<URL, Error>
        if let job = rendering[preview] {
            if job.task.isCancelled {
                _ = try? await job.task.value
                try Task.checkCancellation()
                return try await render(preview, scope: scope)
            }
            task = job.task
            rendering[preview]?.users.insert(user)
        } else {
            let partial = cache.appendingPathComponent(UUID().uuidString + ".partial")
            let id = UUID()
            task = Task {
                defer {
                    if rendering[preview]?.id == id { rendering.removeValue(forKey: preview) }
                    try? fs.removeItem(at: partial)
                }
                try await withSource(preview.asset, scope: scope) { url, _ in
                    try await PhotoWork.shared.run {
                        _ = try PhotoProcessor.render(url, to: partial, profile: .preview(preview.edge))
                    }
                }
                return try installPreview(partial, at: path, asset: preview.asset)
            }
            rendering[preview] = Render(id: id, task: task, users: [user])
        }
        defer { stopWaiting(preview, user: user) }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            Task { await self.stopWaiting(preview, user: user) }
        }
    }

    private func installPreview(_ partial: URL, at path: URL, asset: UUID) throws -> URL {
        defer { try? fs.removeItem(at: partial) }
        try Task.checkCancellation()
        guard sources[asset]?.released == false else { throw OutboxError.missing }
        guard let bytes = try partial.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              bytes <= diskLimit else { throw OutboxError.storageFull }
        try protect(partial)
        try fs.moveItem(at: partial, to: path)
        try trim(keeping: path)
        return path
    }

    private func stopWaiting(_ preview: Preview, user: UUID) {
        guard var job = rendering[preview], job.users.remove(user) != nil else { return }
        if job.users.isEmpty { job.task.cancel() }
        rendering[preview] = job
    }

    private func coverPath(scope: String, place: UUID, version: String) -> URL {
        cache.appendingPathComponent("cover-\(digest(scope))-\(place.uuidString)-\(digest(version))")
    }

    public func coverToken(scope: String, place: UUID, version: String, data: Data? = nil) throws -> UUID? {
        try prepare()
        let path = coverPath(scope: scope, place: place, version: version)
        if let data {
            guard data.count <= min(diskLimit, 40 * 1024), data.starts(with: [0xff, 0xd8, 0xff])
            else { throw OutboxError.invalid }
            let partial = cache.appendingPathComponent(UUID().uuidString + ".partial")
            defer { try? fs.removeItem(at: partial) }
            try data.write(to: partial)
            try protect(partial)
            if !fs.fileExists(atPath: path.path) { try fs.moveItem(at: partial, to: path) }
            // The WebView may still reference the previous version while a refresh is pending.
            try trim(keeping: path)
        }
        guard fs.fileExists(atPath: path.path) else { return nil }
        try? fs.setAttributes([.modificationDate: Date()], ofItemAtPath: path.path)
        if let token = exports.first(where: {
            if case .cover(let existing) = $0.value.image { return existing.lastPathComponent == path.lastPathComponent }
            return false
        })?.key { return token }
        return try export(.cover(path), scope: scope)
    }

    public func fetchCoverToken(
        scope: String, place: UUID, version: String, download: @Sendable () async throws -> Data
    ) async throws -> UUID? {
        let location = CoverLocation(scope: scope, place: place)
        let request = UUID()
        coverDownloads[location] = request
        defer { if coverDownloads[location] == request { coverDownloads[location] = nil } }
        if let cached = try coverToken(scope: scope, place: place, version: version) { return cached }
        let data = try await download()
        guard coverDownloads[location] == request else { throw OutboxError.missing }
        return try coverToken(scope: scope, place: place, version: version, data: data)
    }

    public func forgetCover(scope: String, place: UUID) throws {
        coverDownloads[CoverLocation(scope: scope, place: place)] = nil
        try prepare()
        try removeCovers(prefix: "cover-\(digest(scope))-\(place.uuidString)-")
    }

    public func prepareForLaunch(scope: String?) throws {
        guard !launchPrepared else { return }
        try prepare()
        let prefix = scope.map { "cover-" + digest($0) + "-" }
        for path in try fs.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil)
            where path.lastPathComponent.hasPrefix("cover-") &&
                    (prefix.map { !path.lastPathComponent.hasPrefix($0) } ?? true) {
            try? fs.removeItem(at: path)
        }
        launchPrepared = true
    }

    public func clear(scope: String) throws {
        coverDownloads = coverDownloads.filter { $0.key.scope != scope }
        for (id, source) in sources where source.scope == scope { release(id, scope: scope) }
        exports = exports.filter { $0.value.scope != scope }
        try prepare()
        try removeCovers(prefix: "cover-\(digest(scope))-")
    }

    private func removeCovers(prefix: String) throws {
        for path in try fs.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil)
            where path.lastPathComponent.hasPrefix(prefix) {
            try fs.removeItem(at: path)
        }
        exports = exports.filter { _, entry in
            if case .cover(let path) = entry.image {
                return !path.lastPathComponent.hasPrefix(prefix)
            }
            return true
        }
    }

    private func trim(keeping: URL? = nil) throws {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let entries = try fs.contentsOfDirectory(at: cache, includingPropertiesForKeys: Array(keys))
            .filter { $0.pathExtension != "partial" }
            .map { url in (url, try url.resourceValues(forKeys: keys)) }
            .sorted { ($0.1.contentModificationDate ?? .distantPast) < ($1.1.contentModificationDate ?? .distantPast) }
        var bytes = entries.reduce(0) { $0 + ($1.1.fileSize ?? 0) }
        var covers = entries.filter { $0.0.lastPathComponent.hasPrefix("cover-") }.count
        for (url, values) in entries where url.lastPathComponent != keeping?.lastPathComponent {
            let cover = url.lastPathComponent.hasPrefix("cover-")
            if bytes > diskLimit || (cover && covers > 20) {
                try fs.removeItem(at: url)
                bytes -= values.fileSize ?? 0
                if cover {
                    covers -= 1
                    exports = exports.filter {
                        if case .cover(let path) = $0.value.image { return path.lastPathComponent != url.lastPathComponent }
                        return true
                    }
                }
            }
        }
    }

    private func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func directory(_ url: URL) throws {
        try fs.createDirectory(at: url, withIntermediateDirectories: true)
        try protect(url)
        var url = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }

    private func protect(_ url: URL) throws {
        #if os(iOS)
        try fs.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        #endif
    }
}
