#if os(iOS)
import CoreBluetooth
import Foundation

public struct NiimbotDevice {
    public let id: UUID
    public let name: String
}

/// Owns one foreground BLE operation at a time. Only an explicit choice is connected, and a
/// healthy connection is kept for a short while for the next job (see `PrinterLinks`).
@MainActor
public final class NiimbotBluetooth {
    /// Long enough for a status check then a print, or the next part of a batch.
    public static let idleSeconds: TimeInterval = 20
    private let links = PrinterLinks<BluetoothLink>(idleSeconds: NiimbotBluetooth.idleSeconds) { BluetoothLink() }

    public init() {}

    public func discover(showOtherDevices: Bool) async throws -> [NiimbotDevice] {
        try await links.scan { link in
            try await link.discover(showOtherDevices: showOtherDevices)
        }
    }

    public func identify(_ id: UUID) async throws -> NiimbotIdentity {
        try await links.use(id, keep: { _ in true }) { link, reused in
            try await NiimbotV4(transport: link).identify(details: true, greet: !reused)
        }
    }

    /// `progress` is called on the main actor with the labels the printer reports as printed and
    /// the job's total.
    public func print(
        _ id: UUID, pages: [NiimbotPage], copies: Int, density: Int,
        progress: @escaping @MainActor (_ completed: Int, _ total: Int) -> Void = { _, _ in }
    ) async throws -> NiimbotPrintResult {
        do {
            return try await links.use(id, keep: { $0.state == .completed }) { link, reused in
                let signpost = PrintSignposts.begin(.transmit)
                defer { PrintSignposts.end(signpost) }
                return try await NiimbotV4(transport: link).print(
                    pages: pages, copies: copies, density: density, greet: !reused
                ) { progress($0, pages.count * copies) }
            }
        } catch NiimbotError.cancelled {
            return NiimbotPrintResult(state: .cancelled, completed: 0)
        }
    }

    /// Stops the current operation and closes a connection kept for reuse.
    public func cancel() { links.cancel() }
}

/// CoreBluetooth calls both delegates on the main queue. Every wait suspends until a delegate
/// callback makes its condition true, a failure is recorded, or its deadline passes. Nothing
/// polls.
@MainActor
private final class BluetoothLink: NSObject, @preconcurrency CBCentralManagerDelegate,
    @preconcurrency CBPeripheralDelegate, NiimbotTransport, PrinterLink {
    private let serviceID = CBUUID(string: "E7810A71-73AE-499D-8C15-FAA9AEF0C3F2")
    private let characteristicID = CBUUID(string: "BEF8D6C9-9C21-4C9E-B632-BD58C1009F9F")
    private lazy var central = CBCentralManager(delegate: self, queue: .main,
        options: [CBCentralManagerOptionShowPowerAlertKey: false])
    private var selected: CBPeripheral?
    private var channel: CBCharacteristic?
    private var devices: [UUID: NiimbotDevice] = [:]
    private var possiblePrinters: Set<UUID> = []
    private var scanningFor: UUID?
    private var includeOtherDevices = false
    private var failure: NiimbotError?
    private var cancelled = false
    private var frames = NiimbotFrames()
    private var wanted: UInt8?
    private var reply: NiimbotPacket?
    private var refused = false
    var lastReceivedRow: Int?

    private struct Waiter {
        let until: () -> Bool
        let continuation: CheckedContinuation<Void, Error>
        let deadline: Task<Void, Never>
    }

    private var waiters: [Int: Waiter] = [:]
    private var nextWaiter = 0

    var isHealthy: Bool {
        guard !cancelled, failure == nil, central.state == .poweredOn, let selected, let channel else { return false }
        return selected.state == .connected && channel.isNotifying
    }

    func discover(showOtherDevices: Bool) async throws -> [NiimbotDevice] {
        try await ready()
        includeOtherDevices = showOtherDevices
        // B1 Pro can omit the service UUID from its advertising packets.
        central.scanForPeripherals(withServices: nil)
        defer { central.stopScan() }
        do { try await wait(4) { false } } catch NiimbotError.timeout {}
        return devices.values.sorted {
            let firstIsPrinter = possiblePrinters.contains($0.id)
            let secondIsPrinter = possiblePrinters.contains($1.id)
            if firstIsPrinter != secondIsPrinter { return firstIsPrinter }
            return $0.name < $1.name
        }
    }

    func connect(_ id: UUID) async throws {
        try await ready()
        selected = central.retrievePeripherals(withIdentifiers: [id]).first
        if selected == nil {
            scanningFor = id
            central.scanForPeripherals(withServices: nil)
            defer {
                central.stopScan()
                scanningFor = nil
            }
            try await wait(5, error: .unavailable) { self.selected != nil }
        }
        guard let printer = selected else { throw NiimbotError.unavailable }
        printer.delegate = self
        central.connect(printer)
        try await wait(9, error: .unavailable) { self.channel?.isNotifying == true }
    }

    func request(_ packet: NiimbotPacket, response: UInt8, timeout: TimeInterval) async throws -> NiimbotPacket {
        guard wanted == nil else { throw NiimbotError.busy }
        wanted = response
        reply = nil
        refused = false
        defer {
            wanted = nil
            reply = nil
            refused = false
        }
        try await send(packet.encoded)
        try await wait(timeout) { self.reply != nil || self.refused }
        guard let reply else { throw NiimbotError.rejected }
        return reply
    }

    func send(_ data: Data) async throws {
        try check()
        guard let printer = selected, let channel, printer.state == .connected, channel.isNotifying
        else { throw NiimbotError.disconnected }
        // Keep each protocol frame intact and give the printer one frame per BLE write.
        guard data.count <= printer.maximumWriteValueLength(for: .withoutResponse)
        else { throw NiimbotError.unsupportedPrinter }
        // CoreBluetooth reports a full write queue; `peripheralIsReady` resumes this wait.
        try await wait(4) { printer.canSendWriteWithoutResponse }
        try check()
        printer.writeValue(data, for: channel, type: .withoutResponse)
        if data.count > 2 && (data[2] == 0x84 || data[2] == 0x85) {
            // Image rows keep the reference clients' 10 ms packet interval (NiimBlue's
            // `packetIntervalMs`). It is pacing the printer needs, not a poll.
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func ready() async throws {
        _ = central
        try await wait(30) { self.central.state == .poweredOn }
    }

    private func wait(
        _ seconds: TimeInterval, error: NiimbotError = .timeout, until predicate: @escaping () -> Bool
    ) async throws {
        try check()
        if predicate() { return }
        let id = nextWaiter
        nextWaiter += 1
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let deadline = Task { @MainActor [weak self] in
                    do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
                    guard let self else { return }
                    // A recorded failure explains a deadline better than the timeout does.
                    do {
                        try self.linkState()
                        self.resume(id, throwing: error)
                    } catch let failure {
                        self.resume(id, throwing: failure)
                    }
                }
                waiters[id] = Waiter(until: predicate, continuation: continuation, deadline: deadline)
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resume(id, throwing: CancellationError()) }
        }
    }

    private func resume(_ id: Int, throwing error: Error? = nil) {
        guard let waiter = waiters.removeValue(forKey: id) else { return }
        waiter.deadline.cancel()
        if let error { waiter.continuation.resume(throwing: error) } else { waiter.continuation.resume() }
    }

    /// Re-evaluates every pending wait after a delegate callback or a state change.
    private func signal() {
        for (id, waiter) in waiters {
            do {
                try linkState()
                if waiter.until() { resume(id) }
            } catch {
                resume(id, throwing: error)
            }
        }
    }

    private func check() throws {
        try Task.checkCancellation()
        try linkState()
    }

    private func linkState() throws {
        if cancelled { throw NiimbotError.cancelled }
        if let failure { throw failure }
        switch central.state {
        case .unauthorized: throw NiimbotError.bluetoothDenied
        case .poweredOff: throw NiimbotError.bluetoothOff
        case .unsupported: throw NiimbotError.bluetoothUnavailable
        default: break
        }
    }

    func cancel() {
        cancelled = true
        signal()
        close()
    }

    func close() {
        if central.state == .poweredOn { central.stopScan() }
        if let printer = selected {
            printer.delegate = nil
            if central.state == .poweredOn { central.cancelPeripheralConnection(printer) }
        }
        selected = nil
        channel = nil
        central.delegate = nil
        for id in waiters.keys { resume(id, throwing: cancelled ? NiimbotError.cancelled : NiimbotError.disconnected) }
    }

    private static func printerName(_ name: String) -> Bool {
        let upper = name.uppercased()
        return upper.hasPrefix("B1") || upper.contains("NIIMBOT")
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) { signal() }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        if let id = scanningFor {
            if peripheral.identifier == id {
                selected = peripheral
                signal()
            }
            return
        }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        // A service match is also a useful hint on firmware that advertises the service.
        let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        guard let name, !name.isEmpty else { return }
        let id = peripheral.identifier
        let isPrinter = Self.printerName(name) || services.contains(serviceID)
        guard includeOtherDevices || isPrinter else { return }
        if devices[id] == nil && devices.count >= 50 {
            guard isPrinter, let other = devices.keys.first(where: { !possiblePrinters.contains($0) }) else { return }
            devices.removeValue(forKey: other)
        }
        if isPrinter { possiblePrinters.insert(id) }
        devices[id] = NiimbotDevice(id: id, name: String(name.prefix(100)))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard peripheral === selected else { return }
        peripheral.discoverServices([serviceID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        if peripheral === selected {
            failure = .unavailable
            signal()
        }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        if peripheral === selected {
            failure = .disconnected
            signal()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard peripheral === selected else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID })
        else {
            failure = .unsupportedPrinter
            signal()
            return
        }
        peripheral.discoverCharacteristics([characteristicID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard peripheral === selected else { return }
        guard error == nil, let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicID }),
              characteristic.properties.contains(.writeWithoutResponse),
              characteristic.properties.contains(.notify) || characteristic.properties.contains(.indicate)
        else {
            failure = .unsupportedPrinter
            signal()
            return
        }
        channel = characteristic
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === selected, characteristic === channel else { return }
        if error != nil || !characteristic.isNotifying { failure = .disconnected }
        signal()
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        if peripheral === selected { signal() }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === selected, characteristic === channel else { return }
        guard error == nil, let data = characteristic.value else {
            failure = .disconnected
            signal()
            return
        }
        for frame in frames.receive(data) {
            if frame.command == 0xD3, frame.payload.count >= 2 {
                let row = (Int(frame.payload[0]) << 8) | Int(frame.payload[1])
                lastReceivedRow = max(lastReceivedRow ?? row, row)
            } else if frame.command == wanted, reply == nil {
                reply = frame
            } else if wanted != nil, frame.command == 0x00 || frame.command == 0xDB {
                refused = true
            }
        }
        signal()
    }
}
#endif
