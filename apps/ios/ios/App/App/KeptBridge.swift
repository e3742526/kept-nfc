import AuthenticationServices
import Capacitor
import CoreImage
import CryptoKit
import Foundation
import ImageIO
import KeptNativeStore
import OSLog
import QuickLook
import Security
import UIKit
import UniformTypeIdentifiers
import WebKit

// Only the label PDF bytes and their protected temporary file are produced here. Presentation stays on
// the main actor.
private enum KeptLabelPDF {
    struct Label: Sendable {
        let code: String
        let name: String
        let url: String
    }

    // CIContext is thread-safe; each QR gets its own mutable filter.
    private static let qrContext = CIContext()

    static func identifier(_ supplied: String?, reference: String) -> String {
        if let supplied, supplied.range(of: "^[A-Z]{3}-[0-9A-Z]{4}-[0-9]{4}$", options: .regularExpression) != nil {
            return supplied
        }
        return String(reference.prefix(13))
    }

    private static func codeFont(_ code: NSString, size: CGFloat, width: CGFloat,
                                 weight: UIFont.Weight) -> UIFont {
        let font = UIFont.monospacedSystemFont(ofSize: size, weight: weight)
        let measured = ceil(code.size(withAttributes: [.font: font]).width)
        return measured > width && width > 1 ? font.withSize(font.pointSize * (width - 1) / measured) : font
    }

    private static func qrImage(_ url: String) throws -> CGImage {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { throw KeptNativeError.invalidRequest }
        filter.setValue(Data(url.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let symbol = filter.outputImage,
              let image = qrContext.createCGImage(symbol, from: symbol.extent)
        else { throw KeptNativeError.invalidRequest }
        return image
    }

    static func single(_ label: Label, page: CGRect) throws -> Data {
        let codeImage = try qrImage(label.url)
        let (name, code) = (label.name, label.code)
        // Use the short side for the QR on compact rolls, with the name beside it
        // and the full label code across the bottom.
        // Every size leaves four clear modules around the symbol.
        let compact = page.height < 100 && page.width >= page.height * 1.5
        let qrHeight = page.height - (compact ? 14 : 28)
        let qrSide = min(qrHeight, compact ? page.width / 2 : page.width)
        let fit = qrSide / CGFloat(codeImage.width + 8)
        let module = fit >= 1 ? floor(fit) : fit
        let width = CGFloat(codeImage.width) * module
        let symbol = CGRect(
            x: ((compact ? qrSide : page.width) - width) / 2,
            y: compact ? (qrHeight - width) / 2 : 4 * module,
            width: width, height: width
        )
        return UIGraphicsPDFRenderer(bounds: page).pdfData { context in
            context.beginPage()
            UIColor.white.setFill()
            context.fill(page)
            let cg = context.cgContext
            cg.interpolationQuality = .none
            UIImage(cgImage: codeImage).draw(in: symbol)
            let paragraph = NSMutableParagraphStyle()
            paragraph.alignment = .center
            paragraph.lineBreakMode = .byTruncatingTail
            let x = compact ? qrSide + 2 : 12
            let textWidth = page.width - x - (compact ? 4 : 12)
            let y = compact ? (qrHeight - 14) / 2 : symbol.maxY + 4 * module
            (String(name.prefix(200)) as NSString).draw(in: CGRect(x: x, y: y, width: textWidth, height: 14),
                withAttributes: [.font: UIFont.systemFont(ofSize: 10, weight: .semibold),
                                 .paragraphStyle: paragraph, .foregroundColor: UIColor.black])
            let codeString = code as NSString
            let codeWidth = compact ? page.width - 8 : textWidth
            let fittedFont = codeFont(codeString, size: 9, width: codeWidth, weight: .regular)
            codeString.draw(in: CGRect(x: compact ? 4 : x, y: compact ? qrHeight : y + 13,
                width: codeWidth, height: 12), withAttributes: [.font: fittedFont,
                .paragraphStyle: paragraph, .foregroundColor: UIColor.black])
        }
    }

    static func sheet(_ entries: [Label], columns: Int, rows: Int) throws -> Data {
        let labels = try entries.map { entry in
            (code: entry.code, name: entry.name, image: try qrImage(entry.url))
        }
        // US Letter with a half-inch margin on each edge, matching the server's writable stock.
        let page = CGRect(x: 0, y: 0, width: 612, height: 792)
        let margin: CGFloat = 36
        let width = (page.width - 2 * margin) / CGFloat(columns)
        let height = (page.height - 2 * margin) / CGFloat(rows)
        return UIGraphicsPDFRenderer(bounds: page).pdfData { context in
            context.beginPage()
            let cg = context.cgContext
            cg.setFillColor(UIColor.white.cgColor)
            cg.fill(page)
            cg.interpolationQuality = .none
            let textStyle = NSMutableParagraphStyle()
            textStyle.lineBreakMode = .byTruncatingTail

            for (index, label) in labels.enumerated() {
                let x = margin + CGFloat(index % columns) * width
                let y = margin + CGFloat(index / columns) * height
                let frame = CGRect(x: x, y: y, width: width, height: height)
                cg.setStrokeColor(UIColor.lightGray.cgColor)
                cg.setLineWidth(0.5)
                cg.stroke(frame)

                let targetWidth = min(height - 8, width * 0.48)
                let module = max(1, floor(targetWidth / CGFloat(label.image.width + 8)))
                let qrWidth = CGFloat(label.image.width) * module
                let symbolFrame = CGRect(x: x + 4 + 4 * module, y: y + floor((height - qrWidth) / 2),
                                         width: qrWidth, height: qrWidth)
                UIImage(cgImage: label.image).draw(in: symbolFrame)

                let textX = symbolFrame.maxX + 4 * module + 4
                let textWidth = frame.maxX - textX - 9
                let code = label.code as NSString
                code.draw(in: CGRect(x: textX, y: y + 11, width: textWidth, height: 17),
                    withAttributes: [.font: codeFont(code, size: 11, width: textWidth, weight: .semibold),
                                     .paragraphStyle: textStyle, .foregroundColor: UIColor.black])
                (label.name as NSString).draw(in: CGRect(x: textX, y: y + 30, width: textWidth, height: 16),
                    withAttributes: [.font: UIFont.systemFont(ofSize: 10),
                                     .paragraphStyle: textStyle, .foregroundColor: UIColor.black])
                for mark in [0.65, 0.84] {
                    let lineY = y + height * mark
                    cg.move(to: CGPoint(x: textX, y: lineY))
                    cg.addLine(to: CGPoint(x: frame.maxX - 9, y: lineY))
                    cg.strokePath()
                }
            }
        }
    }

    static func write(_ data: Data, filename: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("kept-label-\(UUID())", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete])
        let file = folder.appendingPathComponent(filename)
        do {
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            return file
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }
}

final class KeptViewController: CAPBridgeViewController {
    override func webViewConfiguration(for configuration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: configuration)
        config.setURLSchemeHandler(KeptPhotoScheme(), forURLScheme: KeptPhotos.scheme)
        return config
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KeptBridge())
    }
}

struct KeptConnection: Codable, Equatable {
    let origin: URL
    let account: String
    let epoch: String
    let cookie: String
    let appleUser: String?

    var id: String {
        [origin.absoluteString, account, epoch].joined(separator: "|")
    }

    var view: JSObject {
        ["id": id, "origin": origin.absoluteString, "account": account, "epoch": epoch]
    }
}

enum KeptNativeError: LocalizedError {
    case invalidServer, missingSession, invalidRequest, signInFailed
    case appleAuthorizationFailed, appleSignInUnsupported
    case busy, keychain, storage, previewUnavailable, invalidVisualPhoto

    var errorDescription: String? {
        switch self {
        case .invalidServer: return "Enter this SheepKeep server’s HTTPS address."
        case .missingSession: return "Sign in to this SheepKeep account again."
        case .invalidRequest: return "The app could not prepare this SheepKeep request."
        case .signInFailed: return "SheepKeep could not finish connecting this iPhone. Sign in again."
        case .appleAuthorizationFailed: return "Could not sign in with Apple."
        case .appleSignInUnsupported: return "Update this SheepKeep server to sign in with Apple."
        case .busy: return "Finish the current sign-in and try again."
        case .keychain: return "The iPhone could not save or read the session in Keychain."
        case .storage: return "SheepKeep could not save on this iPhone. Check available storage and try again."
        case .previewUnavailable: return "SheepKeep could not open this preview. Close any open sheet and try again."
        case .invalidVisualPhoto: return "Choose a readable photo for visual search."
        }
    }
}

enum KeptLinks {
    static let notification = Notification.Name("KeptLinkAvailable")
    static var pending: URL?

    static func accept(_ url: URL) {
        guard url.scheme == "https" else { return }
        pending = url
        NotificationCenter.default.post(name: notification, object: nil)
    }

    static func take() -> URL? {
        defer { pending = nil }
        return pending
    }
}

/// The origins a label of this server may carry: its own, and the label address it names
/// (`GET /api/v1/labels/address`, KEPT_LABEL_URL on the server) when that is another https origin.
/// Asked once per server while the app runs, and remembered for offline use; a server that can't
/// be asked keeps the last answer, or only its own origin.
enum KeptLabelAddress {
    @MainActor private static var asked: [String: URL?] = [:]

    private static func key(_ origin: URL) -> String { "kept.labelAddress|\(origin.absoluteString)" }

    @MainActor static func origins(for connection: KeptConnection) async -> [URL] {
        let server = connection.origin
        var label: URL?
        if let known = asked[server.absoluteString] {
            label = known
        } else {
            do {
                let answer = try await fetch(connection)
                asked[server.absoluteString] = .some(answer)
                if let answer { UserDefaults.standard.set(answer.absoluteString, forKey: key(server)) }
                else { UserDefaults.standard.removeObject(forKey: key(server)) }
                label = answer
            } catch {
                label = UserDefaults.standard.string(forKey: key(server))
                    .flatMap(NFCLabelValidation.labelOrigin)
            }
        }
        guard let label, label != server else { return [server] }
        return [server, label]
    }

    /// The server's answer: its label address, nil when it has none of its own (the same origin, or
    /// not https). Throws when the server can't be asked.
    private static func fetch(_ connection: KeptConnection) async throws -> URL? {
        var request = try KeptHTTP.request(
            connection.origin, path: "/api/v1/labels/address", method: "GET", connection: connection
        )
        // A scan waits on this: a dead network falls back to the remembered answer soon.
        request.timeoutInterval = 5
        let (data, response) = try await KeptHTTP.send(request)
        guard response.statusCode == 200 else { throw KeptNativeError.invalidRequest }
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let text = object["url"] as? String
        else { return nil }
        return NFCLabelValidation.labelOrigin(text)
    }
}

enum KeptKeychain {
    private static var key: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "info.keptinventory.nfc",
            kSecAttrAccount as String: "kept-session"
        ]
    }

    static func read() throws -> KeptConnection? {
        var query = key
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw KeptNativeError.keychain
        }
        return try JSONDecoder().decode(KeptConnection.self, from: data)
    }

    static func write(_ connection: KeptConnection) throws {
        let data = try JSONEncoder().encode(connection)
        let changes: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(key as CFDictionary, changes as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw KeptNativeError.keychain }
        var item = key
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw KeptNativeError.keychain }
    }

    static func delete() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeptNativeError.keychain
        }
    }
}

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

// Only fixed stages and status codes. Auth inputs, URLs and error descriptions can contain secrets.
enum NativeAuthDiagnostics {
    static let log = Logger(subsystem: "info.keptinventory.nfc", category: "NativeAuth")
}

enum KeptHTTP {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config, delegate: RejectRedirects(), delegateQueue: nil)
    }()

    static func origin(_ input: String) throws -> URL {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host?.lowercased(), !host.isEmpty, !host.hasSuffix("."),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/" else { throw KeptNativeError.invalidServer }
        let scheme = parts.scheme?.lowercased()
        var allowsHTTP = false
        #if DEBUG
        allowsHTTP = scheme == "http" && ["localhost", "127.0.0.1"].contains(host)
        #endif
        guard scheme == "https" || allowsHTTP else { throw KeptNativeError.invalidServer }
        parts.scheme = scheme
        parts.host = host
        parts.path = ""
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        guard let url = parts.url else { throw KeptNativeError.invalidServer }
        return url
    }

    static func request(
        _ origin: URL, path: String, method: String, connection: KeptConnection? = nil
    ) throws -> URLRequest {
        guard path.hasPrefix("/api/v1/"), !path.contains("\\"), !path.contains("#"),
              let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
              url.path.hasPrefix("/api/v1/"), !url.pathComponents.contains(".."),
              ["GET", "POST", "PUT", "PATCH", "DELETE"].contains(method)
        else { throw KeptNativeError.invalidRequest }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("SheepKeep for iPhone", forHTTPHeaderField: "User-Agent")
        if let connection {
            request.setValue(connection.cookie, forHTTPHeaderField: "Cookie")
            if path != "/api/v1/auth/sign-out" {
                request.setValue(connection.account, forHTTPHeaderField: "X-Kept-Native-Account")
                request.setValue(connection.epoch, forHTTPHeaderField: "X-Kept-Native-Epoch")
            }
        }
        return request
    }

    static func send(_ request: URLRequest, original: URL? = nil) async throws -> (Data, HTTPURLResponse) {
        let (data, response): (Data, URLResponse)
        if let original {
            (data, response) = try await session.upload(for: request, fromFile: original)
        } else {
            (data, response) = try await session.data(for: request)
        }
        guard let http = response as? HTTPURLResponse else { throw KeptNativeError.invalidRequest }
        return (data, http)
    }

    static func stream(_ request: URLRequest) async throws -> (URLSession.AsyncBytes, HTTPURLResponse) {
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw KeptNativeError.invalidRequest }
        return (bytes, http)
    }

    static func mediaURL(_ location: String, from origin: URL) throws -> URL {
        guard let url = URL(string: location, relativeTo: origin)?.absoluteURL,
              url.user == nil, url.password == nil
        else { throw KeptNativeError.invalidRequest }
        if url.scheme == "https" { return url }
        #if DEBUG
        if url.scheme == "http", url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
           let host = url.host, ["localhost", "127.0.0.1"].contains(host) { return url }
        #endif
        throw KeptNativeError.invalidRequest
    }

    static func downloadMedia(_ location: String, from origin: URL) async throws -> URL {
        let url = try mediaURL(location, from: origin)
        let (file, response) = try await session.download(from: url)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            try? FileManager.default.removeItem(at: file)
            throw KeptNativeError.invalidRequest
        }
        return file
    }
}

@MainActor
final class NativeSignIn: NSObject, ASWebAuthenticationPresentationContextProviding,
    ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding
{
    private var appleController: ASAuthorizationController?
    private var appleResult: CheckedContinuation<ASAuthorizationAppleIDCredential, Error>?
    private var connecting = false
    private var browser: ASWebAuthenticationSession?
    private weak var window: UIWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }

    func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard controller === appleController else { return }
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
            finishApple(.failure(KeptNativeError.signInFailed))
            return
        }
        finishApple(.success(credential))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard controller === appleController else { return }
        if (error as? ASAuthorizationError)?.code == .canceled {
            finishApple(.failure(error))
        } else {
            // Apple can reject the request before SheepKeep contacts the server, including
            // when the device has no Apple Account and the user closes the system prompt.
            finishApple(.failure(KeptNativeError.appleAuthorizationFailed))
        }
    }

    private func finishApple(_ result: Result<ASAuthorizationAppleIDCredential, Error>) {
        let continuation = appleResult
        appleResult = nil
        appleController = nil
        continuation?.resume(with: result)
    }

    private func authorizeWithApple(nonce: String) async throws -> ASAuthorizationAppleIDCredential {
        try await withCheckedThrowingContinuation { continuation in
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            appleResult = continuation
            appleController = controller
            controller.performRequests()
            NativeAuthDiagnostics.log.notice("Apple authorization started")
        }
    }

    private func waitForBrowserPresentation(in anchor: UIWindow) async throws {
        // The Apple authorization sheet can finish before UIKit reactivates SheepKeep's window.
        for _ in 0..<30 {
            guard let scene = anchor.windowScene else { throw KeptNativeError.signInFailed }
            if scene.activationState == .foregroundActive, anchor.isKeyWindow,
               anchor.rootViewController?.presentedViewController == nil { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        NativeAuthDiagnostics.log.error("SheepKeep window did not reactivate for browser sign-in")
        throw KeptNativeError.signInFailed
    }

    private func showLinkCode(_ code: String, in window: UIWindow) async throws {
        guard let presenter = window.rootViewController else { throw KeptNativeError.signInFailed }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let alert = UIAlertController(
                title: "Apple linking code",
                message: "\(code)\n\nPaste this code on the SheepKeep page to link your Apple Account.",
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
                continuation.resume(throwing: ASWebAuthenticationSessionError(.canceledLogin))
            })
            alert.addAction(UIAlertAction(title: "Copy code and continue", style: .default) { _ in
                UIPasteboard.general.setItems(
                    [[UTType.plainText.identifier: code]],
                    options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
                )
                continuation.resume()
            })
            presenter.present(alert, animated: true)
        }
    }

    private func randomToken() throws -> String {
        var bytes = Data(count: 32)
        let status = bytes.withUnsafeMutableBytes { buffer in
            guard let start = buffer.baseAddress else { return errSecParam }
            return SecRandomCopyBytes(kSecRandomDefault, buffer.count, start)
        }
        guard status == errSecSuccess else { throw KeptNativeError.signInFailed }
        return base64URL(bytes)
    }

    private func base64URL(_ bytes: Data) -> String {
        bytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func extractSessionCookie(from response: HTTPURLResponse, origin: URL) -> String? {
        if let headers = response.allHeaderFields as? [String: String] {
            let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: origin)
            if let chosen = cookies.first(where: { $0.name.contains("session") }) ?? cookies.first {
                return "\(chosen.name)=\(chosen.value)"
            }
        }
        guard let setCookie = response.value(forHTTPHeaderField: "Set-Cookie"),
              let first = setCookie.split(separator: ";", maxSplits: 1).first,
              first.split(separator: "=", maxSplits: 1).count == 2
        else { return nil }
        return String(first)
    }

    func connect(origin: URL, window: UIWindow) async throws -> KeptConnection {
        guard !connecting else { throw KeptNativeError.busy }
        connecting = true
        self.window = window
        defer {
            connecting = false
            browser = nil
        }
        let verifier = try randomToken()
        let state = try randomToken()
        let challenge = base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        let nonceInput = "kept-native-apple-v1\n\(origin.absoluteString)\n\(challenge)"
        let nonce = base64URL(Data(SHA256.hash(data: Data(nonceInput.utf8))))
        let credential = try await authorizeWithApple(nonce: nonce)
        guard let bytes = credential.identityToken,
              let identityToken = String(data: bytes, encoding: .utf8)
        else { throw KeptNativeError.signInFailed }
        NativeAuthDiagnostics.log.notice("Apple credential received")
        var proof = try KeptHTTP.request(origin, path: "/api/v1/native/apple", method: "POST")
        proof.setValue("application/json", forHTTPHeaderField: "Content-Type")
        proof.httpBody = try JSONSerialization.data(withJSONObject: [
            "identityToken": identityToken, "verifier": verifier, "state": state
        ])
        let (proofData, proofResponse) = try await KeptHTTP.send(proof)
        NativeAuthDiagnostics.log.notice("Apple verification response status \(proofResponse.statusCode, privacy: .public)")
        if proofResponse.statusCode == 404 || proofResponse.statusCode == 405 {
            throw KeptNativeError.appleSignInUnsupported
        }
        guard proofResponse.statusCode == 200 else { throw KeptNativeError.signInFailed }
        struct AppleProof: Decodable {
            let appleToken: String
            let linkCode: String?
        }
        let apple = try JSONDecoder().decode(AppleProof.self, from: proofData)
        var start = URLComponents(url: origin.appendingPathComponent("native/connect"), resolvingAgainstBaseURL: false)
        start?.queryItems = [URLQueryItem(name: "appleToken", value: apple.appleToken)]
        guard let url = start?.url else { throw KeptNativeError.invalidServer }

        try await waitForBrowserPresentation(in: window)
        if let linkCode = apple.linkCode {
            try await showLinkCode(linkCode, in: window)
            try await waitForBrowserPresentation(in: window)
        }
        let callback = try await BrowserAuthentication.waitForCallback(startError: KeptNativeError.signInFailed) { complete in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "kept-nfc") { callback, error in
                if let callback {
                    NativeAuthDiagnostics.log.notice("Browser callback delivered")
                    complete(.success(callback))
                } else {
                    if let browserError = error as? ASWebAuthenticationSessionError {
                        NativeAuthDiagnostics.log.notice("Browser callback ended with code \(browserError.code.rawValue, privacy: .public)")
                    } else {
                        NativeAuthDiagnostics.log.error("Browser callback missing")
                    }
                    complete(.failure(error ?? KeptNativeError.signInFailed))
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            browser = session
            let started = session.start()
            if started {
                NativeAuthDiagnostics.log.notice("Browser session started")
            } else {
                NativeAuthDiagnostics.log.error("Browser session could not start")
            }
            return started
        }
        guard let answer = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              answer.scheme == "kept-nfc", answer.host == "auth", answer.path == "/callback",
              answer.user == nil, answer.password == nil, answer.port == nil, answer.fragment == nil,
              let fields = answer.queryItems, fields.count == 2,
              fields.first(where: { $0.name == "state" })?.value == state,
              let code = fields.first(where: { $0.name == "code" })?.value
        else {
            NativeAuthDiagnostics.log.error("Browser callback rejected")
            throw KeptNativeError.signInFailed
        }
        NativeAuthDiagnostics.log.notice("Browser callback accepted")

        var request = try KeptHTTP.request(origin, path: "/api/v1/native/exchange", method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "verifier": verifier])
        NativeAuthDiagnostics.log.notice("Native exchange started")
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await KeptHTTP.send(request)
        } catch let error as URLError {
            NativeAuthDiagnostics.log.error("Native exchange transport code \(error.code.rawValue, privacy: .public)")
            throw error
        } catch {
            NativeAuthDiagnostics.log.error("Native exchange ended without an HTTP response")
            throw error
        }
        NativeAuthDiagnostics.log.notice("Native exchange response status \(response.statusCode, privacy: .public)")
        struct Context: Decodable { let account: String; let epoch: String }
        guard response.statusCode == 200 else { throw KeptNativeError.signInFailed }
        guard let cookie = extractSessionCookie(from: response, origin: origin) else {
            NativeAuthDiagnostics.log.error("Native exchange session cookie missing")
            throw KeptNativeError.signInFailed
        }
        let context = try JSONDecoder().decode(Context.self, from: data)
        NativeAuthDiagnostics.log.notice("Native exchange session extracted")
        return KeptConnection(
            origin: origin, account: context.account, epoch: context.epoch, cookie: cookie, appleUser: credential.user
        )
    }
}

actor NativeOutbox {
    private var opened: Outbox?

    func use<T>(_ operation: (Outbox) throws -> T) throws -> T {
        if let opened { return try operation(opened) }
        let support = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        let store = try Outbox(root: support.appendingPathComponent("Kept", isDirectory: true))
        opened = store
        return try operation(store)
    }
}

@MainActor
final class KeptPreview: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    private var url: URL?

    func present(_ file: URL, from controller: UIViewController) throws {
        guard controller.viewIfLoaded?.window != nil, controller.presentedViewController == nil else {
            throw KeptNativeError.previewUnavailable
        }
        cleanup()
        url = file
        let preview = QLPreviewController()
        preview.dataSource = self
        preview.delegate = self
        controller.present(preview, animated: true)
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        url == nil ? 0 : 1
    }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        (url ?? URL(fileURLWithPath: "/")) as NSURL
    }

    func previewControllerDidDismiss(_ controller: QLPreviewController) {
        cleanup()
    }

    private func cleanup() {
        if let url { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        url = nil
    }
}

@objc(KeptBridge)
final class KeptBridge: CAPPlugin, CAPBridgedPlugin {
    let identifier = "KeptBridge"
    let jsName = "KeptNative"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connection", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureAIStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectCaptureChatGPT", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnectCaptureChatGPT", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureChatGPTModels", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "suggestCaptureName", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readItemDetails", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uploadVisualQuery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelVisualUpload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoServerAI", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "assistantPhotoTurn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAIRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "outbox", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uploadOriginal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanTag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startFind", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "continueFind", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishFind", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelTag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "matchFeedback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "nonMatchFeedback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeLink", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openMedia", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "imageCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickImages", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "imageFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "photoCover", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readThumbnail", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareLabelPdf", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "thermalPdf", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverNiimbot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "identifyNiimbot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "printNiimbot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelNiimbot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareLabelSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openPendingMedia", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openHeldMedia", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportHeldCapture", returnType: CAPPluginReturnPromise)
    ]
    @MainActor private lazy var signIn = NativeSignIn()
    @MainActor let chatGPT = ChatGPTPlan()
    @MainActor private var loggedAuthorizedRequest = false
    let store = NativeOutbox()
    @MainActor lazy var photoPicker = KeptPhotoPicker()
    @MainActor var selectingPhotos = false
    @MainActor private var visualUploads: [UUID: Task<(Data, HTTPURLResponse), Error>] = [:]
    @MainActor lazy var sessionTransfers = SessionTransfers()
    @MainActor private var nfc: KeptNFC?
    /// An inspect or write still looking up the label address, before the reader exists.
    @MainActor private var pendingScan: (token: UUID, call: CAPPluginCall)?
    @MainActor private var findGate = NFCFindSessionGate()
    @MainActor private let match = KeptMatchFeedback()
    @MainActor private lazy var preview = KeptPreview()
    @MainActor private lazy var niimbot = NiimbotBluetooth()
    @MainActor private var preparingPrint: Task<(pages: [NiimbotPage], copies: Int, density: Int), Error>?

    private static let mimeExtensions = [
        "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic",
        "image/heif": "heif", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
        "video/mp4": "mp4", "video/quicktime": "mov"
    ]

    /// Remove interrupted previews and exports owned by the bridge.
    private static func sweepTemporaryFiles() {
        let fs = FileManager.default
        let prefixes = ["kept-preview-", "kept-export-", "kept-label-"]
        guard let files = try? fs.contentsOfDirectory(
            at: fs.temporaryDirectory, includingPropertiesForKeys: [.isDirectoryKey]
        ) else { return }
        for file in files {
            let name = file.lastPathComponent
            guard let prefix = prefixes.first(where: { name.hasPrefix($0) }),
                  UUID(uuidString: String(name.dropFirst(prefix.count))) != nil,
                  (try? file.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            else { continue }
            try? fs.removeItem(at: file)
        }
    }

    override func load() {
        Self.sweepTemporaryFiles()
        Task {
            do {
                let scope = try KeptKeychain.read()?.id
                try await KeptPhotos.files.prepareForLaunch(scope: scope)
            } catch {
                // Protected data may be unavailable at launch. Defer preparation until unlocked.
            }
        }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(linkAvailable), name: KeptLinks.notification, object: nil)
        center.addObserver(self, selector: #selector(appDidEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    @objc private func linkAvailable() {
        notifyListeners("keptLink", data: [:])
    }

    @MainActor @objc private func appDidEnterBackground() {
        finishPendingScan(status: "interrupted")
        nfc?.interruptForBackground()
        stopPrinting()
        notifyListeners("appState", data: ["active": false])
    }

    @objc private func appDidBecomeActive() {
        notifyListeners("appState", data: ["active": true])
    }

    @objc func takeLink(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            if let url = KeptLinks.take() { call.resolve(["url": url.absoluteString]) }
            else { call.resolve([:]) }
        }
    }

    private func appleCredentialWasRevoked(_ user: String) async -> Bool {
        await withCheckedContinuation { continuation in
            ASAuthorizationAppleIDProvider().getCredentialState(forUserID: user) { state, error in
                continuation.resume(returning: error == nil && (state == .revoked || state == .notFound))
            }
        }
    }

    @objc func connection(_ call: CAPPluginCall) {
        run(call) {
            guard let connection = try KeptKeychain.read() else {
                call.resolve([:])
                return
            }
            if let user = connection.appleUser, await self.appleCredentialWasRevoked(user) {
                if try KeptKeychain.read() == connection {
                    self.cancelSessionWork()
                    try self.chatGPT.endSession(context: connection.id)
                    try KeptKeychain.delete()
                    Self.sweepTemporaryFiles()
                    try? await KeptPhotos.files.clear(scope: connection.id)
                    try? await self.store.use { try $0.clearCache(context: connection.id) }
                    let request = try KeptHTTP.request(
                        connection.origin, path: "/api/v1/auth/sign-out", method: "POST", connection: connection
                    )
                    Task { _ = try? await KeptHTTP.send(request) }
                    NativeAuthDiagnostics.log.notice("Apple credential no longer authorized")
                }
                call.resolve([:])
                return
            }
            NativeAuthDiagnostics.log.notice("Native session loaded from Keychain")
            call.resolve(connection.view)
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        run(call) {
            guard try KeptKeychain.read() == nil else { throw KeptNativeError.busy }
            guard let address = call.getString("address"),
                  let window = self.bridge?.viewController?.view.window
            else { throw KeptNativeError.invalidServer }
            let origin = try KeptHTTP.origin(address)
            let connection: KeptConnection
            do {
                connection = try await self.signIn.connect(origin: origin, window: window)
            } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                call.reject("Sign-in cancelled.", "sign_in_cancelled")
                return
            } catch let error as ASAuthorizationError where error.code == .canceled {
                call.reject("Sign-in cancelled.", "sign_in_cancelled")
                return
            } catch KeptNativeError.appleAuthorizationFailed {
                call.reject(KeptNativeError.appleAuthorizationFailed.localizedDescription, "apple_authorization_failed")
                return
            } catch KeptNativeError.appleSignInUnsupported {
                call.reject(KeptNativeError.appleSignInUnsupported.localizedDescription, "apple_sign_in_unsupported")
                return
            }
            do {
                try KeptKeychain.write(connection)
            } catch {
                NativeAuthDiagnostics.log.error("Native session Keychain save failed")
                throw error
            }
            self.loggedAuthorizedRequest = false
            NativeAuthDiagnostics.log.notice("Native session saved to Keychain")
            call.resolve(connection.view)
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        run(call) {
            let connection = try KeptKeychain.read()
            self.cancelSessionWork()
            if let connection { try self.chatGPT.endSession(context: connection.id) }
            try KeptKeychain.delete()
            Self.sweepTemporaryFiles()
            self.loggedAuthorizedRequest = false
            var revoked = true
            if let connection {
                try? await KeptPhotos.files.clear(scope: connection.id)
                try? await self.store.use { try $0.clearCache(context: connection.id) }
                let request = try KeptHTTP.request(
                    connection.origin, path: "/api/v1/auth/sign-out", method: "POST", connection: connection
                )
                let response = try? await KeptHTTP.send(request).1
                revoked = response.map { (200..<300).contains($0.statusCode) || $0.statusCode == 401 } ?? false
            }
            call.resolve(["revoked": revoked])
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let path = call.getString("path"), let method = call.getString("method")
            else { throw KeptNativeError.invalidRequest }
            var request = try KeptHTTP.request(connection.origin, path: path, method: method, connection: connection)
            if let body = call.getString("body") {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data(body.utf8)
            }
            if let rowVersion = call.getString("ifMatch") {
                request.setValue(rowVersion, forHTTPHeaderField: "If-Match")
            }
            if let key = call.getString("idempotencyKey") {
                guard UUID(uuidString: key) != nil else { throw KeptNativeError.invalidRequest }
                request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
            }
            let (data, response) = try await KeptHTTP.send(request)
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            if !self.loggedAuthorizedRequest && (200..<300).contains(response.statusCode) {
                self.loggedAuthorizedRequest = true
                NativeAuthDiagnostics.log.notice("First authorized API response status \(response.statusCode, privacy: .public)")
            }
            var answer: [String: Any] = [
                "status": response.statusCode, "body": String(decoding: data, as: UTF8.self)
            ]
            answer["auditEvents"] = response.value(forHTTPHeaderField: "X-Kept-Audit-Event")
            call.resolve(answer)
        }
    }

    @objc func cancelVisualUpload(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            let id = try KeptPhotos.id(call.getString("requestId"))
            self.visualUploads[id]?.cancel()
            call.resolve()
        }
    }

    @objc func uploadVisualQuery(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let assetId = try call.getString("assetId").map { try KeptPhotos.id($0) }
            let image = call.getString("image")
            let id = try call.getString("requestId").map { try KeptPhotos.id($0) } ?? UUID()
            guard self.visualUploads[id] == nil, self.visualUploads.count < 4, (assetId != nil) != (image != nil)
            else { throw KeptNativeError.invalidVisualPhoto }
            var path = "/api/v1/visual-search/input"
            if let rawScope = call.getString("locationIds") {
                let locations = rawScope.split(separator: ",", omittingEmptySubsequences: false)
                guard locations.count <= 100, locations.allSatisfy({ UUID(uuidString: String($0)) != nil })
                else { throw KeptNativeError.invalidRequest }
                path += "?locationIds=\(rawScope)"
            }
            var upload = try KeptHTTP.request(connection.origin, path: path, method: "POST", connection: connection)
            upload.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
            let request = upload
            let task = Task {
                if let assetId {
                    return try await KeptPhotos.files.withSource(assetId, scope: connection.id) { source, asset in
                        guard asset.size <= PhotoProcessor.maxQueryBytes else { throw KeptNativeError.invalidVisualPhoto }
                        return try await KeptPhotos.jpeg(source) { url, bytes in
                            try Task.checkCancellation()
                            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                            var body = request
                            body.setValue(String(bytes), forHTTPHeaderField: "Content-Length")
                            // Once sent, retain the response so a cancelled search can delete its server input.
                            let prepared = body
                            return try await Task { try await KeptHTTP.send(prepared, original: url) }.value
                        }
                    }
                }
                let jpeg = try await PhotoWork.shared.run {
                    guard let image, image.utf8.count <= PhotoProcessor.maxQueryBytes * 4 / 3,
                          let bytes = Data(base64Encoded: image) else { throw KeptNativeError.invalidVisualPhoto }
                    return try PhotoProcessor.queryJPEG(bytes)
                }
                try Task.checkCancellation()
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                var body = request
                body.httpBody = jpeg
                let prepared = body
                return try await Task { try await KeptHTTP.send(prepared) }.value
            }
            self.visualUploads[id] = task
            defer { self.visualUploads[id] = nil }
            let (data, response): (Data, HTTPURLResponse)
            do { (data, response) = try await task.value }
            catch where task.isCancelled {
                call.reject("Visual search upload cancelled.", "cancelled")
                return
            }
            catch is OutboxError { throw KeptNativeError.invalidVisualPhoto }
            let cancelled = task.isCancelled
            if cancelled || (try? KeptKeychain.read()) != connection {
                struct Input: Decodable { let inputId: UUID }
                if response.statusCode == 201,
                   let input = try? JSONDecoder().decode(Input.self, from: data),
                   let cancel = try? KeptHTTP.request(
                       connection.origin, path: "/api/v1/visual-search/input/\(input.inputId.uuidString.lowercased())",
                       method: "DELETE", connection: connection
                   ) {
                    _ = try? await KeptHTTP.send(cancel)
                }
                if cancelled {
                    call.reject("Visual search upload cancelled.", "cancelled")
                    return
                }
                throw KeptNativeError.missingSession
            }
            call.resolve(["status": response.statusCode, "body": String(decoding: data, as: UTF8.self)])
        }
    }

    @objc func outbox(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let context = connection.id
            let result: JSObject = try await self.store.use { store in
                switch call.getString("action") {
                case "stage":
                    guard let id = call.getString("id"), let file = call.getString("file"),
                          let offset = call.getInt("offset"), let encoded = call.getString("data"),
                          encoded.utf8.count <= (Outbox.stagingChunkLimit + 2) / 3 * 4,
                          let data = Data(base64Encoded: encoded)
                    else { throw KeptNativeError.invalidRequest }
                    try store.stage(context: context, draft: id, file: file, offset: offset, data: data)
                case "save":
                    guard let id = call.getString("id"), let payload = call.getString("payload"),
                          let takenAt = call.getString("takenAt"), let files = call.getString("files")
                    else { throw KeptNativeError.invalidRequest }
                    let originals = try JSONDecoder().decode([StagedOriginal].self, from: Data(files.utf8))
                    _ = try store.commit(context: context, id: id, payload: payload, takenAt: takenAt, files: originals)
                case "abort":
                    guard let id = call.getString("id") else { throw KeptNativeError.invalidRequest }
                    try store.abort(context: context, id: id)
                case "list":
                    let queue = try store.pending(context: context)
                    return ["data": String(decoding: try JSONEncoder().encode(queue), as: UTF8.self)]
                case "status":
                    let status = try store.status(context: context)
                    return ["data": String(decoding: try JSONEncoder().encode(status), as: UTF8.self)]
                case "failed":
                    guard let id = call.getString("id"), let reason = call.getString("reason"), reason.count <= 100
                    else { throw KeptNativeError.invalidRequest }
                    try store.failed(context: context, id: id, reason: reason)
                case "clearFailure":
                    guard let id = call.getString("id") else { throw KeptNativeError.invalidRequest }
                    try store.clearFailure(context: context, id: id)
                case "retarget":
                    guard let id = call.getString("id"), let payload = call.getString("payload")
                    else { throw KeptNativeError.invalidRequest }
                    let updated = try store.retarget(context: context, id: id, payload: payload)
                    return ["data": String(decoding: try JSONEncoder().encode(updated), as: UTF8.self)]
                case "complete":
                    guard let id = call.getString("id") else { throw KeptNativeError.invalidRequest }
                    try store.complete(context: context, id: id)
                case "discard":
                    guard let id = call.getString("id") else { throw KeptNativeError.invalidRequest }
                    try store.discard(context: context, id: id)
                case "completions":
                    let ids = try JSONDecoder().decode(
                        [String].self, from: Data((call.getString("ids") ?? "[]").utf8)
                    )
                    let states = try store.completions(context: context, ids: ids)
                    let raw = states.mapValues { $0.rawValue }
                    return ["data": String(decoding: try JSONEncoder().encode(raw), as: UTF8.self)]
                case "heldList":
                    let held = try store.heldEntries(current: context)
                    return ["data": String(decoding: try JSONEncoder().encode(held), as: UTF8.self)]
                case "heldDiscard":
                    guard let id = call.getString("id"), let heldContext = call.getString("heldContext"),
                          Outbox.isHeldContext(heldContext, current: context)
                    else { throw KeptNativeError.invalidRequest }
                    try store.discard(context: heldContext, id: id)
                case "stats":
                    let stats = try store.stats(context: context)
                    return ["data": String(decoding: try JSONEncoder().encode(stats), as: UTF8.self)]
                case "cached":
                    let contents = try call.getString("projection") == "inventoryRefresh"
                        ? store.inventoryRefreshCache(context: context)
                        : store.cache(context: context)
                    if let contents { return ["data": contents] }
                case "saveCache":
                    guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                    guard let contents = call.getString("data") else { throw KeptNativeError.invalidRequest }
                    try store.saveCache(context: context, contents: contents)
                case "clearCache":
                    guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                    try store.clearCache(context: context)
                case "getValue":
                    guard let key = call.getString("key") else { throw KeptNativeError.invalidRequest }
                    if let value = try store.readValue(context: context, key: key) { return ["data": value] }
                case "setValue":
                    guard let key = call.getString("key"), let value = call.getString("data")
                    else { throw KeptNativeError.invalidRequest }
                    try store.saveValue(context: context, key: key, value: value)
                case "deleteValue":
                    guard let key = call.getString("key") else { throw KeptNativeError.invalidRequest }
                    try store.deleteValue(context: context, key: key)
                // The /sync/ops queue (SyncQueue.swift). Items retain their frozen wire JSON.
                case "queueEnqueue":
                    struct Op: Decodable { let idempotencyKey: String; let item: String }
                    guard let capture = call.getString("capture"), let raw = call.getString("ops"),
                          raw.utf8.count <= 2_000_000
                    else { throw KeptNativeError.invalidRequest }
                    let ops = try JSONDecoder().decode([Op].self, from: Data(raw.utf8))
                    let rows = try store.enqueueSyncOps(
                        context: context, capture: capture, ops: ops.map { ($0.idempotencyKey, $0.item) }
                    )
                    return ["data": String(decoding: try JSONEncoder().encode(rows), as: UTF8.self)]
                case "queueList", "queueListByCapture", "queueMarkSent":
                    let rows: [SyncOpRow]
                    switch call.getString("action") {
                    case "queueListByCapture":
                        guard let capture = call.getString("capture") else { throw KeptNativeError.invalidRequest }
                        rows = try store.syncOps(context: context, capture: capture)
                    case "queueMarkSent":
                        guard let raw = call.getString("seqs"), raw.utf8.count <= 4_096
                        else { throw KeptNativeError.invalidRequest }
                        let seqs = try JSONDecoder().decode([Int].self, from: Data(raw.utf8))
                        rows = try store.markSyncOpsSent(context: context, seqs: seqs)
                    default:
                        rows = try store.syncOps(context: context)
                    }
                    return ["rows": rows.map { row -> JSObject in
                        var entry: JSObject = [
                            "seq": row.seq, "capture": row.capture, "idempotencyKey": row.idempotencyKey,
                            "state": row.state, "item": row.item,
                        ]
                        if let result = row.result { entry["result"] = result }
                        return entry
                    }]
                case "queueUnblock":
                    try store.unblockSyncOps(context: context)
                case "queueSetState":
                    guard let raw = call.getString("seqs"), let state = call.getString("state"),
                          raw.utf8.count <= 4_096
                    else { throw KeptNativeError.invalidRequest }
                    let seqs = try JSONDecoder().decode([Int].self, from: Data(raw.utf8))
                    try store.setSyncOpState(context: context, seqs: seqs, state: state)
                case "queueSettle":
                    guard let key = call.getString("key"), let state = call.getString("state"),
                          let result = call.getString("result")
                    else { throw KeptNativeError.invalidRequest }
                    try store.settleSyncOp(context: context, idempotencyKey: key, state: state, result: result)
                case "queueSettleBatch":
                    guard let values = call.getArray("answers", JSObject.self), values.count <= 100
                    else { throw KeptNativeError.invalidRequest }
                    let answers = try values.map { value in
                        guard let key = value["key"] as? String, let state = value["state"] as? String,
                              let result = value["result"] as? String
                        else { throw KeptNativeError.invalidRequest }
                        return (key: key, state: state, result: result)
                    }
                    try store.settleSyncOps(context: context, answers: answers)
                case "queueUnqueue":
                    guard let raw = call.getString("keys"), raw.utf8.count <= 32_768
                    else { throw KeptNativeError.invalidRequest }
                    let keys = try JSONDecoder().decode([String].self, from: Data(raw.utf8))
                    let removed = try store.unqueueSyncOps(context: context, idempotencyKeys: keys)
                    return ["data": String(decoding: try JSONEncoder().encode(removed), as: UTF8.self)]
                case "queueRelease":
                    guard let capture = call.getString("capture") else { throw KeptNativeError.invalidRequest }
                    return ["data": try store.releaseSyncOps(context: context, capture: capture) ? "true" : "false"]
                default:
                    throw KeptNativeError.invalidRequest
                }
                return [:]
            }
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            call.resolve(result)
        }
    }

    @objc func uploadOriginal(_ call: CAPPluginCall) {
        runTransfer(call) {
            let connection = try self.requireConnection(call)
            guard let id = call.getString("id"), let file = call.getString("file"),
                  let location = call.getString("location"), UUID(uuidString: location) != nil
            else { throw KeptNativeError.invalidRequest }
            let stagedPhotoMime = call.getString("stagedPhotoMime")
            let (url, original) = try await self.store.use { store in
                if let mime = stagedPhotoMime {
                    return try store.stagedPhoto(context: connection.id, draft: id, file: file, mime: mime)
                }
                return try store.original(context: connection.id, draft: id, file: file)
            }
            try Task.checkCancellation()
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            let isPlacePhoto = stagedPhotoMime != nil || call.getBool("placePhoto") == true
            let fileClass = isPlacePhoto ? "photo" : (original.file.role == "photo" ? "evidence" : "document")
            let uploadId = call.getString("uploadId") ?? original.file.id
            guard UUID(uuidString: uploadId) != nil else { throw KeptNativeError.invalidRequest }
            let path = "/api/v1/files/\(uploadId)?locationId=\(location)&class=\(fileClass)"
            var request = try KeptHTTP.request(connection.origin, path: path, method: "PUT", connection: connection)
            request.setValue(original.file.mime, forHTTPHeaderField: "Content-Type")
            request.setValue(original.sha256, forHTTPHeaderField: "X-Kept-Sha256")
            request.setValue(String(original.file.bytes), forHTTPHeaderField: "Content-Length")
            let (data, response) = try await KeptHTTP.send(request, original: url)
            try Task.checkCancellation()
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            if (200..<300).contains(response.statusCode), original.file.role == "photo" {
                // The original remains usable even if the server cannot accept its display.
                try? await self.uploadPhotoDisplay(connection, original: url, response: data)
                try Task.checkCancellation()
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            }
            call.resolve(["status": response.statusCode, "body": String(decoding: data, as: UTF8.self)])
        }
    }

    @MainActor private func uploadPhotoDisplay(
        _ connection: KeptConnection, original: URL, response: Data
    ) async throws {
        struct File: Decodable { let id: UUID; let derivativeState: String }
        guard let file = try? JSONDecoder().decode(File.self, from: response), file.derivativeState != "ready"
        else { return }
        try await KeptPhotos.jpeg(original, interactive: false) { url, size in
            let hash = try await PhotoWork.shared.run(interactive: false) { try PhotoProcessor.sha256(url) }
            try Task.checkCancellation()
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            let path = "/api/v1/files/\(file.id.uuidString.lowercased())/display"
            var request = try KeptHTTP.request(connection.origin, path: path, method: "PUT", connection: connection)
            request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
            request.setValue(String(size), forHTTPHeaderField: "Content-Length")
            request.setValue(hash, forHTTPHeaderField: "X-Kept-Sha256")
            _ = try await KeptHTTP.send(request, original: url)
        }
    }

    @objc func scanTag(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard self.nfc == nil, self.pendingScan == nil else { call.resolve(["status": "busy"]); return }
            let mode: KeptNFC.Mode
            switch call.getString("mode") {
            // Reading checks nothing against the label address: the web side validates the URL.
            case "read": mode = .read
            case "inspect", "write":
                let token = UUID()
                self.pendingScan = (token, call)
                let origins = await KeptLabelAddress.origins(for: connection)
                // Cancellation or backgrounding already resolved the call and freed its slot.
                guard self.pendingScan?.token == token else { return }
                self.pendingScan = nil
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                guard self.nfc == nil else { call.resolve(["status": "busy"]); return }
                guard let raw = call.getString("url"),
                      case .approved = NFCLabelValidation.validate(urlText: raw, expectedOrigins: origins),
                      let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines))
                else { throw KeptNativeError.invalidRequest }
                if call.getString("mode") == "inspect" { mode = .inspect(url) }
                else {
                    guard let fingerprint = call.getString("fingerprint"), fingerprint.count == 64
                    else { throw KeptNativeError.invalidRequest }
                    mode = .write(url, expected: fingerprint)
                }
            default:
                throw KeptNativeError.invalidRequest
            }
            let messages = call.getObject("messages")?.compactMapValues { $0 as? String } ?? [:]
            self.nfc = KeptNFC(mode: mode, messages: messages) { [weak self] answer in
                self?.nfc = nil
                call.resolve(answer)
            }
            self.nfc?.start()
        }
    }

    @objc func startFind(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            guard self.nfc == nil, self.pendingScan == nil else { call.resolve(["status": "busy"]); return }
            guard let sessionId = call.getString("sessionId"), self.findGate.begin(sessionId)
            else {
                if self.findGate.activeSessionId != nil {
                    call.resolve(["status": "busy"])
                    return
                }
                throw KeptNativeError.invalidRequest
            }
            let messages = call.getObject("messages")?.compactMapValues { $0 as? String } ?? [:]
            self.nfc = KeptNFC(
                mode: .find,
                messages: messages,
                sessionId: sessionId,
                onEvent: { [weak self] event in
                    self?.notifyListeners("nfcFind", data: event)
                },
                result: { [weak self] answer in
                    self?.nfc = nil
                    self?.findGate.end(sessionId: sessionId)
                    call.resolve(answer)
                }
            )
            self.nfc?.start()
        }
    }

    /// Requires a matching non-empty session identity before continuing or finishing Find.
    @MainActor private func isCurrentFindCommand(_ call: CAPPluginCall) -> Bool {
        let sessionId = call.getString("sessionId")
        return findGate.acceptsCommand(sessionId: sessionId) && nfc?.sessionId == sessionId
    }

    /// Requires a matching session identity when one is supplied, while allowing non-Find scans to cancel.
    @MainActor private func canCancelTag(_ call: CAPPluginCall) -> Bool {
        guard let sessionId = call.getString("sessionId") else { return true }
        return findGate.acceptsCancel(sessionId: sessionId) && nfc?.sessionId == sessionId
    }

    @objc func continueFind(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            guard self.isCurrentFindCommand(call) else { call.resolve(); return }
            self.nfc?.continuePolling(alertMessage: call.getString("message"))
            call.resolve()
        }
    }

    @objc func finishFind(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            guard self.isCurrentFindCommand(call) else { call.resolve(); return }
            self.nfc?.finishFind(alertMessage: call.getString("message"))
            call.resolve()
        }
    }

    @objc func cancelTag(_ call: CAPPluginCall) {
        run(call) {
            guard self.canCancelTag(call) else { call.resolve(); return }
            if call.getString("sessionId") == nil { self.finishPendingScan(status: "cancelled") }
            self.nfc?.cancel()
            call.resolve()
        }
    }

    @MainActor private func finishPendingScan(status: String) {
        guard let pendingScan else { return }
        self.pendingScan = nil
        pendingScan.call.resolve(["status": status, "writeStarted": false])
    }

    @objc func matchFeedback(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            self.match.playMatch(announcement: call.getString("announcement"))
            call.resolve()
        }
    }

    @objc func nonMatchFeedback(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            self.match.playNonMatch(announcement: call.getString("announcement"))
            call.resolve()
        }
    }

    @objc func openMedia(_ call: CAPPluginCall) {
        runTransfer(call) {
            let connection = try self.requireConnection(call)
            let thing = call.getString("thing")
            if let thing, !thing.isEmpty, UUID(uuidString: thing) == nil {
                throw KeptNativeError.invalidRequest
            }
            guard let file = call.getString("file"), UUID(uuidString: file) != nil,
                  let controller = self.bridge?.viewController,
                  let mime = call.getString("mime"), let ext = Self.mimeExtensions[mime]
            else { throw KeptNativeError.invalidRequest }
            let variant = call.getString("variant") == "display" ? "display" : "original"
            let query = thing.flatMap { $0.isEmpty ? nil : "?thingId=\($0)" } ?? ""
            var request = try KeptHTTP.request(connection.origin, path: "/api/v1/files/\(file)/url\(query)",
                                               method: "POST", connection: connection)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{\"variant\":\"\(variant)\"}".utf8)
            let (data, response) = try await KeptHTTP.send(request)
            try Task.checkCancellation()
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            struct Link: Decodable { let url: String }
            guard response.statusCode == 200 else { throw KeptNativeError.invalidRequest }
            let link = try JSONDecoder().decode(Link.self, from: data)
            let downloaded = try await KeptHTTP.downloadMedia(link.url, from: connection.origin)
            defer { try? FileManager.default.removeItem(at: downloaded) }
            try Task.checkCancellation()
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }

            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("kept-preview-\(UUID())", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            let target = folder.appendingPathComponent(variant == "display" ? "SheepKeep preview.jpg" : "SheepKeep original.\(ext)")
            do {
                try FileManager.default.moveItem(at: downloaded, to: target)
                try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                try self.preview.present(target, from: controller)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                throw error
            }
            call.resolve()
        }
    }

    @objc func readThumbnail(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let raw = call.getString("url") else { throw KeptNativeError.invalidRequest }
            let url = try KeptHTTP.mediaURL(raw, from: connection.origin)
            let data = try await Self.smallThumbnail(url)
            guard data.starts(with: [0xff, 0xd8, 0xff]), try KeptKeychain.read() == connection
            else { throw KeptNativeError.invalidRequest }
            call.resolve(["data": data.base64EncodedString()])
        }
    }

    @objc func discoverNiimbot(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            let devices = try await self.niimbot.discover(showOtherDevices: call.getBool("showOtherDevices") == true)
            call.resolve(["devices": devices.map { ["id": $0.id.uuidString, "name": $0.name] }])
        }
    }

    @objc func identifyNiimbot(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let id = call.getString("deviceId").flatMap(UUID.init(uuidString:))
            else { throw KeptNativeError.invalidRequest }
            let info = try await self.niimbot.identify(id)
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            var result: JSObject = ["modelId": info.modelId, "dpi": info.dpi]
            if let generation = info.protocolGeneration { result["protocolGeneration"] = generation }
            if let firmware = info.firmware { result["firmware"] = firmware }
            if let lidOpen = info.lidOpen { result["lidOpen"] = lidOpen }
            if let paperOut = info.paperOut { result["paperOut"] = paperOut }
            if let rollRecognized = info.rollRecognized { result["rollRecognized"] = rollRecognized }
            if let battery = info.batteryPercent { result["batteryPercent"] = battery }
            call.resolve(result)
        }
    }

    @objc func printNiimbot(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard self.preparingPrint == nil else { throw NiimbotError.busy }
            guard UIApplication.shared.applicationState != .background else {
                call.resolve(["state": "cancelled", "completed": 0])
                return
            }
            guard let id = call.getString("deviceId").flatMap(UUID.init(uuidString:)),
                  let pages = call.getArray("pages")
            else { throw NiimbotError.invalidImage }
            let request: [String: Any] = [
                "width": call.getInt("width") ?? 0, "height": call.getInt("height") ?? 0,
                "copies": call.getInt("copies") ?? 0, "density": call.getInt("density") ?? 0,
                "pages": pages,
            ]
            guard JSONSerialization.isValidJSONObject(request),
                  let data = try? JSONSerialization.data(withJSONObject: request) else { throw NiimbotError.invalidImage }
            let preparation = Task.detached(priority: .userInitiated) {
                try Task.checkCancellation()
                let job = try NiimbotJobRequest.decode(json: data)
                return (pages: try job.rasterize(), copies: job.copies, density: job.density)
            }
            // Hold the slot until transmission ends. Cancellation can reach both phases.
            self.preparingPrint = preparation
            defer { self.preparingPrint = nil }
            let job: (pages: [NiimbotPage], copies: Int, density: Int)
            do {
                job = try await preparation.value
            } catch {
                if preparation.isCancelled {
                    call.resolve(["state": "cancelled", "completed": 0])
                    return
                }
                if error is PrintKitError { throw NiimbotError.invalidImage }
                throw error
            }
            guard !preparation.isCancelled, UIApplication.shared.applicationState != .background else {
                call.resolve(["state": "cancelled", "completed": 0])
                return
            }
            guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
            let jobId = call.getString("jobId")
            let result = try await self.niimbot.print(id, pages: job.pages, copies: job.copies, density: job.density) {
                var progress: JSObject = ["completed": $0, "total": $1]
                if let jobId { progress["jobId"] = jobId }
                self.notifyListeners("niimbotProgress", data: progress)
            }
            call.resolve(["state": result.state.rawValue, "completed": result.completed])
        }
    }

    @objc func cancelNiimbot(_ call: CAPPluginCall) {
        run(call) {
            _ = try self.requireConnection(call)
            self.stopPrinting()
            call.resolve()
        }
    }

    @MainActor private func stopPrinting() {
        preparingPrint?.cancel()
        niimbot.cancel()
    }

    @MainActor private func cancelSessionWork() {
        sessionTransfers.cancelAll()
        finishPendingScan(status: "cancelled")
        for task in visualUploads.values { task.cancel() }
        nfc?.cancel()
        stopPrinting()
    }

    @objc func thermalPdf(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            // The PDF is drawn here from the dot pages: the web side sends no PDF bytes.
            guard let object = call.getObject("document"),
                  JSONSerialization.isValidJSONObject(object),
                  let payload = try? JSONSerialization.data(withJSONObject: object)
            else { throw KeptNativeError.invalidRequest }
            let title = String((call.getString("title") ?? "SheepKeep").prefix(100))
            let render: @Sendable () throws -> Data = {
                guard let document = try? ThermalDocument.decode(json: payload) else { throw KeptNativeError.invalidRequest }
                return try ThermalPDF.render(document, title: title)
            }
            if call.getBool("share") == true {
                try await self.shareProtectedPDF(filename: "SheepKeep-thermal-labels.pdf", connection: connection, render: render) {
                    completed, error in
                    if let error { call.reject(error.localizedDescription) }
                    else { call.resolve(["outcome": completed ? "shared" : "cancelled"]) }
                }
                return
            }
            let data = try await Task.detached(priority: .userInitiated) { try render() }.value
            guard try self.requireConnection(call) == connection else { throw KeptNativeError.missingSession }
            guard let controller = self.bridge?.viewController,
                  let view = controller.viewIfLoaded, view.window != nil,
                  controller.presentedViewController == nil
            else { throw KeptNativeError.invalidRequest }
            guard UIPrintInteractionController.isPrintingAvailable,
                  UIPrintInteractionController.canPrint(data)
            else { throw KeptNativeError.invalidRequest }
            let printer = UIPrintInteractionController.shared
            let info = UIPrintInfo(dictionary: nil)
            info.jobName = title
            info.outputType = .general
            printer.printInfo = info
            printer.printingItem = data
            printer.showsPageRange = true
            let finish: UIPrintInteractionController.CompletionHandler = { _, completed, error in
                if let error { call.reject(error.localizedDescription) }
                else { call.resolve(["outcome": completed ? "submitted" : "cancelled"]) }
            }
            let opened: Bool
            if UIDevice.current.userInterfaceIdiom == .pad {
                let anchor = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
                opened = printer.present(from: anchor, in: view, animated: true, completionHandler: finish)
            } else {
                opened = printer.present(animated: true, completionHandler: finish)
            }
            if !opened { throw KeptNativeError.invalidRequest }
        }
    }

    @objc func shareLabelPdf(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let origins = await KeptLabelAddress.origins(for: connection)
            guard let url = call.getString("url"), url.utf8.count <= 512,
                  case .approved(let code) = NFCLabelValidation.validate(urlText: url, expectedOrigins: origins),
                  let name = call.getString("name")
            else { throw KeptNativeError.invalidRequest }

            let page: CGRect
            if call.getValue("widthMm") == nil && call.getValue("heightMm") == nil {
                page = CGRect(x: 0, y: 0, width: 216, height: 144)
            } else {
                guard let widthMm = call.getDouble("widthMm"), let heightMm = call.getDouble("heightMm"),
                      (25...100).contains(widthMm), (20...100).contains(heightMm)
                else { throw KeptNativeError.invalidRequest }
                page = CGRect(x: 0, y: 0, width: widthMm * 72 / 25.4, height: heightMm * 72 / 25.4)
            }
            let identifier = KeptLabelPDF.identifier(call.getString("identifier"), reference: code)
            let label = KeptLabelPDF.Label(code: identifier, name: name, url: url)
            try await self.shareProtectedPDF(filename: "SheepKeep-\(code).pdf", connection: connection, render: {
                try KeptLabelPDF.single(label, page: page)
            })
            call.resolve()
        }
    }

    @objc func shareLabelSheet(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            let origins = await KeptLabelAddress.origins(for: connection)
            guard let columns = call.getInt("columns"), let rows = call.getInt("rows"),
                  (columns == 2 && (rows == 4 || rows == 6)) || (columns == 3 && rows == 8),
                  let entries = call.getArray("labels", JSObject.self), !entries.isEmpty,
                  entries.count <= columns * rows
            else { throw KeptNativeError.invalidRequest }

            let labels = try entries.map { entry in
                guard let url = entry["url"] as? String, url.utf8.count <= 512,
                      case .approved(let code) = NFCLabelValidation.validate(urlText: url, expectedOrigins: origins)
                else { throw KeptNativeError.invalidRequest }
                let identifier = KeptLabelPDF.identifier(entry["identifier"] as? String, reference: code)
                return KeptLabelPDF.Label(code: identifier, name: String((entry["name"] as? String ?? "").prefix(200)), url: url)
            }
            try await self.shareProtectedPDF(filename: "SheepKeep-label-sheet.pdf", connection: connection, render: {
                try KeptLabelPDF.sheet(labels, columns: columns, rows: rows)
            })
            call.resolve()
        }
    }

    @MainActor private func shareProtectedPDF(
        filename: String, connection: KeptConnection, render: @escaping @Sendable () throws -> Data,
        completion: ((Bool, Error?) -> Void)? = nil
    ) async throws {
        guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
        let file = try await Task.detached(priority: .userInitiated) {
            try KeptLabelPDF.write(render(), filename: filename)
        }.value
        let folder = file.deletingLastPathComponent()
        let controller: UIViewController
        do {
            guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
            guard let current = bridge?.viewController, current.viewIfLoaded?.window != nil,
                  current.presentedViewController == nil
            else { throw KeptNativeError.invalidRequest }
            controller = current
        } catch {
            Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: folder) }
            throw error
        }
        let activity = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        activity.popoverPresentationController?.sourceView = controller.view
        activity.popoverPresentationController?.sourceRect = CGRect(
            x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
        activity.completionWithItemsHandler = { _, completed, _, error in
            Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: folder) }
            completion?(completed, error)
        }
        controller.present(activity, animated: true)
    }

    @objc func openPendingMedia(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let id = call.getString("id"), UUID(uuidString: id) != nil,
                  let file = call.getString("file"), UUID(uuidString: file) != nil,
                  let controller = self.bridge?.viewController
            else { throw KeptNativeError.invalidRequest }
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("kept-preview-\(UUID())", isDirectory: true)
            do {
                // Copy on the outbox actor so sync completion or discard cannot remove the source mid-copy.
                let target = try await self.store.use { outbox in
                    let (sourceURL, original) = try outbox.original(context: connection.id, draft: id, file: file)
                    let ext = Self.mimeExtensions[original.file.mime] ?? "dat"
                    let target = folder.appendingPathComponent("SheepKeep pending.\(ext)")
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                            attributes: [.protectionKey: FileProtectionType.complete])
                    try FileManager.default.copyItem(at: sourceURL, to: target)
                    guard try target.resourceValues(forKeys: [.fileSizeKey]).fileSize == original.file.bytes
                    else { throw OutboxError.missing }
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                    return target
                }
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                try self.preview.present(target, from: controller)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                throw error
            }
            call.resolve()
        }
    }

    @objc func openHeldMedia(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let heldContext = call.getString("heldContext"),
                  Outbox.isHeldContext(heldContext, current: connection.id),
                  let id = call.getString("id"), UUID(uuidString: id) != nil,
                  let file = call.getString("file"), UUID(uuidString: file) != nil,
                  let controller = self.bridge?.viewController
            else { throw KeptNativeError.invalidRequest }
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("kept-preview-\(UUID())", isDirectory: true)
            do {
                let target = try await self.store.use { outbox in
                    let (sourceURL, original) = try outbox.original(context: heldContext, draft: id, file: file)
                    let ext = Self.mimeExtensions[original.file.mime] ?? "dat"
                    let target = folder.appendingPathComponent("SheepKeep held.\(ext)")
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                            attributes: [.protectionKey: FileProtectionType.complete])
                    try FileManager.default.copyItem(at: sourceURL, to: target)
                    guard try target.resourceValues(forKeys: [.fileSizeKey]).fileSize == original.file.bytes
                    else { throw OutboxError.missing }
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                    return target
                }
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                try self.preview.present(target, from: controller)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                throw error
            }
            call.resolve()
        }
    }

    private static func sanitizedExportFilename(_ rawName: String, mime: String, index: Int) -> String {
        let extFromName = URL(fileURLWithPath: rawName).pathExtension
        let safeExt: String
        if !extFromName.isEmpty, extFromName.count <= 10,
           extFromName.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) {
            safeExt = extFromName.lowercased()
        } else {
            safeExt = Self.mimeExtensions[mime] ?? "dat"
        }
        let stemRaw = URL(fileURLWithPath: rawName).deletingPathExtension().lastPathComponent
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._-"))
        let stemClean = stemRaw
            .components(separatedBy: allowed.inverted)
            .filter { !$0.isEmpty }
            .joined(separator: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        let base = stemClean.isEmpty ? "original" : String(stemClean.prefix(64))
        return "\(index + 1)-\(base).\(safeExt)"
    }

    @objc func exportHeldCapture(_ call: CAPPluginCall) {
        run(call) {
            let connection = try self.requireConnection(call)
            guard let heldContext = call.getString("heldContext"),
                  Outbox.isHeldContext(heldContext, current: connection.id),
                  let id = call.getString("id"), UUID(uuidString: id) != nil,
                  let metadata = call.getString("metadata"),
                  !metadata.isEmpty, metadata.utf8.count <= 65_536
            else { throw KeptNativeError.invalidRequest }
            guard let controller = self.bridge?.viewController,
                  controller.viewIfLoaded?.window != nil,
                  controller.presentedViewController == nil
            else { throw KeptNativeError.previewUnavailable }

            let normalizedId = id.lowercased()
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("kept-export-\(UUID())", isDirectory: true)
            do {
                let originals = try await self.store.use { store -> [URL] in
                    let heldEntries = try store.pending(context: heldContext)
                    guard let entry = heldEntries.first(where: { $0.capture.id == normalizedId }) else {
                        throw OutboxError.missing
                    }
                    try FileManager.default.createDirectory(
                        at: folder,
                        withIntermediateDirectories: true,
                        attributes: [.protectionKey: FileProtectionType.complete]
                    )
                    return try entry.capture.files.enumerated().map { index, item in
                        let (source, original) = try store.original(context: heldContext, draft: normalizedId, file: item.file.id)
                        let filename = Self.sanitizedExportFilename(original.file.name, mime: original.file.mime, index: index)
                        let target = folder.appendingPathComponent(filename)
                        try FileManager.default.copyItem(at: source, to: target)
                        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                        return target
                    }
                }
                guard try KeptKeychain.read() == connection else { throw KeptNativeError.missingSession }
                guard controller.viewIfLoaded?.window != nil, controller.presentedViewController == nil,
                      !controller.isBeingDismissed else { throw KeptNativeError.previewUnavailable }

                let metadataURL = folder.appendingPathComponent("kept-held-\(normalizedId).json")
                try Data(metadata.utf8).write(to: metadataURL, options: [.atomic, .completeFileProtection])
                try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: metadataURL.path)
                let exportedURLs = [metadataURL] + originals
                let activity = UIActivityViewController(activityItems: exportedURLs, applicationActivities: nil)
                if let popover = activity.popoverPresentationController {
                    popover.sourceView = controller.view
                    popover.sourceRect = CGRect(
                        x: controller.view.bounds.midX,
                        y: controller.view.bounds.midY,
                        width: 1,
                        height: 1
                    )
                }
                activity.completionWithItemsHandler = { _, _, _, _ in
                    try? FileManager.default.removeItem(at: folder)
                }
                controller.present(activity, animated: true)
            } catch {
                try? FileManager.default.removeItem(at: folder)
                throw error
            }
            call.resolve()
        }
    }

    func requireConnection(_ call: CAPPluginCall) throws -> KeptConnection {
        guard let context = call.getString("context"),
              let connection = try KeptKeychain.read(), connection.id == context
        else { throw KeptNativeError.missingSession }
        return connection
    }

    func run(_ call: CAPPluginCall, operation: @escaping @MainActor () async throws -> Void) {
        Task { @MainActor in
            do { try await operation() }
            catch let error as OutboxError where error == .storageFull {
                call.reject(error.localizedDescription, "storage_full", error)
            }
            catch KeptNativeError.invalidVisualPhoto {
                call.reject(KeptNativeError.invalidVisualPhoto.localizedDescription, "invalid_visual_photo")
            }
            catch let error as CaptureAIError {
                call.reject("Capture AI request did not complete.", error.rawValue)
            }
            catch let error as NiimbotError { call.reject("Bluetooth printer operation failed.", "niimbot_" + error.rawValue) }
            catch let error as URLError { call.reject("Could not connect to SheepKeep.", "network", error) }
            catch { call.reject(error.localizedDescription) }
        }
    }

    private func runTransfer(_ call: CAPPluginCall, operation: @escaping @MainActor () async throws -> Void) {
        run(call) {
            do {
                try await self.sessionTransfers.run(operation)
            } catch is CancellationError {
                // Match URLSession cancellation so replay leaves the capture eligible for retry.
                throw URLError(.cancelled)
            }
        }
    }
}
