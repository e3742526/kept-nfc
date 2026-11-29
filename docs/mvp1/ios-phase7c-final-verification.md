# Phase 7C independent qualification

November 29, 2026. The review started at `925401a4672b7ea013c5b3b6ac283513f0c969d4`. The first fetch found `origin/main` at `ddbb49633a18f16d312c82f24a9a92c8b8404e52`, an ancestor of the four Phase 7B commits. During verification, `origin/main` advanced to `2f82d005`, merging Phase 7B through PR #13 with a file tree identical to the tested baseline. The candidate contains the earlier image, printing, NFC, camera, inventory, sync, AI and UI work. `2d17b852` is the historical anchor before the first Phase 1 benchmark and image-engine commits. The repeated UI timing comparison starts at the later, buildable pre-7A revision `35deac02`.

Phase 7C examined active entry points and recorded findings before comparing the earlier measurements. It retained the hybrid architecture and checked permission changes and durability before timing work. The test selection used the relevant native Swift package, web/camera/thermal files, server authorization and replay files, and five Playwright specs against disposable PostgreSQL instances. The repository-wide suites remain CI work. Hardware qualification remains a separate gate.

## Architecture and phase verification

The app runs the packaged React interface in a UIKit/Capacitor `WKWebView` on iOS 18 and later. The privileged Swift bridge is restricted to the bundled app. Standard web uses its own Vite entry, service worker and IndexedDB for web offline data. The iOS native and web builds both passed.

| Phase and subsystem | Active path and ownership | Evidence and limits |
| --- | --- | --- |
| 1. Photos and files | Swift `KeptPhotos`, `PhotoFiles`, `PhotoProcessor` and `PhotoWork` own Photos/Files picks, native file handles, ImageIO derivatives and scoped `kept-image:` previews. Native selections cross the bridge as metadata. Browser-backed files use the existing staging fallback. | Swift tests cover orientation, generation, leases, cleanup and concurrent thumbnail admission. The Release host benchmark verifies the original hashes after staging through both paths. Physical acquisition and pressure remain open. |
| 2. Camera and scanner | The iOS native still-camera picker requires `KeptNativeCameraProfile` and an available camera. The ordinary camera fallback uses the WebView file input. Live scans use `getUserMedia` and a browser worker with `BarcodeDetector` or ZXing/WASM, with a main-thread fallback. Still-image codes on native assets use Vision. | Worker tests, browser fake-camera QR/Data Matrix and printed-code scans, and app workflow fixtures passed. Physical cameras, interruptions and the full barcode-format matrix remain open. |
| 3. AI and visual retrieval | `KeptCaptureAI` and `ChatGPTPlan` prepare native image inputs and choose the configured Apple Intelligence, ChatGPT plan or SheepKeep server path. The client guards cancelled UI updates. Visual retrieval sends an image or text query to the server. OpenCLIP 512-dimensional embeddings and ranking are server-side. | Recorded/mocked proposals, cancellation, review, Assistant and authorized visual retrieval passed. Native file-backed transfer and cancellation code are present. Live Apple Intelligence and ChatGPT, real encoder inference and the historical 230-query ranking comparison were outside this run. |
| 4. Inventory, search and labels | Swift `Outbox` keeps a scoped SQLite JSON row and provides a projected refresh read. Snapshot assembly, in-memory indexes, filtering, search and offline label resolution run in TypeScript; online queries use Postgres-backed APIs. | Swift projection and clear/reopen tests, browser offline search, inventory and label tests, and server snapshot and search tests passed. The current record-shape and search paths are integrated. |
| 5. Transfers and sync | `KeptHTTP` and `SessionTransfers` hold the connection, file-backed requests and scoped credentials. Swift holds originals, capture manifests and frozen op payloads in the local filesystem and SQLite. TypeScript owns replay and refresh orchestration. The server owns mutations and idempotency. | Swift storage/restart and transport tests, React replay and restore-hold tests, Postgres idempotency and permission tests, and real simulator bridge replay passed. The simulator used a synthetic session and a loopback fixture. |
| 6A. Printing | Shared TypeScript builds the thermal document and browser fallbacks. Swift `KeptPrintKit` renders iOS PDF and mono raster output and sends NIIMBOT jobs over CoreBluetooth. | Swift rendering, protocol fixtures and recovery tests passed. Chromium verified browser PDFs, templates, prepared job settings and reprint. Physical dimensions, Bluetooth recovery and output quality require actual printers. |
| 6B. NFC | `KeptNFC` uses Core NFC for NDEF read, inspect, two-step write/readback and Find. `NFCLogic` owns URL validation, fingerprints and duplicate suppression. Shared React resolves labels and presents status. | Logic and mocked app sessions cover ambiguous, interrupted and late results, recovery, enrollment and Find. Radio behavior remains open. |
| 7A. Startup and Browse | Packaged React defers Scan, Find, enrollment, History and Logs. Cached Browse filters and orders the complete cached scope, then renders pages of up to 40 rows. Search reuses terms for unchanged records. | Production bundle guard, headless WebKit and React pagination/focus/navigation checks passed. WebKit held the History chunk, switched to More, then verified History appeared only after selecting it again. |
| 7B and 7C. System performance | Indexed pending destinations share cached lookup structures. A serialized inventory publisher avoids unchanged detail writes, reconciles newer memory with snapshots and applies location permission changes as each page arrives. | WebKit write and lookup counts, cache fault injection, Swift storage and an independent SQLite comparison passed. Device timing and mixed hardware contention remain open. |

[iOS host and package](../../apps/ios/README.md) · [Native web entry](../../apps/web/src/native/main.tsx) · [Inventory and cache](../../apps/web/src/native/inventory.ts) · [Scanner worker](../../apps/web/src/camera/scan.worker.ts) · [Visual retrieval](../../scripts/visual-retrieval/README.md)

## Confirmed findings

| ID | Severity | Evidence | Resolution |
| --- | --- | --- | --- |
| 7C-01 | P1 | `initialRevision !== cacheWriteRevision.current` compared successful disk writes alone. With a held snapshot and one injected detail write failure, the completed snapshot lost the newly read note. | The ordered write path reconciles from current memory when it contains new or unsaved work, keeping only details for surviving items. The regression failed before the change and passes now. |
| 7C-02 | P0 | The client waited for `page.complete` before honoring location scope. A first page excluding a revoked fixture location followed by a network interruption left that location visible and persisted. | Apply narrowing before requesting another page, reset affected record/photo navigation and search, and persist the narrowed copy. If replacement fails, use the session-checked advisory cache clear. A delayed record response cannot restore the revoked detail. Test cases include late responses, interrupted paging, failed replacement and an offline relaunch. |
| 7C-03 | P2 | Two AI tests expected the earlier adapter signatures. The current callers pass an `AbortSignal`. One test also queried an input before the deferred form mounted. | Assert cancellation support in the existing tests and wait for the picker. |
| 7C-04 | P2 | The drawer-reprint Playwright spec waited for the printer profile controls outside the current settings dialog. It timed out on desktop and phone. | The test now opens the settings dialog, saves the queue and checks that the prepared job retains the prior queue. Both projects passed on rerun. |

[Publisher](../../apps/web/src/native/main.tsx) · [Native cache bridge](../../apps/ios/ios/App/App/KeptBridge.swift) · [App regressions](../../apps/web/src/native/native-app.test.tsx) · [Printer regression](../../apps/web/e2e/labels-print.spec.ts)

## Feature parity and data integrity

| Workflow | Result |
| --- | --- |
| Inventory create, edit, move, trash and restore; rooms and nested containers | Native React workflows and server mutation tests passed. Cached Browse retains total, ordering, sort/filter reset, record return, grid switch and focus. Browse Search still reaches every cached match. Browser Find covers the current page since the continuous cached list became paginated. |
| QR, printed labels, legacy aliases and barcode lookup | Browser fake-camera and native adapter fixtures passed. Offline and online resolution, protected aliases and server label permissions have focused coverage. Physical UPC/EAN variants and leading-zero sweeps remain open. |
| Photo capture, batch review, attachments, provenance and Assistant | Native UI fixtures and browser capture/receipt/review tests passed. Swift checks the file-backed paths and original hashes. Verify live model output and camera permissions on device. |
| Offline capture, replay and recovery | The tests cover request/reply interruption, stable op keys, interrupted settlement, storage failure, per-account and restore-epoch scope, held captures, ordering and retry. The server fixtures verify no duplicate mutation for replayed keys. |
| Printing and NFC | Generated PDF/raster and protocol, NFC logic and mocked Find/enrollment passed. Physical output, tags and Bluetooth remain open. |
| Shared browser application | Chromium phone/desktop specs checked inventory capture, attachment replay, printed-code scanning, printing, PWA cache behavior and the legacy Arabic preference. A signed-in WebKit 26.6 fixture retained Home and Garage after the test server stopped. The navigation was served by the service worker. Safari app and Android device runs remain open. |

Inventory storage is scoped by origin, canonical account and restore epoch. Swift holds the cookie in Keychain and adds account and epoch headers; the server binds requests to those values, applies RLS and rejects unauthorized scope. Server and client tests cover auth refusals, stale epochs, permissions, isolation and idempotency. The simulator fixture is produced from a scratch copy with a simulator compilation guard. The normal signed Release binary passed signature verification and contained none of the fixture session markers. Its authentication path needs a signed device session.

The native store's advisory cache removal is independent of durable captures and their originals. The Swift quota test reads the original bytes and checks another account's cached metadata after eviction. The permission boundary is the latest server scope the client receives. A device learns about remote revocations on its next server contact. If both replacement and eviction fail on an unreadable or read-only store, memory remains narrowed but disk recovery is unverified. Device storage failure and application termination on the write boundary remain separate from the injected adapter error.

## Independent benchmarks

Apple M5, macOS 27.2.1, Node 24.22.3, pnpm 11.23.0, Xcode 27.2 and Swift 6.4.2. The browser tests used Playwright 1.63 WebKit 26.6, production iOS assets, 390 × 844, loopback, synthetic inventory and a mocked Capacitor adapter. Five alternated runs per lane used fresh browser contexts. The browser clock measures navigation to an enabled Browse button, the Browse click through the total, and typing through the filtered count. Timing includes Playwright actions and expects successful terminal states. Ranges are min–max. The sample count does not support tail percentiles. Some runs overlapped other local verification; deterministic byte, row and lookup counts are stronger than those timing samples.

| Metric | Previous report | Independent result | Environment |
| --- | --- | --- | --- |
| Direct startup JS before 7A → 7A → 7B → 7C | 1,222,690 → 889,939 B in 7A, 891,225 B in 7B | 1,222,610 → 889,939 → 891,305 → **891,950 B** | Production packaged build. 7C remains 43,050 B below budget. |
| 7A Browse, 10,000 matches | 2,138 → 48 ms | 5,150 ms (4,734–5,411) → 110 ms (64–833). Mounted rows 10,000 → 40. | Same synthetic WebKit fixture across the pair. Timing magnitude varies with harness and load. |
| 7A offline query through filtered count, 10,000 cached | Prior search microbenchmark measured the function alone | 611 ms (520–9,286) → 102 ms (89–137) | WebKit end-to-end UI timing. Compare within this pair. |
| 7B unchanged detail, 10,000 / 20,000 cached | 8.35 MB / 16.71 MB → 0 | 8,351,096 / 16,713,148 B → **0 B**. Final 10,000 case confirms 0 B. | Browser bridge payload, five runs per lane. Changed detail still writes 8,351,121 B at 10,000. |
| 7B pending destination lookup, 10,000 cached and 100 pending | 14 million → 0 visits in timed fixture | 16 million → **0** in the instrumented run. Both lanes mounted 40 rows. | Instrumented WebKit. Linear visits depend on the render count. Use the plain run for timings. |
| 7B pending Browse, 10,000 cached and 100 pending | 366 → 87 ms | 399 ms (389–841) → 100 ms (93–832). A separate 7B → 7C pair measured 99 ms (93–113) → 100 ms (88–111). | Uninstrumented WebKit on AC power, after the main test batches. The 7B variance includes one slow outlier. |
| Scoped SQLite update, first / last row, 10,000 cached | 19.92 → 41.52 ms / 18.09 → 54.04 ms | Full replacement 18.29 / 18.66 ms, scoped JSON 38.13 / 47.20 ms. Both wrote **8,425,432 WAL bytes**. | Host Swift Release, five paired writes at each position, readback verified. Retain the JSON-row layout. |
| Phase 1 original staging, 100 JPEG fixtures | Native handles removed Base64 bridge payload | 2,480,200 modeled Base64 bytes → **0 photo bytes**. Original SHA-256 verified in both lanes. | Host Swift Release with two small repo JPEGs, five paired runs. No comparable physical latency claim. |

No cumulative speedup or device memory improvement can be inferred across host Swift, mocked WebKit and Simulator. The matched 7A row-bound and 7B payload changes, along with the unchanged SQLite WAL for the discarded proposal, explain the measured work reduction. The small release candidate bundle increase is within the established budget. The browser measurements include startup and search distributions in the raw files. Live cold/warm startup, frames, CPU, battery, temperature and combined image/upload/AI/print workloads require device evidence.

## Runtime and physical-device gate

The normal Release iOS 27.0 simulator build reached the connection screen. The unsigned simulator build reported saved-session Keychain access unavailable. The separate fixture used the application bridge with a scratch-only synthetic session. SQLite readback showed 1,000 cached records, zero pending and one synced completion. The loopback server independently checked the account and epoch headers, the 37-byte original hash, one upload and one capture operation. Relaunching the fixture produced no additional upload or operation. A subsequent cold relaunch with the loopback server stopped showed all 1,000 cached records and the offline status.

Five one-second post-replay samples from that simulator measured 248.5–250.7 MiB of native RSS and 168.0–169.9 MiB of WebContent RSS. These are host process samples from one idle window. A native memory graph reported eight allocations totaling 256 bytes. The relaunch graph with allocation stack logging reported eight allocations totaling 336 bytes, five attributed to Objective-C runtime image loading and three without symbols. Neither graph identified an app-owned retained object. The sample does not establish sustained behavior, WebContent retention or mixed-load bounds.

A signed arm64 Release app built and its signature verified. A paired physical iPhone was reachable, and already held the production bundle identifier. Qualification retained the existing installation and used disposable data. The signed candidate has no on-device outcomes for this run.

| Gate | Status | Acceptance procedure on a spare or prepared iPhone with a fixture server |
| --- | --- | --- |
| Signed auth and isolation | Server and fixture coverage | Sign in with the configured method, switch two fixture accounts, expire one session and change the fixture restore epoch with a pending capture. Check cache separation, held state and original recovery. |
| Camera and scanning | Native file/tests and browser fixture | Grant then deny camera access, capture an oriented original and compare its hash. Scan QR, UPC-A/E, EAN-13/8 and Code 128, including leading zeros. Background and resume while scanning. |
| NFC | Swift logic and bridge mocks | Use blank, occupied, read-only, foreign-origin and small-capacity NDEF tags. Verify confirmation, fingerprint, readback, interruption and Find feedback. |
| Printing | PDF/raster and protocol fixtures | Pair the existing printer, print the PDF and thermal fixtures on the intended stock, measure the label dimensions, and scan the output. Interrupt one batch and verify completed-count recovery. |
| AI and connectivity | Recorded/mocked, simulator loopback | Complete and cancel capture and Assistant photo requests with the configured providers. Disable Wi-Fi during a fixture upload, resume and verify one settled operation with its original intact. |
| Performance and accessibility | Host/simulator, browser focus | Bracket cold and warm startup, cached Browse and scrolling in Instruments. Repeat with sync, photo preparation and print active. Record native and WebContent memory before, during and after, along with CPU, battery and thermals under fixed conditions. On device, check VoiceOver, focus, Dynamic Type, reduced motion, existing localization and RTL layout. |

## Reproduction and integration handoff

The original test failure logs, JSON benchmark samples, simulator screenshots and memory graphs are under `.tmp/phase7c/` in the Phase 7C worktree. Swift passed 73 checks across the native store and print packages, with four opt-in benchmarks or fixtures skipped by default. The image and inventory benchmarks passed on their separate Release invocations. The web run passed 210 tests. The server runs passed 506 tests, with two optional cases skipped. Chromium passed 37 cases in the initial batches and both stale drawer cases in their targeted rerun. Eleven project-specific Playwright cases were skipped by their viewport rules. Repository typechecking, scoped Biome, standard web, server, iOS web bundle and both Release Xcode builds passed.

Source and test commits are `d3391d92`, `411f41fb` and `2b59a16f`. The tip of `optimization/phase-7c-final-verification` adds this report and the linked iOS README updates. Phase 7B is on `main`. The Phase 7C branch remains local. Integrate its web cache policy and Swift bridge action together. A rollback can revert `2b59a16f` and rebuild the bundled web assets and native app together. It uses the existing schema and storage layout. The two test-only commits can be kept independently.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec biome check apps/web/src/native/{adapters.ts,inventory.ts,main.tsx,native-app.test.tsx} apps/web/e2e/labels-print.spec.ts
swift test --package-path apps/ios/NativeStore
pnpm exec vitest run --project @kept/web apps/web/src/native/{native-app,inventory,labels,adapters,outbox,sync-queue,place-photo-cache,scan-decoder,visual-search,photo-details,capture-details}.test.* apps/web/src/components/labels/thermal/native.test.ts apps/web/src/camera/{worker-detect,scan.worker}.test.ts
KEPT_TEST_WORKERS=4 pnpm exec vitest run --project @kept/server apps/server/src/auth/{native,auth.security}.test.ts apps/server/src/sync/{native-compat,snapshot,snapshot.leak,ops,ordering,extras,extras.leak,tag-things}.test.ts apps/server/src/capture/capture.test.ts apps/server/src/things/things.test.ts apps/server/src/search/{search,search.arabic}.test.ts apps/server/src/labels/labels.test.ts apps/server/src/files/{attachments,upload,serve}.test.ts apps/server/src/visual-search/visual-search.test.ts apps/server/test/leak.test.ts
pnpm --filter '@kept/server...' build
pnpm --filter @kept/web build
pnpm --filter @kept/ios sync
KEPT_E2E_INSTANCES=capture,labels,signIn,phone,desktop pnpm --filter @kept/web e2e --project phone --project desktop --workers 2 scan-printed-code.spec.ts labels-print.spec.ts native-auth.spec.ts step3.spec.ts pwa.spec.ts
xcodebuild -project apps/ios/ios/App/App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' DEVELOPMENT_TEAM="$KEPT_IOS_TEAM" build
```

Use the retained Phase 7B benchmark and simulator commands. For 7A, use separate iOS builds of `35deac02` and `ddbb4963`. The Phase 7C local harness adapts the 7B row assertion to expect all rows in the older build while keeping the same fixture, UI timing boundaries and readback. For the photo benchmark, set `KEPT_IMAGE_BENCHMARK_INPUTS` to the newline-separated absolute paths of the two JPEGs in `apps/web/e2e/fixtures` and run `swift test -c release --package-path apps/ios/NativeStore --filter PhotoBenchmark`. [Benchmark commands](ios-phase7b-system-performance.md#reproduce-for-phase-7c)

## Readiness verdict

| Area | Verdict | Basis |
| --- | --- | --- |
| Implementation completeness | **PASS WITH LIMITATIONS** | All nine implementation stages are present and the confirmed defects in the reviewed scope are fixed. The broad release CI and hardware-dependent acceptance remain open. |
| Integration correctness | **PASS WITH LIMITATIONS** | Phase 7B is integrated on `main`. Branch ancestry, bundled assets, Release builds and qualified test paths check out. Phase 7C still needs integration. |
| Feature parity | **PASS WITH LIMITATIONS** | Focused native, server and Chromium regressions passed after fixture corrections. The cached pagination and Browser Find boundary are deliberate interaction changes. |
| Performance verification | **PASS WITH LIMITATIONS** | Reproduced startup and row bounds, bridge payload and lookup reductions, and the scoped SQLite tradeoff. Device and multi-subsystem timing remain open. |
| Data integrity | **PASS WITH LIMITATIONS** | Scoped cache, pending originals, replay, reopen and permission fault fixtures passed. Sustained device disk failures and kill-during-write behavior remain open. |
| Security | **PASS WITH LIMITATIONS** | Server access-control tests and fixture isolation checks passed. Signed device auth remains open. |
| Physical-device qualification | **NOT VERIFIED** | The signed candidate was built locally. Camera, NFC, printer, provider, accessibility and performance results require a physical fixture run. |
| Readiness for personal use | **PASS WITH LIMITATIONS** | This is a locally qualified candidate for isolated use. Full hardware readiness awaits the device gate. |

Further general architectural migration needs a measured device bottleneck. The cache benchmarks support the existing JSON row and indexed TypeScript. Optional future work is the device-based qualification described above.
