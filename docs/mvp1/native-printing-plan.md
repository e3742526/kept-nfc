# Phase 6A: native printing engine

This plan replaces the generic Phase 6A brief with one fitted to the code on `main` at
`2d17b852`. It runs in its own worktree (`feat/native-printing`) alongside the Phase 1 image
engine, which owns image decoding, storage, caching and the photo bridge calls.

## What already exists

SheepKeep already has most of the brief's architecture. The plan keeps it and moves only the
parts that gain from native code.

| Layer | Where | State |
| --- | --- | --- |
| Label document | `apps/web/src/components/labels/thermal/document.ts` | Printer-independent. Physical stock and DPI produce a page of integer-dot ink rectangles and Courier text runs. QR modules (uqr, ECC M, 4-module quiet zone) and Code 128 bars are whole dots. Fit warnings cover 3-dot QR modules, dropped text and icons. |
| Profiles and stocks | `packages/shared` (`labelStock`, `thermalGeometry`, `PrinterProfile`) | DPI, printable width, media limits, calibration per stock. |
| Identity and history | `apps/server/src/labels`, `thermal/store.ts`, `thermal/jobs.ts` | Batches are reserved before printing. Reprints reuse identifiers. Print attempts record `uncertain` and `partial` states and ask before a reprint. |
| PDF | `thermal/pdf-renderer.ts` (pdf-lib in a worker) | Exact page size, vector rectangles, Courier. Used for web export, browser print and iPhone AirPrint. |
| NIIMBOT B1 Pro | `KeptNativeStore/NiimbotV4.swift`, `NiimbotBluetooth.swift` | V4 print task over CoreBluetooth, model check (4097), 300 DPI, up to 567 dots for metric stock and 576 for 2 × 1 inch stock, page counter polling and an `uncertain` result once a job has started. |
| LOSRECAL ITPP128 | `docs/runbooks/thermal-printing.md` | A 4BARCODE 4B-2054M clone (TSPL2, 203 DPI). Prints from macOS through the MIT community CUPS filter. |

## Measured problems this phase fixes

1. **Rasterization happens in the WebView.** Each B1 Pro page is drawn on a DOM canvas, read
   back with `getImageData`, packed bit by bit in JavaScript and sent as base64. A full job of 40
   50 × 20 mm pages crosses the bridge as 894 KB of JSON and base64.
2. **iPhone PDF output runs pdf-lib and base64 for nothing.** The studio renders a pdf-lib PDF
   for every prepared document, including Bluetooth jobs that never use it. AirPrint and share
   then base64-encode the PDF through `FileReader` so Swift can decode it again.
3. **The Bluetooth link polls.** Every wait (power on, discovery, connection, notification
   subscription, each reply and each write window) loops on a 10 ms sleep on the main actor.
   That is about 100 wakeups a second during a transfer, and nothing uses
   `peripheralIsReady(toSendWriteWithoutResponse:)`.
4. **Every job reconnects.** A status check followed by a print, or a 100-label batch split into
   40-page jobs, pays for BLE connection, service discovery and the greeting each time.

## Decisions

- **One layout engine.** The TypeScript document stays the single source of layout: it is shared
  with the web app, the server-side batch spec and the browser print path, and is already tested
  by decoding. Swift draws the finished document. It never re-lays out a label.
- **`KeptPrintKit` Swift module** in the existing `apps/ios/NativeStore` package. It holds the
  document model, one Core Graphics page drawer used for both the 1-bit raster and the PDF, the
  NIIMBOT protocol and the Bluetooth transport. `KeptNativeStore` re-exports it, so the Xcode
  project needs no change. The module builds and tests on macOS for later desktop reuse.
- **Documents cross the bridge, not pixels.** `printNiimbot` and `thermalPdf` keep their names
  and take the dot pages, with ink flattened to integer quadruples. Swift validates bounds,
  renders off the main actor, and keeps raster and PDF bytes native.
- **Event-driven Bluetooth.** Waits resume from CoreBluetooth delegate callbacks with a timeout
  task. The 10 ms gap after each image row packet stays: it matches the reference clients'
  packet interval and has hardware evidence behind it.
- **Short connection reuse.** After a clean job or status check the link stays open for 20
  seconds and the next job to the same printer reuses it. The reference NiimBlue client keeps
  one connection across jobs. A reused link that fails before the print starts is closed and the
  job reconnects once. Nothing that may have printed is retried.
- **No new desktop protocol code.** iOS cannot reach the USB printer. The supported routes are
  the macOS CUPS queue and a Raspberry Pi running CUPS with the same TSPL2 filter, shared over
  IPP/AirPrint. That needs a runbook, not a custom print server. A TSPL2 encoder waits for a
  route that can send raw commands.

## Out of scope

General image processing, photo storage and caching (Phase 1), NFC and UHF hardware (Phase 6B),
the label layout and identity model, firmware, media authentication, and Android, which has no
native shell in this repository (the web app covers it).

## Increments

1. Plan (this file).
2. `KeptPrintKit` target: move the NIIMBOT code and its tests unchanged.
3. Document model, page drawer, 1-bit raster and PDF renderer. Contract fixtures generated from
   the TypeScript renderer; Swift tests decode the QR and Code 128 with Vision and check every
   ink dot exactly.
4. Event-driven Bluetooth link, connection reuse and signposts.
5. Bridge and web: document payloads, no canvas packing, no pdf-lib or base64 on iPhone.
6. Raspberry Pi CUPS bridge runbook, hardware acceptance checklist and measurements.

## Shared files touched

Kept to small, separate hunks because Phase 1 also edits them:

- `apps/ios/ios/App/App/KeptBridge.swift`: the bodies of `printNiimbot` and `thermalPdf`, and
  `KeptLabelPDF.thermal`. No new plugin methods are registered.
- `apps/web/src/native/adapters.ts` and `bridge.ts`: the `thermalPdf` signature and
  implementation.
- `apps/ios/NativeStore/Package.swift`: the new target.

## Results

Branch `feat/native-printing`, measured on 2026-11-28 on an Apple M5 Mac. The JavaScript figures
use `@napi-rs/canvas` and pdf-lib in Node, standing in for the WebView; the Swift figures are a
release build of `KeptPrintKit` on macOS. Neither is an iPhone measurement. Three runs each;
ranges shown.

| Workload | Before | After |
| --- | --- | --- |
| B1 Pro, 40 labels (50 × 20 mm, 300 DPI): bridge payload | 894 KB | 138 KB |
| B1 Pro, 40 labels: page rasterization | 37–58 ms (canvas, bit packing, base64) | 0.11–0.22 ms a page in Swift, about 5–9 ms |
| AirPrint/share, 40 B1 Pro labels: PDF | 175–286 ms of pdf-lib, then 100 KB of base64 | 138 KB document; Swift PDF about 1 ms a page |
| AirPrint/share, 120 labels on 4 × 6 cut 2 × 2 (20 pages, 300 DPI) | 468–757 ms of pdf-lib, then 290 KB of base64 | 486 KB document; Swift PDF 3.3–3.5 ms a page |
| PDF rendered for a Bluetooth job that never uses it | every prepared document | none on iPhone |
| Main-actor wakeups while waiting on the B1 Pro | one every 10 ms per wait | none; delegate callbacks resume waits |
| Connection for a status check then a print, or the next 40-page job | reconnect and greet each time | reused within 20 s |

The PDF document payload is larger than the base64 PDF it replaces (1.4–1.7 times). It removes
the pdf-lib render, which ran in a worker after every layout change, and the WebView no longer
loads pdf-lib on iPhone. Rasterization was already cheap; native rendering does not change how
fast the printhead feeds labels.

### Printer status

| Printer | Discovery | Connection | Rendering | Transmission | Physical print verified |
| --- | --- | --- | --- | --- | --- |
| NIIMBOT B1 Pro (BLE, V4) | unchanged | event-driven, 20 s reuse | Swift raster, Vision-decoded in tests | unchanged packets; progress from the page counter | not yet with this branch |
| LOSRECAL ITPP128 (USB, TSPL2) on macOS | system | CUPS | Swift PDF on iPhone, pdf-lib on the web | CUPS filter | earlier 4 × 6 calibration only |
| LOSRECAL ITPP128 through a Raspberry Pi | AirPrint | IPP | Swift PDF | CUPS filter on the Pi | not yet run |

### Hardware acceptance for this branch

On an iPhone with a B1 Pro, use 50 × 20 mm stock for the batch tests. For the
2 × 1 inch roll, select **2 × 1 in** (**50.8 × 25.4 mm** in metric settings), prepare a calibration print,
print one copy, verify that exactly one label feeds, and scan its QR code.

1. Open a prepared thermal job and tap **Select printer → Find nearby printers**.
   Verify that the printer appears before selecting it.
2. Select the printer. Verify that SheepKeep connects, identifies it as a B1 Pro
   at 300 DPI, and restores it as the preferred printer after reopening the editor.
3. Print the calibration label via **Print on B1 Pro**. Check the border, ticks,
   identifier and QR position, then scan the QR. No iOS print dialog should open.
4. Check printer status, then print within 20 seconds to check connection reuse.
   Wait 30 seconds and print again to check reconnection.
5. Print a 3-label batch with 2 copies. The printed count should rise to 6.
   Turn the printer off between jobs, turn it on, and verify that the next job
   reconnects and prints once.
6. Try starting with the lid open or the roll removed. Check the reported error.
   Cancel a job after submission begins and check how many labels fed out before
   retrying. Open the lid during a separate job and verify that the job reports
   uncertain completion without opening the iOS print dialog.
7. Choose **System print dialog** or **Export PDF** for a 4 × 6 calibration page.
   Check the page size and QR on an AirPrint printer or the CUPS/IPP queue.

## Acceptance

- Swift and web tests pass; the iOS simulator build succeeds.
- QR and Code 128 decode from the Swift raster at 203 and 300 DPI on every fixture.
- No base64 raster or PDF crosses the bridge for thermal output.
- Bridge payload, render time and wakeup changes are measured and reported.
- B1 Pro printing, reuse and LOSRECAL-through-Pi are marked awaiting hardware verification
  until someone prints on physical stock.
