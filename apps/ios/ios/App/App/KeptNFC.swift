import AVFAudio
import Capacitor
import CoreNFC
import Foundation
import KeptNativeStore
import OSLog
import UIKit

// The reader delegates and tag operation completions use the configured main queue.
@MainActor
final class KeptNFC: NSObject, @preconcurrency NFCNDEFReaderSessionDelegate {
    private static let log = Logger(subsystem: "info.keptinventory.nfc", category: "NFC")

    enum Mode {
        case read
        case find
        case inspect(URL)
        case write(URL, expected: String)
    }

    private enum Polling {
        case detecting
        case reading(NFCNDEFTag)
        case awaitingFindDecision
        case restarting(DispatchWorkItem)
    }

    private let mode: Mode
    private let messages: [String: String]
    private let onEvent: ((JSObject) -> Void)?
    /// Scan-session identity for `.find`; echoed in every event/result so stale work is droppable.
    let sessionId: String?
    private var result: ((JSObject) -> Void)?
    private var session: NFCNDEFReaderSession?
    private var polling: Polling = .detecting
    /// Set just before `writeNDEF`: from then on the tag may hold the new payload, so an ended
    /// session is `write_unverified`, never a write that did not start.
    private var writeStarted = false
    private var debouncer = NFCRepeatDebouncer(window: 2.5)

    init(
        mode: Mode,
        messages: [String: String],
        sessionId: String? = nil,
        onEvent: ((JSObject) -> Void)? = nil,
        result: @escaping (JSObject) -> Void
    ) {
        self.mode = mode
        self.messages = messages
        self.sessionId = sessionId
        self.onEvent = onEvent
        self.result = result
    }

    private func event(_ data: JSObject) {
        var payload = data
        if let sessionId { payload["sessionId"] = sessionId }
        onEvent?(payload)
    }

    func start() {
        guard result != nil, session == nil else { return }
        guard NFCNDEFReaderSession.readingAvailable else {
            finish("unavailable")
            return
        }
        let reader = NFCNDEFReaderSession(delegate: self, queue: .main, invalidateAfterFirstRead: false)
        session = reader
        reader.alertMessage = messages["scan"] ?? "Hold the top of your iPhone near one NFC tag."
        reader.begin()
    }

    func cancel() {
        finish(writeStarted ? "write_unverified" : "cancelled")
    }

    func interruptForBackground() {
        guard result != nil else { return }
        Self.log.notice("NFC reader interrupted when the app entered the background.")
        finish(writeStarted ? "write_unverified" : "interrupted")
    }

    func continuePolling(alertMessage: String?) {
        guard case .find = mode, case .awaitingFindDecision = polling, let session else { return }
        if let alertMessage, !alertMessage.isEmpty {
            session.alertMessage = alertMessage
        }
        scheduleRestart(in: session, after: 0.35)
    }

    private func scheduleRestart(in session: NFCNDEFReaderSession, after delay: TimeInterval = 0.45) {
        let work = DispatchWorkItem { [weak self, weak session] in
            guard let self, let session, self.session === session else { return }
            self.polling = .detecting
            session.restartPolling()
        }
        polling = .restarting(work)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func finishFind(alertMessage: String?) {
        guard case .find = mode, result != nil else { return }
        if let alertMessage, !alertMessage.isEmpty {
            session?.alertMessage = alertMessage
        }
        finish("matched")
    }

    private func finish(_ state: String, _ data: JSObject = [:]) {
        guard let result else { return }
        self.result = nil
        if case .restarting(let work) = polling { work.cancel() }
        polling = .detecting
        var answer = data
        answer["status"] = state
        if let sessionId { answer["sessionId"] = sessionId }
        if case .write = mode { answer["writeStarted"] = writeStarted }
        if state == "written", let message = messages["written"] {
            session?.alertMessage = message
        } else if state == "matched", let message = messages["matched"], !(session?.alertMessage.isEmpty == false) {
            session?.alertMessage = message
        }
        let activeSession = session
        session = nil
        activeSession?.invalidate()
        result(answer)
    }

    func readerSessionDidBecomeActive(_ session: NFCNDEFReaderSession) {}

    func readerSession(_ session: NFCNDEFReaderSession, didInvalidateWithError error: Error) {
        guard self.session === session else { return }
        self.session = nil
        let code = (error as? NFCReaderError)?.code
        Self.log.notice("Core NFC ended the session with error code \((error as NSError).code, privacy: .public).")
        // The tag may already hold the new payload; only a readback can tell.
        if writeStarted { finish("write_unverified"); return }
        switch code {
        case .readerSessionInvalidationErrorUserCanceled: finish("cancelled")
        case .readerSessionInvalidationErrorSessionTimeout: finish("timeout")
        case .readerSessionInvalidationErrorSystemIsBusy: finish("busy")
        default: finish("interrupted")
        }
    }

    func readerSession(_ session: NFCNDEFReaderSession, didDetectNDEFs messages: [NFCNDEFMessage]) {}

    func readerSession(_ session: NFCNDEFReaderSession, didDetect tags: [NFCNDEFTag]) {
        guard self.session === session, case .detecting = polling else { return }
        guard tags.count == 1, let tag = tags.first else {
            session.alertMessage = messages["multiple"] ?? "Move other tags away and scan one tag."
            scheduleRestart(in: session)
            return
        }
        polling = .reading(tag)
        let sessionID = ObjectIdentifier(session)
        session.connect(to: tag) { [weak self] error in
            DispatchQueue.main.async { [weak self] in
                guard let self, let (session, tag) = self.activeReading(for: sessionID) else { return }
                if let error {
                    self.handleTagReadFailure(error, step: "connect", in: session)
                    return
                }
                self.query(tag, sessionID: sessionID)
            }
        }
    }

    private func activeReading(for sessionID: ObjectIdentifier) -> (NFCNDEFReaderSession, NFCNDEFTag)? {
        guard let session, ObjectIdentifier(session) == sessionID, case .reading(let tag) = polling
        else { return nil }
        return (session, tag)
    }

    private func query(_ tag: NFCNDEFTag, sessionID: ObjectIdentifier) {
        tag.queryNDEFStatus { [weak self] status, capacity, error in
            MainActor.assumeIsolated {
                guard let self, let (session, tag) = self.activeReading(for: sessionID) else { return }
                if let error {
                    self.handleTagReadFailure(error, step: "query NDEF status", in: session)
                    return
                }
                guard status != .notSupported else {
                    if case .find = self.mode {
                        self.findUnsupported(in: session)
                    } else {
                        self.finish("unsupported")
                    }
                    return
                }
                self.read(tag, sessionID: sessionID, writable: status == .readWrite, capacity: capacity)
            }
        }
    }

    private func read(_ tag: NFCNDEFTag, sessionID: ObjectIdentifier, writable: Bool, capacity: Int) {
        tag.readNDEF { [weak self] message, error in
            MainActor.assumeIsolated {
                guard let self, let (session, tag) = self.activeReading(for: sessionID) else { return }
                if let error, (error as? NFCReaderError)?.code != .ndefReaderSessionErrorZeroLengthMessage {
                    self.handleTagReadFailure(error, step: "read NDEF", in: session)
                    return
                }
                self.handleReading(tag, in: session, message: message, writable: writable, capacity: capacity)
            }
        }
    }

    private func findUnsupported(in session: NFCNDEFReaderSession) {
        // A card held still would otherwise buzz and speak every poll.
        guard debouncer.shouldAccept(fingerprint: "unsupported") else {
            scheduleRestart(in: session)
            event(["status": "repeated", "fingerprint": "unsupported"])
            return
        }
        polling = .awaitingFindDecision
        event(["status": "unsupported"])
    }

    private func handleTagReadFailure(_ error: Error, step: String, in session: NFCNDEFReaderSession) {
        let code = (error as? NFCReaderError)?.code
        Self.log.notice("NFC \(step, privacy: .public) failed with error code \((error as NSError).code, privacy: .public).")
        switch (mode, code) {
        case (.find, _),
             (.read, .readerTransceiveErrorRetryExceeded),
             (.read, .readerTransceiveErrorTagConnectionLost),
             (.read, .readerTransceiveErrorTagNotConnected):
            // Moving the phone can drop contact before the first read finishes. Poll again
            // within the same session so the person can reposition while the sheet is open.
            session.alertMessage = messages["retry"] ?? "Hold steady against the tag and try again."
            scheduleRestart(in: session)
        default:
            finish("interrupted")
        }
    }

    private func handleReading(
        _ tag: NFCNDEFTag,
        in session: NFCNDEFReaderSession,
        message: NFCNDEFMessage?,
        writable: Bool,
        capacity: Int
    ) {
        let records = message?.records ?? []
        let contentFingerprint = NDEFRecordSnapshot.fingerprint(records.map(Self.snapshot))
        let fingerprint = writeFingerprint(tag, content: contentFingerprint)
        if case .find = mode, !debouncer.shouldAccept(fingerprint: contentFingerprint) {
            scheduleRestart(in: session)
            event(["status": "repeated", "fingerprint": fingerprint])
            return
        }

        let existing = records.count == 1 ? records[0].wellKnownTypeURIPayload()?.absoluteString : nil
        var metadata: JSObject = [
            "fingerprint": fingerprint, "occupied": !records.isEmpty,
            "writable": writable, "capacity": capacity
        ]
        if let existing { metadata["url"] = existing }
        switch mode {
        case .read:
            finish(existing != nil ? "read" : records.isEmpty ? "blank" : "malformed", metadata)
        case .find:
            metadata["status"] = existing != nil ? "read" : records.isEmpty ? "blank" : "malformed"
            polling = .awaitingFindDecision
            event(metadata)
        case .inspect(let url):
            guard let payload = NFCNDEFPayload.wellKnownTypeURIPayload(url: url) else {
                finish("malformed")
                return
            }
            let message = NFCNDEFMessage(records: [payload])
            metadata["required"] = message.length
            finish("inspected", metadata)
        case .write(let url, let expected):
            guard fingerprint == expected else { finish("changed", metadata); return }
            if existing == url.absoluteString { finish("written"); return }
            guard writable else { finish("read_only"); return }
            guard let payload = NFCNDEFPayload.wellKnownTypeURIPayload(url: url) else {
                finish("malformed")
                return
            }
            let intended = NFCNDEFMessage(records: [payload])
            guard intended.length <= capacity else { finish("too_small"); return }
            write(intended, expected: Self.snapshot(payload), to: tag, sessionID: ObjectIdentifier(session))
        }
    }

    private func write(
        _ intended: NFCNDEFMessage,
        expected: NDEFRecordSnapshot,
        to tag: NFCNDEFTag,
        sessionID: ObjectIdentifier
    ) {
        writeStarted = true
        tag.writeNDEF(intended) { [weak self] error in
            MainActor.assumeIsolated {
                guard let self, let (_, tag) = self.activeReading(for: sessionID) else { return }
                guard error == nil else { self.finish("write_unverified"); return }
                self.verify(expected, on: tag, sessionID: sessionID)
            }
        }
    }

    private func verify(_ expected: NDEFRecordSnapshot, on tag: NFCNDEFTag, sessionID: ObjectIdentifier) {
        tag.readNDEF { [weak self] actual, error in
            MainActor.assumeIsolated {
                guard let self, self.activeReading(for: sessionID) != nil else { return }
                // We wrote exactly one record. Check the count and every field.
                guard error == nil, let records = actual?.records, records.count == 1,
                      Self.snapshot(records[0]) == expected else {
                    self.finish("write_unverified")
                    return
                }
                self.finish("written")
            }
        }
    }

    private static func snapshot(_ record: NFCNDEFPayload) -> NDEFRecordSnapshot {
        NDEFRecordSnapshot(
            typeNameFormat: record.typeNameFormat.rawValue,
            type: record.type,
            identifier: record.identifier,
            payload: record.payload
        )
    }

    private func writeFingerprint(_ tag: NFCNDEFTag, content: String) -> String {
        let chip: (String, Data)
        switch tag {
        case let value as NFCMiFareTag: chip = ("mifare", value.identifier)
        case let value as NFCISO15693Tag: chip = ("iso15693", value.identifier)
        case let value as NFCISO7816Tag: chip = ("iso7816", value.identifier)
        case let value as NFCFeliCaTag: chip = ("felica", value.currentIDm)
        default: return content
        }
        return NDEFRecordSnapshot.tagFingerprint(content: content, technology: chip.0, identifier: chip.1)
    }
}

final class KeptMatchFeedback {
    private var sound: AVAudioPlayer?
    private let success = UINotificationFeedbackGenerator()
    private let impact = UIImpactFeedbackGenerator(style: .light)
    /// Made once: the same two notes every time.
    private static let chimeData = chime()

    func playMatch(announcement: String? = nil) {
        success.notificationOccurred(.success)
        success.prepare()
        do {
            try AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default)
            if sound == nil { sound = try AVAudioPlayer(data: Self.chimeData) }
            sound?.currentTime = 0
            sound?.play()
        } catch {
            // Visual feedback still works when the system is using the audio session.
        }
        if let announcement, !announcement.isEmpty {
            UIAccessibility.post(notification: .announcement, argument: announcement)
        }
    }

    func playNonMatch(announcement: String? = nil) {
        impact.impactOccurred()
        impact.prepare()
        if let announcement, !announcement.isEmpty {
            UIAccessibility.post(notification: .announcement, argument: announcement)
        }
    }

    private static func chime() -> Data {
        let sampleRate = 12_000
        let noteSamples = 1_200
        var wave = Data("RIFF".utf8)
        func int(_ number: UInt32) {
            var value = number.littleEndian
            withUnsafeBytes(of: &value) { wave.append(contentsOf: $0) }
        }
        func short(_ number: Int16) {
            var value = number.littleEndian
            withUnsafeBytes(of: &value) { wave.append(contentsOf: $0) }
        }
        let bytes = UInt32(noteSamples * 4)
        int(36 + bytes)
        wave.append(Data("WAVEfmt ".utf8))
        int(16); short(1); short(1)
        int(UInt32(sampleRate)); int(UInt32(sampleRate * 2))
        short(2); short(16)
        wave.append(Data("data".utf8))
        int(bytes)
        for frequency in [880.0, 1320.0] {
            for index in 0..<noteSamples {
                let amplitude = min(Double(index) / 60, Double(noteSamples - index) / 300, 1)
                let angle = 2 * Double.pi * frequency * Double(index) / Double(sampleRate)
                short(Int16(4000 * amplitude * sin(angle)))
            }
        }
        return wave
    }
}
