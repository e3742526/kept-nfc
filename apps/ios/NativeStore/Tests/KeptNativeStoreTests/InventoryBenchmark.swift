import Foundation
import SQLite3
import XCTest
@testable import KeptNativeStore

// Opt-in because timings are host dependent. Each lane starts from the same on-disk cache.
final class InventoryBenchmark: XCTestCase {
    func testInventoryDetailAndCaptureCosts() throws {
        guard let path = ProcessInfo.processInfo.environment["KEPT_INVENTORY_BENCHMARK_INPUT"] else {
            throw XCTSkip("Set KEPT_INVENTORY_BENCHMARK_INPUT to a synthetic inventory JSON fixture.")
        }
        let raw = try String(contentsOfFile: path, encoding: .utf8)
        let snapshot = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        let things = try XCTUnwrap(snapshot["things"] as? [[String: Any]])
        // Time a record at the far end of the cache as well as the first row.
        let records = [try XCTUnwrap(things.first), try XCTUnwrap(things.last)]
        let context = "fixture|account|epoch"
        for repeatIndex in 0..<5 {
            for record in records {
                let item = try XCTUnwrap(record["id"] as? String)
                let location = try XCTUnwrap(record["locationId"] as? String)
                let detail = ["id": item, "notes": "Changed workshop notes — verify after reopen.", "attachments": []] as [String: Any]
                let detailJSON = String(decoding: try JSONSerialization.data(withJSONObject: detail), as: UTF8.self)
                var updated = snapshot
                var details = try XCTUnwrap(snapshot["details"] as? [String: Any])
                details[item] = detail
                updated["details"] = details
                let full = String(decoding: try JSONSerialization.data(withJSONObject: updated), as: UTF8.self)
                for scoped in (repeatIndex.isMultiple(of: 2) ? [false, true] : [true, false]) {
                    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    defer { try? FileManager.default.removeItem(at: root) }
                    let outbox = try Outbox(root: root)
                    try outbox.saveCache(context: context, contents: raw)
                    let wal = root.appendingPathComponent("outbox.sqlite-wal")
                    var handle: OpaquePointer?
                    let db = root.appendingPathComponent("outbox.sqlite")
                    XCTAssertEqual(sqlite3_open_v2(db.path, &handle, SQLITE_OPEN_READWRITE, nil), SQLITE_OK)
                    defer { sqlite3_close(handle) }
                    XCTAssertEqual(sqlite3_wal_checkpoint_v2(handle, nil, SQLITE_CHECKPOINT_TRUNCATE, nil, nil), SQLITE_OK)
                    let start = DispatchTime.now().uptimeNanoseconds
                    if scoped {
                        XCTAssertTrue(try outbox.benchmarkInventoryDetailPatch(context: context, id: item, location: location, detail: detailJSON))
                    } else {
                        try outbox.saveCache(context: context, contents: full)
                    }
                    let saveMs = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6
                    let walBytes = try XCTUnwrap(try wal.resourceValues(forKeys: [.fileSizeKey]).fileSize)
                    let readback = try XCTUnwrap(try outbox.inventoryRefreshCache(context: context))
                    let projected = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(readback.utf8)) as? [String: Any])
                    let stored = try XCTUnwrap((projected["details"] as? [String: [String: Any]])?[item])
                    XCTAssertEqual(stored["notes"] as? String, detail["notes"] as? String)

                    let captureID = UUID().uuidString
                    let commitStart = DispatchTime.now().uptimeNanoseconds
                    _ = try outbox.commit(context: context, id: captureID, payload: "{}", takenAt: "2026-11-29T00:00:00Z", files: [])
                    let commitMs = Double(DispatchTime.now().uptimeNanoseconds - commitStart) / 1e6
                    XCTAssertEqual(try outbox.pending(context: context).count, 1)
                    let actorProbeMs = saveMs + commitMs
                    print("inventory-benchmark,\(things.count),\(item),\(scoped),\(saveMs),\(walBytes),\(actorProbeMs)")
                }
            }
        }
    }
}

private extension Outbox {
    /// Patch a reusable snapshot only while it still contains the record and its location.
    /// The candidate size and membership checks are part of the same SQLite statement.
    func benchmarkInventoryDetailPatch(context: String, id: String, location: String, detail: String) throws -> Bool {
        guard !context.isEmpty, context.utf8.count <= 1024,
              UUID(uuidString: id) != nil, UUID(uuidString: location) != nil,
              detail.utf8.count <= (32 * 1024 * 1024) else { return false }
        let path = "$.details.\"\(id)\""
        return try query("""
            WITH patch AS MATERIALIZED (
                SELECT CASE WHEN json_valid(contents) THEN
                    CASE WHEN json_extract(?1, '$.id') = ?2
                        AND EXISTS (
                            SELECT 1 FROM json_each(contents, '$.things') AS thing
                            WHERE json_extract(thing.value, '$.id') = ?2
                                AND json_extract(thing.value, '$.locationId') = ?3
                                AND COALESCE(json_extract(thing.value, '$.deleted'), 0) = 0
                        ) AND EXISTS (
                            SELECT 1 FROM json_each(contents, '$.locations') AS location
                            WHERE json_extract(location.value, '$.id') = ?3
                        ) THEN json_set(
                            CASE WHEN json_type(contents, '$.details') = 'object' THEN contents
                                ELSE json_set(contents, '$.details', json('{}')) END,
                            ?4, json(?1)
                        )
                    END
                END AS contents FROM cache WHERE context = ?5
            )
            UPDATE cache SET contents = patch.contents FROM patch
            WHERE context = ?5 AND length(CAST(patch.contents AS BLOB)) <= CAST(?6 AS INTEGER)
            RETURNING 1
            """, [detail, id, location, path, context, String((32 * 1024 * 1024))]) { _ in true }.first ?? false
    }
}
