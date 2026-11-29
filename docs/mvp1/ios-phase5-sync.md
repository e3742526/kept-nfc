# Phase 5 iPhone synchronization and transfers

Phase 5 reduces the work done during capture replay and inventory refresh. It started from `b56c8e06` on the local `perf/ios-phase-5-sync` branch. The implementation is in `de5c97cf`. The iOS target is a UIKit and Capacitor host for the React phone interface, with an iOS 18 minimum and Swift Package Manager dependencies. The standard web app also serves Android browsers. [iPhone architecture](../../apps/ios/README.md)

## Revised plan and implementation

| Step | Decision and delivered change | Acceptance evidence |
| --- | --- | --- |
| 1. Trace the current path | Reuse the existing Swift URLSession, Keychain checks, protected originals, SQLite queues and current inventory cache. The shared sender owns operation order and error handling. | The checked-out app already uses file-backed transfers, sent-state checkpoints, and batched settlement. [Native bridge](../../apps/ios/ios/App/App/KeptBridge.swift), [shared sender](../../apps/web/src/offline/send-queue.ts) |
| 2. Move local queue coordination into Swift | Mark the selected rows sent and return them in queue order in one SQLite transaction. Unblock rows in place under the active context. Read pending entries, storage counters, completions and held entries in one bridge action. | Swift tests cover taken-back, answered, blocked and unrelated rows, plus reopening and context isolation. Vitest covers the native and browser adapter paths. [Native queue](../../apps/ios/NativeStore/Sources/KeptNativeStore/SyncQueue.swift), [outbox](../../apps/ios/NativeStore/Sources/KeptNativeStore/Outbox.swift) |
| 3. Reduce repeated network work | Share successful capability negotiation within one replay pass. Check each capture’s required version and renegotiate after a capture failure or on the next pass. Coalesce passive lifecycle events over 150 ms, retain the 45-second foreground timer, and run one follow-up if a save or explicit retry arrives mid-pass. | Fixture tests cover a mix of supported and unsupported captures, a foreground event burst, and a save that arrives after the queue has already been read. [Replay](../../apps/web/src/native/outbox.ts), [refresh](../../apps/web/src/native/main.tsx) |
| 4. Reduce snapshot payloads | Use the server’s existing type and tag hashes across pages and completed refreshes. Persist each hash with its list in the existing cache. Publish only after a complete snapshot and guard against late startup cache reads. | Tests cover the legacy cache projection, a changed tag list, and an interrupted pass preserving the last completed cache. [Native inventory](../../apps/web/src/native/inventory.ts), [server snapshot](../../apps/server/src/sync/snapshot.ts) |
| 5. Cancel obsolete transfers | Track file-backed original uploads and Quick Look downloads so session termination stops them. Keep the original and the frozen replay identifiers until the server confirms the operation and its attachments. | The Swift transport fixture observes cancellation inside URLSession for both file-backed directions. The shared replay tests cover a lost response and retention on auth or restore errors. [Session transfers](../../apps/ios/NativeStore/Sources/KeptNativeStore/SessionTransfers.swift), [native replay tests](../../apps/web/src/native/outbox.test.ts) |

The app continues to fetch full inventory snapshots. Incremental inventory rows require equivalence checks for capped sets, revoked locations, and fields derived from related records. Photo derivative attempts remain inline so they can access the original before replay cleanup. The server upload route limits concurrent uploads per account and the native queue orders capture dependencies. Keep uploads sequential until a workload shows that concurrency helps and partial failures can recover with the same replay semantics. [Snapshot page logic](../../apps/server/src/sync/snapshot.ts), [upload contract](../../apps/server/src/files/upload.ts)

The changes reuse the current API, authentication, storage, image and browser implementations. The branch adds three actions to the bundled Capacitor outbox bridge and uses optional catalog hashes in the existing inventory cache. The host and web assets ship together. Rollback is a code revert with a matching host and bundle, with the same SQLite rows and original file formats. Package manifests, minimum OS, entitlements and signing requirements follow the previous build.

## Request and payload measurements

| Fixture workload | Before | After |
| --- | ---: | ---: |
| Native activation followed 50 ms later by visibility and online events, excluding startup | 2 account checks and 2 full snapshot passes | 1 account check and 1 full snapshot pass |
| Three replay candidates, including one compatibility hold | 3 capability requests, 261 JSON response bytes | 1 capability request, 87 JSON response bytes |
| Seeded server snapshot with unchanged type and tag lists | 1 page, 9,594 JSON response bytes | 1 page, 3,741 JSON response bytes |
| Read pending, held, completed and storage state around one successful refresh | 8 bridge calls | 2 bridge calls |
| Mark and return a selected outgoing batch | 2 bridge calls with a full queue response | 1 bridge call returning the selected rows |

Foreground and compatibility counts came from running the same fixture assertions at the start revision and on this branch. The HTTP byte figures are the UTF-8 size of the uncompressed JSON bodies and exclude headers, URLs and compression. For the snapshot probe, the same Postgres fixture fetched the same page with and without the hashes and counted `Buffer.byteLength(JSON.stringify(page))`. Bridge call counts refer to the specified actions.

## Verification

- Swift package tests passed, 24 tests across Outbox, SyncQueue and file-backed session cancellation.
- Web tests passed, 73 across six focused files and six selected React app workflows. The label and capped-snapshot fixtures reproduced two early DOM assertions at the start revision. They now wait for the same controls to render.
- Server tests passed, 72 across native compatibility, operation replay, snapshots and uploads on development Postgres. The real older-server rollback fixture was skipped because its alternate build was absent.
- Biome, workspace typecheck, production web build and Capacitor bundle build passed. The signed Debug build launched on an iOS 27.0 simulator. The Xcode build reported existing Swift concurrency and print API warnings.
- The signed simulator build also replayed a seeded PDF capture through the real Capacitor bridge and Swift transport against a loopback fixture. The fixture checked the request origin, cookie, account and epoch, stored the operation, then dropped its response. The SQLite row stayed `sent` and the 36-byte original stayed on disk. After relaunch, the fixture received the identical operation with the same key, followed by attachment verification and snapshot fetch. It received one file upload total. SQLite recorded `synced` and cleared the pending rows. This smoke test used a synthetic Keychain session.
- Physical-device Apple sign-in, camera, NFC, printing, weak-network throughput, and device timing, memory, CPU, and energy measurements remain unverified. The fixture counts above quantify work removed from the tested paths.

## Reproduce the checks

Run from the repository root with Node 24 and the pinned pnpm version.

```sh
swift test --package-path apps/ios/NativeStore --filter 'OutboxTests|SyncQueueTests|SessionTransfersTests'
pnpm exec vitest run --project @kept/web \
  apps/web/src/native/{adapters,outbox,sync-queue,inventory,place-photo-cache}.test.ts \
  apps/web/src/offline/sync-engine.test.ts
pnpm exec vitest run --project @kept/web apps/web/src/native/native-app.test.tsx \
  -t 'coalesces native activation|replays a capture saved while|saves Lost and Found|held pre-restore|shares the current record label|loads places beyond'
docker compose -f compose.dev.yaml up -d --wait db
KEPT_TEST_WORKERS=2 pnpm exec vitest run --project @kept/server \
  apps/server/src/sync/{native-compat,ops,snapshot}.test.ts apps/server/src/files/upload.test.ts
pnpm typecheck
pnpm --filter @kept/web build
pnpm --filter @kept/ios sync
xcodebuild -project apps/ios/ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS Simulator' CODE_SIGN_IDENTITY=- build
```

For the request-count comparison, run the foreground and compatibility fixture tests at `b56c8e06` and on this branch. The baseline fails the reduced-count assertions with the counts in the table. To reproduce the byte comparison, use the existing scoped tags snapshot fixture and repeat the same page with `typesHash` and `tagsHash` from the first response. The endpoint and fixtures are shared with the browser. [Snapshot tests](../../apps/server/src/sync/snapshot.test.ts)

## Integration

`KeptBridge.swift`, `adapters.ts` and `main.tsx` are shared with other iOS work. Integrate the bridge actions and their callers together. The expected overlap with Phase 3 is in those files. AI request execution and native image transforms keep their existing entry points. Phase 7 can profile the cost of full snapshot rows, cached gallery revalidation and inline derivative work on a physical iPhone before changing their execution policies.
