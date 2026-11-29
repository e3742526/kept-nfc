# Phase 7A iPhone startup and Browse responsiveness

Phase 7A started from a clean `35deac02342c4a4ccc3dfd23ea9a5bd048c1e8f3` on `main`. The implementation lives in the `sheepkeep-ui` worktree on `optimization/phase-7a-ui-startup`. The deliverable keeps the iOS 18+ UIKit and Capacitor host, the React interface and the existing service contracts.

## Audit and revised plan

| Workflow | Evidence at the baseline | Decision |
| --- | --- | --- |
| Open Home with a saved account | The native HTML preloaded 51 JavaScript files. `native/main.tsx` eagerly imported the Scan tools and activity views. English loaded through a separate locale catalog before React rendered. | Do the highest-impact startup split first. Load Scan, Find, NFC enrollment, History and Logs when opened. Keep navigation visible during those imports. Preserve locale activation, scoped cache hydration and sign-in timing. |
| Open cached Browse | `native/browse.tsx` filtered and sorted the entire inventory, then computed paths, categories and JSX for every match. At 10,000 matches it mounted 10,000 list items. | Keep filtering, sorting and counting across the whole authorized cache. Prepare paths and cards for a page of up to 40 matches, using the existing server page size for consistency. |
| Search after a cached record update | `native/inventory.ts` keyed normalized search text by the cache object. A note or attachment update invalidated search text for every unchanged item even though the item and code arrays stayed the same. | Reuse the code index while its two source arrays are shared. Recompute a row's terms when its row or detail changes. Keep the same prefix, alias, code, note and attachment rules. |
| Hydration, writeback and refresh | `readInventory` still parses a snapshot from the Swift outbox. `cacheDetail` and `loadInventory` still serialize the full cached snapshot for persistence. Refresh already uses a smaller Swift projection for the retained catalogs and details. | Keep the existing fast cache-first path and durability behavior. Measure bridge and serialization phases on a phone before changing the storage contract. |
| Photos, camera, AI, transfers and printing | The integrated app uses ImageIO and file leases in `KeptPhotos.swift` and the Swift package, native camera and NFC adapters, `KeptCaptureAI.swift` and `ChatGPTPlan.swift`, `SessionTransfers.swift` and `SyncQueue.swift`, and Swift print rendering. | Keep those paths. The SQLite outbox stores the cached inventory JSON by account context. Home and Browse query that snapshot in TypeScript. |

The changed entry points are [main.tsx](../../apps/web/src/native/main.tsx), [label-panel.tsx](../../apps/web/src/native/label-panel.tsx), [labels.ts](../../apps/web/src/native/labels.ts), [browse.tsx](../../apps/web/src/native/browse.tsx) and [inventory.ts](../../apps/web/src/native/inventory.ts). The deferred screens share the existing localized loading status. The saved Find target uses its original key and scope. The cached Browse page persists through a record round trip and a list or grid switch. Opening a new Browse preset or changing a sort or filter starts at page one. Previous and Next move focus to the live results status above the rows. The full count and ordering stay available, and bulk selection still uses record IDs. Server Browse keeps its cursor-based Load more behavior.

## Measured results

| Metric | Before | After | Change |
| --- | ---: | ---: | ---: |
| JavaScript imported or preloaded directly by native HTML | 1,222,690 B | 889,939 B | −27.2% |
| Same files, summed per-file gzip at level 6 | 386,927 B | 285,604 B | −26.2% |
| JavaScript requested through usable Home, including English catalog | 1,603,123 B across 52 files | 1,270,372 B across 50 files | −20.8% raw bytes |
| Usable Home with 1,000 cached records | 181 ms | 187 ms | +3.3% |
| Usable Home with 10,000 cached records | 199 ms | 179 ms | −10.1% |
| Open cached Browse with 1,000 matches | 218 ms | 51 ms | −76.6% |
| Open cached Browse with 10,000 matches | 2,138 ms | 48 ms | −97.8% |
| Cold History tab to screen heading, 1,000-record fixture | 15 ms | 46 ms | +31 ms |
| Cold Scan tab to screen heading, 1,000-record fixture | 29 ms | 49 ms | +20 ms |
| Mounted result rows with 10,000 cached matches | 10,000 | 40 | −99.6% |
| Warm cached search after replacing one record detail, 10,000 records | 19.42 ms | 0.57 ms | −97.1% |

The timing comparison uses packaged production web assets in headless Playwright WebKit on an Apple Silicon Mac running macOS 27.2.1. Each startup and Browse median covers five fresh browser contexts at 390 × 844. A synthetic Capacitor bridge supplied the same scoped JSON cache to both builds. The server calls failed locally to exercise offline behavior. Startup runs from navigation to the enabled Browse control. Browse runs from initiating the click to the full count appearing. A sample includes Playwright click overhead. History and Scan run from their first tap to the screen heading appearing. Home timing varied by run and inventory size. The search microbenchmark uses 15 timed Vitest samples after a warm-up query. Each iteration asserts the expected record ID.

The iOS bundle guard now caps the HTML's startup JavaScript at 935,000 bytes, about 5% above the measured build. The guard also retains the existing legacy-font check. The regression test checks the 40-row bound, total, focus, final partial page, record return, grid switch and query reset. [Bundle guard](../../apps/web/scripts/check-ios-bundle.mjs) · [Browse regression](../../apps/web/src/native/native-app.test.tsx) · [Search regression](../../apps/web/src/native/inventory.test.ts)

## Verification and tradeoffs

- The optimized production artifact in WebKit advanced and reversed cached pages, focused and updated the results status, and found a record on a later page through search. The browser fixture exercised 1,000 and 10,000 records without uncaught page errors. It also verified switching to More while the History chunk was held, then reopening History.
- The iOS 27.0 simulator built and launched the actual App scheme. The app reached Home with 85 records from a loopback snapshot through the Swift bridge. The simulator smoke covers launch and native hydration. The WebKit fixture and React integration tests cover Browse interaction. Layout and focus were checked with browser automation. VoiceOver behavior still needs a device pass.
- The inventory test file passed 17 cases. The focused native app run passed 21 cases covering cached Browse, online and offline search, History and Logs, QR and NFC, visual search, Assistant photos, offline capture replay and pending item and place recovery. Unrelated cases were skipped.
- Repository type checking, Biome on changed source, the standard web build and its bundle budgets, and Capacitor sync passed. The simulator build emitted existing Swift conformance, capture and print deprecation warnings.
- Explicit cached pages keep DOM work bounded with native list semantics, stable order, variable-height names and both layouts. A fixed-height window would clip variable-height cards. A dynamic window would need more machinery for focus, grid sizing and VoiceOver. Browser Find now reaches the current cached page. Browse Search continues to cover all cached matches.
- First navigation to a deferred feature incurs an import of local assets and works offline. The initial Suspense implementation took about 800 ms to reveal a cold Scan or History screen in the browser fixture. The final loader shows the same loading status and reveals the screen as soon as its chunk resolves, with navigation still available on tab destinations. Existing locale, gallery loading and photo sizing were retained because these samples did not establish an improvement for changing them.
- Frame time, WebView and native CPU, peak memory, battery, thermals, concurrent live AI and transfer contention, and on-device cold launch were outside these measurements. Verify VoiceOver and RTL, real photos and provider calls, Core NFC and printing on a physical iPhone. Repeat foreground interaction during large queue replay and image processing on that device.

## Phase 7B priorities

The [Phase 7B results](ios-phase7b-system-performance.md) record how these candidates were tested.

1. Trace cold launch and background refresh on the same iPhone with small and large scopes. Time the bridge read, cache parse, React commits and first input separately. Attribute CPU and RSS to the app and WebContent processes. Start at `KeptBridge.swift` actions `cached` and `saveCache`, `Outbox.swift` and the `readInventory` and `cacheDetail` call sites.
2. Measure active bytes and write amplification for details and snapshots. Explore scoped detail updates or a native query projection if the full-cache overhead is material. Preserve location revocation, restore epochs, atomic publication, backwards compatibility and offline search rules. A full snapshot or a filtered projection that replaces its code arrays can still rebuild search terms.
3. Run repeatable scrolling and typing traces in Browse, Rooms, unplaced inventory and container contents. Inspect path and ancestry work, image decoding, layout, paint and frame delivery with realistic nested inventories. Sanity-check progress event rates during sync and compare time blocked by `SessionTransfers`, photo work, AI and printing before considering concurrency, scheduling or dependency changes.

## Git and repeatability

Implementation commits are `3f36750f` (defer Scan and activity), `1df64678` (bound Browse and retain search work) and `3206bbb0` (reveal deferred screens promptly). The subsequent documentation commit contains this record. Likely merge overlap is the native app shell, native integration tests and startup budget. Keep the screen boundaries and updated budget together when integrating. The standard web entry point also serves Android browsers.

```sh
pnpm typecheck
pnpm exec biome check apps/web/scripts/check-ios-bundle.mjs apps/web/src/native/{browse.tsx,inventory.ts,inventory.test.ts,label-panel.tsx,labels.ts,main.tsx,native-app.test.tsx}
pnpm exec vitest run --project @kept/web apps/web/src/native/inventory.test.ts
pnpm exec vitest run --project @kept/web apps/web/src/native/native-app.test.tsx -t 'cached Browse|in History and Logs|keeps Scan in the tab bar|NFC|QR|opens photo search from Browse|inventory search|offline capture of photo|pending place and item work|Assistant photos'
pnpm --filter @kept/web build
pnpm --filter @kept/ios sync
```

The local comparison inputs and outputs are in `.tmp/phase7a` in this worktree. Build the baseline revision and the optimized code with `pnpm --filter @kept/web build:ios` and copy each `apps/web/dist-ios` output to `.tmp/phase7a/before` and `.tmp/phase7a/after`. Serve them with `python3 -m http.server 41677 --bind 127.0.0.1 --directory .tmp/phase7a`. In a Python environment with Playwright and the benchmark's WebKit binary, run `python .tmp/phase7a/browser.py before 10000 webkit` and its `after` counterpart. Repeat with 1,000. Add `History` or `Scan` as the fourth argument for cold tab navigation, or use `LateHistory` with the optimized build for the in-flight navigation check. The search fixture is `.tmp/phase7a/phase7-measure.test.ts`. Copy it into `apps/web/src/native/` of each comparison checkout and run `pnpm exec vitest run --project @kept/web --silent=false apps/web/src/native/phase7-measure.test.ts` to print the samples. Remove the copied fixture after running it.
