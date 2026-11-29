# Phase 7B system performance

The implementation started from clean `main` at `ddbb4963`, the Phase 7A release plus its README, comment, and CI reporting updates. It is on `optimization/phase-7b-system-performance`. The cache changes are in `5478b943` and the queue display changes in `8490bb0a`.

## Findings and decisions

| Workflow | Evidence | Decision |
| --- | --- | --- |
| Open a record whose detail is already cached | Every successful record reload could rebuild React cache state, serialize the full inventory, and issue a save. The 10,000-record fixture sent 8.35 MB each time. | Compare notes and ordered attachment IDs, names, and roles before replacing state or saving. A failed advisory write remains eligible for retry. |
| Detail read overlaps snapshot refresh | A refresh read the previous details before requesting pages. A phased integration fixture verifies both orderings, including a late detail for a removed item. | Serialize cache publication per session. Fetch pages outside the write queue. When another write commits during fetch, reconcile the latest persisted details against the completed snapshot before saving it. The Swift writer rechecks the active session inside the storage actor. |
| Changed record detail | A scoped SQLite JSON update reduced the 10,000-row bridge payload to 1,287 B, but took 41.52–54.04 ms median on the actor's storage path and wrote the same WAL volume as full replacement. | Reject the candidate. Keep the existing complete JSON row and the 32 MiB UTF-8 quota. The test-only prototype remains reproducible. |
| Browse with pending captures | At 10,000 records and 100 pending captures, the foreground workload visited 14 million inventory rows in linear destination lookups. Pending rows also built details for Logs while that screen was closed. | Reuse the existing per-array ID indexes for destination names and prepare Logs rows when Logs is open. Preserve pending and held capture controls, order, and destination text. |
| Photo, sync, file integrity, and print contention | The source paths retain the bounded photo scheduler, per-session transfer cancellation, and durable manifest and checksum checks. Focused tests covered queued cancellation, file-backed transfer cleanup, synced and held scope, and printer raster/PDF rendering. | Keep decoder capacity, sync durability, and checksums. Mixed live AI, camera/NFC, printing, and replay scheduling still need a coupled device trace for attribution. |
| Refresh, search, and dependencies | The real Swift adapter fetched and persisted the loopback snapshot in both simulator builds. The WebKit fixture preserved cached pagination and search results. | Keep the startup bounds, existing catalog hashes, and transfer/session policy. No server endpoint, schema, or dependency changes were needed for the measured hot paths. |

Cache changes touch the iPhone adapter path. The existing cache format, WAL with `synchronous=FULL`, and pending-capture tables and files are shared across the before and after builds. The phase adds no migration. A complete refresh can rebuild malformed advisory cache JSON.

## Measurements

Apple M5, macOS 27.2.1, Xcode 27.2, Node 24.22.3, and pnpm 11.23.0. The WebKit fixture loads the packaged production web assets and substitutes the Capacitor adapter. Figures are UTF-8 payload bytes before Capacitor framing. Timings are wall-clock medians with min–max spread from five interleaved fresh contexts per build. The Home endpoint is enabled Browse, the Browse endpoint is its total match count, and Search ends when a deterministic single result count appears.

| Records | Unchanged record payload before → after | Home ms before → after | Browse ms before → after | Search ms before → after |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 85,564 → 0 B | 191 [178–314] → 190 [171–249] | 52 [48–96] → 100 [51–338] | 13 [10–45] → 13 [11–38] |
| 1,000 | 835,748 → 0 B | 230 [170–233] → 194 [190–332] | 71 [45–842] → 50 [45–287] | 19 [18–38] → 23 [20–53] |
| 10,000 | 8,351,096 → 0 B | 273 [264–288] → 283 [268–289] | 53 [49–57] → 52 [45–56] | 93 [88–105] → 104 [90–111] |
| 20,000 | 16,713,148 → 0 B | 404 [398–415] → 417 [346–445] | 53 [42–59] → 58 [43–79] | 223 [182–231] → 214 [167–251] |

Every unchanged open issued zero full writes after the change. A changed detail issued one full write in both shipping versions. The no-pending UI timing distributions overlap. Cached Browse rendered 40 result rows in every cohort. The iOS startup bundle was 890,019 B at baseline and 891,225 B after the change, within the 935,000 B guard.

With 10,000 records and 100 pending captures, Browse measured 366 ms [101–414] before and 87 ms [81–333] after. Four of five pairs were faster. The timing spread was wide. A separate instrumented run counted a median of 14 million predicate visits to the 10,000-row inventory array before and zero after. The visit counter wraps `Array.find`, so its timings are recorded separately from the uninstrumented timings.

The Swift Release storage benchmark ran both implementations against the same on-disk fixture, five times each for the first and last record. A full write took 19.92 ms [17.24–21.88] and 18.09 ms [17.81–18.68] respectively. The SQLite JSON patch took 41.52 ms [36.36–62.00] and 54.04 ms [46.52–61.91]. Both wrote 8,425,432 B to the WAL after a truncating checkpoint. A small capture immediately behind the last-record save raised the combined median from 19.47 ms on the existing writer to 55.49 ms on the prototype. The host harness times SQLite and capture service work, with bridge transfer and JavaScript measured independently in WebKit.

## Verification and remaining work

- 59 focused Vitest cases and 13 native-app integration cases passed. The location-revocation fixture now waits for the control it needs before revoking access. Tests exercise both write orders, retry after storage failure, interrupted refresh, malformed cache, browsing, scoped restore, offline pending capture replay, Logs, and Assistant photo flows.
- 45 Swift cases passed across outbox, sync queue, transfer cancellation, photos, and print rendering. Two optional print artifact cases were skipped. The opt-in Swift storage benchmark passed independently. Type checking, Biome, web and iOS bundle checks, and Release simulator builds passed.
- Both Release iOS 27.0 simulator fixture builds reached Home with 1,000 stored records and settled one real native outbox capture. The loopback fixture verified the 37-byte PDF checksum and one upload per build. SQLite held one synced completion and zero pending captures in each simulator store. The fixture supplies the signed-in session and seed capture in disposable project copies. The production Release app launched to its sign-in screen. Simulator Keychain returned a missing-entitlement error for the unsigned build, so signed-in verification used the disposable fixture.
- A simulator Activity Monitor capture reported that the monitoring service was unavailable. Time Profiler captured the native app. Five alternating fixture relaunches per build sampled RSS three seconds after launch. The native process median was 284.14 → 284.02 MiB and WebContent was 280.98 → 281.42 MiB. Both ranges overlap. The simulator and host checks cover the named workloads. Physical-device launch and frame timing, sustained memory, thermal and battery behavior, accessibility, and live overlapping camera, NFC, printing, and AI remain open.
- A larger cache layout warrants design work if a device trace still attributes meaningful interaction or capture delay to changed-detail writes. Device qualification should also cover idle and return-to-idle memory and real network transitions. Backend database changes and broader suites are outside the tested changes.

## Reproduce for Phase 7C

Use disposable simulator data and the pinned Node and pnpm versions. Build the baseline at `ddbb4963` in its own checkout and the optimized package in this worktree. Save each `apps/web/dist-ios` output as `.tmp/phase7b/before` and `.tmp/phase7b/after` after running `pnpm --filter @kept/web build:ios`. Use the same Playwright WebKit build for both lanes. Install WebKit with `pnpm --filter @kept/web exec playwright install webkit` or point `KEPT_WEBKIT_EXECUTABLE` at a compatible local WebKit runner.

```sh
node apps/web/scripts/bench-phase7b.mjs .tmp/phase7b/before .tmp/phase7b/after
KEPT_BENCH_SIZES=10000 KEPT_BENCH_PENDING=100 KEPT_BENCH_COUNT_LOOKUPS=1 \
  node apps/web/scripts/bench-phase7b.mjs .tmp/phase7b/before .tmp/phase7b/after
node --input-type=module -e 'import {inventoryFixture} from "./apps/web/scripts/phase7b-fixture.mjs"; console.log(JSON.stringify(inventoryFixture(10000).cache))' \
  > .tmp/phase7b/inventory-10000.json
KEPT_INVENTORY_BENCHMARK_INPUT="$PWD/.tmp/phase7b/inventory-10000.json" \
  swift test -c release --package-path apps/ios/NativeStore --filter InventoryBenchmark
```

Repeat the pending case without `KEPT_BENCH_COUNT_LOOKUPS` for timing. Record the raw JSON lines, fixture size, outcome counts, host and browser versions, and the range of paired differences. The local results are under `.tmp/phase7b`. Run the final UI, type, and build checks with the repository scripts.

```sh
pnpm typecheck
pnpm exec vitest run --project @kept/web apps/web/src/native/{inventory,adapters,place-photo-cache,outbox,sync-queue}.test.ts
pnpm exec vitest run --project @kept/web apps/web/src/native/native-app.test.tsx -t 'unchanged online record|retries an unchanged detail|orders an inventory refresh|selected location is revoked|older inventory refresh|bounds cached Browse|pre-restore work|in History and Logs|offline capture of photo|pending place and item work|Assistant photos|discarded offline capture'
swift test --package-path apps/ios/NativeStore --filter 'OutboxTests|SyncQueueTests|SessionTransfersTests|PhotoTests|RenderTests'
pnpm --filter @kept/web build
pnpm --filter @kept/ios sync
```

The simulator fixture script copies the app project to scratch space and supplies a synthetic session at launch, without modifying the tracked app. Start the loopback server in another terminal. Build and install both variants on the same disposable booted iOS simulator with `SIMULATOR_ID` set to its ID.

```sh
node apps/web/scripts/serve-phase7b-ios.mjs
```

```sh
bash apps/ios/scripts/build-phase7b-fixture.sh .tmp/phase7b/before .tmp/phase7b/fixture-before before ddbb4963
bash apps/ios/scripts/build-phase7b-fixture.sh .tmp/phase7b/after .tmp/phase7b/fixture-after after
for lane in before after; do
  app="info.keptinventory.nfc.phase7b.$lane"
  xcrun simctl install "$SIMULATOR_ID" ".tmp/phase7b/fixture-$lane/derived/Build/Products/Release-iphonesimulator/App.app"
  SIMCTL_CHILD_KEPT_PHASE7B_SESSION=1 SIMCTL_CHILD_KEPT_PHASE7B_SEED_CAPTURE=1 \
    xcrun simctl launch "$SIMULATOR_ID" "$app"
done
```

Look for 1,000 items and a synced entry on Home. Confirm the upload and snapshot in the fixture log and inspect the corresponding read-only SQLite `cache`, `captures`, and `completions` rows. For paired process samples, terminate and relaunch one fixture at a time and use the simulator app PID and its WebContent process from the same simulator parent. Keep the restart interval, fixture, and elapsed time before sampling fixed.

For independent verification, replay a detail change through both refresh/write orders and reopen offline. Revoke a location while its record request is held and inspect the reopened cache on the same scoped account. Use the normal signed production build on a physical phone for latency, lifecycle, and hardware qualification. The optimization commits can be reverted independently. The cache commit bundles the web-side ordering and native session guard, which should be integrated together.
