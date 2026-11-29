import Capacitor
import Foundation
import KeptNativeStore
import OSLog
import PhotosUI
import UniformTypeIdentifiers
import Vision
import WebKit

enum KeptPhotos {
    static let scheme = "kept-image"
    static let files = PhotoFiles(root: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("KeptImages", isDirectory: true))
    static let profile = OSLog(subsystem: "info.keptinventory.nfc", category: "Images")

    static func src(_ token: UUID) -> String { "\(scheme)://preview/\(token.uuidString.lowercased())" }

    static func id(_ value: String?) throws -> UUID {
        guard let value, let id = UUID(uuidString: value) else { throw OutboxError.invalid }
        return id
    }

    static func jpeg<T: Sendable>(
        _ source: URL, interactive: Bool = true, _ use: (URL, Int) async throws -> T
    ) async throws -> T {
        let path = try await files.importTarget()
        defer { try? FileManager.default.removeItem(at: path) }
        let size = try await PhotoWork.shared.run(interactive: interactive) {
            let state = OSSignpostID(log: profile)
            os_signpost(.begin, log: profile, name: "Prepare JPEG", signpostID: state)
            defer { os_signpost(.end, log: profile, name: "Prepare JPEG", signpostID: state) }
            _ = try PhotoProcessor.render(source, to: path, profile: .inference)
            guard let size = try path.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                  (1...PhotoProcessor.maxJPEGBytes).contains(size) else { throw OutboxError.invalid }
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: path.path)
            return size
        }
        try Task.checkCancellation()
        return try await use(path, size)
    }
}

/// The scheme serves only registered renditions, after checking the live Keychain scope.
final class KeptPhotoScheme: NSObject, WKURLSchemeHandler {
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        let request = urlSchemeTask.request
        guard let url = request.url, url.scheme == KeptPhotos.scheme, url.host == "preview",
              tasks.count < 64, request.httpMethod == "GET", url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil,
              url.pathComponents.count == 2, let token = UUID(uuidString: url.lastPathComponent),
              let connection = try? KeptKeychain.read()
        else {
            urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
            return
        }
        let id = ObjectIdentifier(urlSchemeTask)
        tasks[id] = Task { @MainActor [weak self] in
            do {
                let (data, mime) = try await KeptPhotos.files.read(token, scope: connection.id)
                guard self?.tasks.removeValue(forKey: id) != nil else { return }
                guard (try? KeptKeychain.read()) == connection else {
                    urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
                    return
                }
                let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                    "Content-Type": mime, "Content-Length": String(data.count), "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox"
                ])!
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didReceive(data)
                urlSchemeTask.didFinish()
            } catch {
                guard self?.tasks.removeValue(forKey: id) != nil else { return }
                urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.cancel()
    }
}

@MainActor
final class KeptPhotoPicker: NSObject, PHPickerViewControllerDelegate,
    UIImagePickerControllerDelegate, UIDocumentPickerDelegate, UINavigationControllerDelegate,
    UIPopoverPresentationControllerDelegate {
    private var completion: CheckedContinuation<[Selection], Never>?
    private var sourceCompletion: CheckedContinuation<Bool?, Never>?
    private var controller: UIViewController?

    enum Selection {
        case library(NSItemProvider)
        case document(URL)
        case camera(UIImage, URL?)
    }

    private func checkPresenter(_ presenter: UIViewController) throws {
        guard presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed, presenter.transitionCoordinator == nil,
              UIApplication.shared.applicationState != .background
        else { throw KeptNativeError.previewUnavailable }
        guard controller == nil, presenter.presentedViewController == nil else { throw KeptNativeError.busy }
    }

    func pick(from presenter: UIViewController, limit: Int, camera: Bool, documents: Bool = false) async throws -> [Selection] {
        try checkPresenter(presenter)
        if camera {
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { throw KeptNativeError.invalidRequest }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.cameraDevice = .rear
            picker.mediaTypes = [UTType.image.identifier]
            picker.allowsEditing = false
            picker.delegate = self
            controller = picker
        } else if documents {
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: true)
            picker.delegate = self
            picker.allowsMultipleSelection = limit > 1
            controller = picker
        } else {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.preferredAssetRepresentationMode = .current
            config.selection = .ordered
            config.selectionLimit = limit
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            controller = picker
        }
        guard let controller else { throw KeptNativeError.invalidRequest }
        controller.modalPresentationStyle = .fullScreen
        return await withCheckedContinuation {
            completion = $0
            presenter.present(controller, animated: true)
        }
    }

    func source(from presenter: UIViewController, labels: [String: String]) async throws -> Bool? {
        try checkPresenter(presenter)
        guard let photos = labels["photos"], let files = labels["files"], let cancel = labels["cancel"],
              [photos, files, cancel].allSatisfy({ !$0.isEmpty && $0.utf8.count <= 240 })
        else { throw OutboxError.invalid }
        let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: photos, style: .default) { [weak self, weak sheet] _ in
            self?.finishSource(sheet, selection: false)
        })
        sheet.addAction(UIAlertAction(title: files, style: .default) { [weak self, weak sheet] _ in
            self?.finishSource(sheet, selection: true)
        })
        sheet.addAction(UIAlertAction(title: cancel, style: .cancel) { [weak self, weak sheet] _ in
            self?.finishSource(sheet, selection: nil)
        })
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
            popover.delegate = self
        }
        sheet.presentationController?.delegate = self
        controller = sheet
        defer { controller = nil }
        let selection: Bool? = await withCheckedContinuation { done in
            sourceCompletion = done
            presenter.present(sheet, animated: true)
        }
        guard let selection else { return nil }
        // UIKit owns action-sheet dismissal. Wait for the transition before presenting a picker.
        let deadline = ProcessInfo.processInfo.systemUptime + 2
        while presenter.presentedViewController === sheet || sheet.isBeingDismissed {
            guard ProcessInfo.processInfo.systemUptime < deadline else { throw KeptNativeError.previewUnavailable }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        return selection
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finishSource(presentationController.presentedViewController, selection: nil)
    }

    private func finishSource(_ sheet: UIViewController?, selection: Bool?) {
        guard let sheet, controller === sheet, let sourceCompletion else { return }
        self.sourceCompletion = nil
        sourceCompletion.resume(returning: selection)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(urls.map(Selection.document))
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish([]) }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        finish(results.map { .library($0.itemProvider) })
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish([]) }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard let image = info[.originalImage] as? UIImage else { finish([]); return }
        finish([.camera(image, info[.imageURL] as? URL)])
    }

    private func finish(_ result: [Selection]) {
        guard let completion else { return }
        self.completion = nil
        let presenter = controller
        controller = nil
        presenter?.dismiss(animated: true) { completion.resume(returning: result) }
        if presenter == nil { completion.resume(returning: result) }
    }

    static func copy(_ selection: Selection, to target: URL) async throws -> (String, String) {
        switch selection {
        case .library(let provider):
            let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
            let concrete = Set(["image/jpeg", "image/png", "image/heic", "image/heif", "image/webp", "image/avif", "image/gif"])
            guard let type = types.first(where: { concrete.contains($0.preferredMIMEType ?? "") })
                    ?? types.first(where: { $0.conforms(to: .image) }),
                  let mime = type.preferredMIMEType ?? (type == .image ? "image/unknown" : nil)
            else { throw OutboxError.invalid }
            let name = provider.suggestedName ?? "Photo"
            let filename = (name as NSString).pathExtension.isEmpty && type.preferredFilenameExtension != nil
                ? name + "." + (type.preferredFilenameExtension ?? "") : name
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, error in
                    do {
                        guard let source else { throw error ?? OutboxError.invalid }
                        try copyFile(source, to: target)
                        done.resume()
                    } catch { done.resume(throwing: mapStorageError(error)) }
                }
            }
            return (filename, mime)
        case .document(let url):
            return try await PhotoWork.shared.run {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "image/unknown"
                try copyFile(url, to: target)
                return (url.lastPathComponent, mime)
            }
        case .camera(let image, let source):
            return try await PhotoWork.shared.run {
                if let source, let info = PhotoProcessor.info(source) {
                    try copyFile(source, to: target)
                    return (source.lastPathComponent, info.mime)
                }
                guard let data = image.jpegData(compressionQuality: 0.95),
                      (1...PhotoProcessor.maxOriginalBytes).contains(data.count)
                else { throw OutboxError.invalid }
                do { try data.write(to: target, options: .completeFileProtection) }
                catch { throw mapStorageError(error) }
                return ("Photo.jpg", "image/jpeg")
            }
        }
    }

    nonisolated private static func copyFile(_ source: URL, to target: URL) throws {
        let values = try source.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true, let size = values.fileSize,
              (1...PhotoProcessor.maxOriginalBytes).contains(size) else { throw OutboxError.invalid }
        do {
            try FileManager.default.copyItem(at: source, to: target)
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
        } catch { throw mapStorageError(error) }
    }
}

extension KeptBridge {
    @objc func imageCapabilities(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            call.resolve([
                "library": true,
                "camera": UserDefaults.standard.bool(forKey: "KeptNativeCameraProfile")
                    && UIImagePickerController.isSourceTypeAvailable(.camera)
            ])
        }
    }

    @objc func pickImages(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let controller = self.bridge?.viewController,
                  let limit = call.getInt("limit"), (1...20).contains(limit)
            else { throw OutboxError.invalid }
            guard !self.selectingPhotos else { throw KeptNativeError.busy }
            self.selectingPhotos = true
            defer { self.selectingPhotos = false }
            let camera = call.getBool("camera") == true
            var documents = false
            if !camera, let sources = call.getObject("sources") as? [String: String] {
                guard let selected = try await self.photoPicker.source(from: controller, labels: sources) else {
                    call.resolve(["assets": []])
                    return
                }
                documents = selected
            }
            guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
            let selections = try await self.photoPicker.pick(from: controller, limit: limit, camera: camera, documents: documents)
            guard selections.count <= limit else { throw OutboxError.invalid }
            var assets: [PhotoFiles.Asset] = []
            do {
                for selection in selections {
                    guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                    let target = try await KeptPhotos.files.importTarget()
                    do {
                        let (name, mime) = try await KeptPhotoPicker.copy(selection, to: target)
                        guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                        assets.append(try await KeptPhotos.files.register(target, scope: connection.id, name: name, mime: mime))
                    } catch {
                        try? FileManager.default.removeItem(at: target)
                        throw error
                    }
                }
                guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                call.resolve(["assets": assets.map { asset -> JSObject in
                    var descriptor: JSObject = [
                        "assetId": asset.id.uuidString.lowercased(), "name": asset.name,
                        "size": asset.size, "type": asset.mime
                    ]
                    if let info = asset.info { descriptor["width"] = info.width; descriptor["height"] = info.height }
                    return descriptor
                }])
            } catch {
                for asset in assets { await KeptPhotos.files.release(asset.id, scope: connection.id) }
                throw error
            }
        }
    }

    @objc func imageFile(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let id = try KeptPhotos.id(call.getString("assetId"))
            switch call.getString("action") {
            case "release":
                await KeptPhotos.files.release(id, scope: connection.id)
                call.resolve()
            case "preview":
                let token = try await KeptPhotos.files.previewToken(id, scope: connection.id, pixels: call.getInt("pixels") ?? 256)
                guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                call.resolve(["url": KeptPhotos.src(token)])
            case "productCodes":
                let codes = try await KeptPhotos.files.withSource(id, scope: connection.id) { path, _ in
                    try await PhotoWork.shared.run {
                        let image = try PhotoProcessor.image(path, profile: .inference)
                        let request = VNDetectBarcodesRequest()
                        let formats: [VNBarcodeSymbology: String] = [
                            .ean8: "ean_8", .ean13: "ean_13", .upce: "upc_e", .itf14: "itf",
                            .code128: "code_128", .gs1DataBar: "databar",
                            .gs1DataBarExpanded: "databar_expanded", .gs1DataBarLimited: "databar_limited"
                        ]
                        request.symbologies = Array(formats.keys)
                        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
                        return (request.results ?? []).prefix(32).compactMap { result -> [String: String]? in
                            guard let text = result.payloadStringValue, let format = formats[result.symbology] else { return nil }
                            return ["text": text, "format": format]
                        }
                    }
                }
                guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                call.resolve(["codes": codes])
            case "hash":
                let hash = try await KeptPhotos.files.withSource(id, scope: connection.id) { path, _ in
                    try await PhotoWork.shared.run { try PhotoProcessor.sha256(path) }
                }
                guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                call.resolve(["hash": hash])
            case "stage":
                let draft = try KeptPhotos.id(call.getString("id")).uuidString.lowercased()
                let file = try KeptPhotos.id(call.getString("file")).uuidString.lowercased()
                let cap = call.getBool("cover") == true
                let result = try await KeptPhotos.files.withSource(id, scope: connection.id) { path, asset in
                    var selected = path
                    var mime = asset.mime
                    defer { if selected != path { try? FileManager.default.removeItem(at: selected) } }
                    if cap, let info = asset.info, max(info.width, info.height) > 4096 {
                        selected = try await KeptPhotos.files.importTarget()
                        let target = selected
                        mime = try await PhotoWork.shared.run {
                            try PhotoProcessor.render(path, to: target, profile: .uploadCover)
                        }
                    }
                    guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                    let stage = selected
                    let bytes = try await self.store.use { try $0.stageFile(context: connection.id, draft: draft, file: file, from: stage) }
                    return (mime, bytes)
                }
                guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
                call.resolve(["mime": result.0, "bytes": result.1])
            default: throw OutboxError.invalid
            }
        }
    }

    @objc func photoCover(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let place = try KeptPhotos.id(call.getString("place"))
            if call.getBool("forget") == true {
                try await KeptPhotos.files.forgetCover(scope: connection.id, place: place)
                call.resolve()
                return
            }
            let file = try KeptPhotos.id(call.getString("file")).uuidString.lowercased()
            guard let version = call.getString("version"), version.utf8.count <= 180 else { throw OutboxError.invalid }
            let key = file + ":" + version
            let token: UUID?
            if call.getBool("fetch") == true {
                token = try await KeptPhotos.files.fetchCoverToken(scope: connection.id, place: place, version: key) {
                    var request = try KeptHTTP.request(connection.origin, path: "/api/v1/files/\(file)/url",
                                                       method: "POST", connection: connection)
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    request.httpBody = Data(#"{"variant":"thumb"}"#.utf8)
                    let (body, response) = try await KeptHTTP.send(request)
                    struct Link: Decodable { let url: String }
                    guard response.statusCode == 200,
                          let link = try? JSONDecoder().decode(Link.self, from: body)
                    else { throw OutboxError.missing }
                    let url = try KeptHTTP.mediaURL(link.url, from: connection.origin)
                    let bytes = try await Self.smallThumbnail(url)
                    guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                    return bytes
                }
            } else {
                token = try await KeptPhotos.files.coverToken(scope: connection.id, place: place, version: key)
            }
            guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
            call.resolve(token.map { ["url": KeptPhotos.src($0)] } ?? [:])
        }
    }

    nonisolated static func smallThumbnail(_ url: URL) async throws -> Data {
        let (bytes, response) = try await KeptHTTP.stream(URLRequest(url: url))
        let limit = 40 * 1024
        guard response.statusCode == 200, response.expectedContentLength <= Int64(limit)
        else { throw OutboxError.invalid }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw OutboxError.invalid }
            data.append(byte)
        }
        return data
    }
}
