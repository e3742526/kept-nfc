# iOS camera and scanning, Phase 2

Phase 2 asked for a native camera and a native live scanner wherever parity and a measured
benefit could be shown. A review of the code and measurements at `ccc87386` led to two small
changes. The native live scanner and the AVFoundation camera were not built.

## What the iPhone app does

| Workflow | Path | Phase 2 |
| --- | --- | --- |
| Take a photo (every photo control with `camera`) | WebKit's file input and system camera. The WebView holds the `File` and stages it in 512 KiB Base64 chunks. | Unchanged |
| Take a photo with `-KeptNativeCameraProfile YES` | `UIImagePickerController`, then a Phase 1 asset | Unchanged, still gated |
| Choose photos or files | `PHPickerViewController`, `UIDocumentPickerViewController`, Phase 1 assets | Unchanged |
| Thumbnails of a selection | `kept-image:` renditions through `PhotoWork` | Fixed |
| Live scanning: UPC capture, item label, label panel | `getUserMedia` preview, ZXing wasm | Decodes in a worker |
| Product codes in a taken or chosen photo | Vision, Phase 1 | Unchanged |
| Typed codes | React | Unchanged |

The shared scan, scan session, box check and capture screens belong to the browser app. The
iPhone app imports only `ScannerView` from them.

## Changes

**A full selection loses two thumbnails.** `PhotoWork` ran two jobs, queued 16 and refused the
rest. The WebView requests a selection's thumbnails together, and a selection holds up to 20.
A test with 20 photos failed with two `storage` errors. The queue now holds 64, the number of
requests the `kept-image:` scheme admits. Two decoders still run at a time, and a waiting job
holds no pixels.

**Live scanning decoded on the main thread.** The three iPhone scanners now use the existing
scan worker (`camera/worker-detect.ts`) through `native/scan-decoder.ts`. The camera,
preview, screens, formats, payloads, duplicate suppression and manual entry are the same.
One worker serves all scanners on WebViews with 2D OffscreenCanvas. Older WebViews use the
main-thread decoder. The scan loop also falls back if the worker fails to load, has no decoder,
or doesn't answer within 8 s.

## Why there is no native live scanner

- **Preview.** All three scanners sit inline in React screens. `AVCaptureVideoPreviewLayer` is
  a UIKit layer. Over the WebView, it would have to follow scrolling and would cover the fixed
  tab bar, the capture actions and the in-view **Close camera** button. Behind the WebView,
  every ancestor background would have to become transparent. A full-screen scanner would
  redesign three screens, including the one that listens for NFC while the camera looks.
- **Frames.** Sending WebView frames to Vision puts pixels on the bridge.
- **Evidence.** Nothing here measures the camera, battery or detection on an iPhone.
  `AVCaptureMetadataOutput` only reads from a capture device, so a build without one can't
  show that it reads what ZXing reads.

Revisit this if a device profile shows that the worker path is too slow to a first read, or
costs too much energy or heat. `AVCaptureMetadataOutput` is the first candidate.

## Why the camera is unchanged

AVFoundation would need a new shutter screen and its flash, zoom, focus and retake controls.
`UIImagePickerController` is already native. Its remaining gate is the physical check in
[Phase 1](ios-image-pipeline.md), which has not been run.

That check matters: with the gate off, camera photos miss the Phase 1 file path. On device,
also compare metadata. UIKit documents `imageURL` for chosen media, so the camera path is
expected to take the `jpegData(0.95)` branch, which decodes and encodes again and may drop
capture metadata. This has not been observed on a phone.

## Barcode formats

The iPhone's live decoder is the same ZXing build as before. "Fixture" means
`scanner.decode.test.ts` reads a generated symbol. The AVFoundation column is for a later
decision and comes from the iOS SDK headers.

| Format | Live, ZXing | AVFoundation type | Still photo, Vision |
| --- | --- | --- | --- |
| `qr_code` | Fixture | Yes | Not requested |
| `ean_13` | Fixture | Yes | Mac check |
| `ean_8` | No fixture | Yes | Mac check |
| `upc_a` | Fixture | None of its own: EAN-13 with a leading 0 | Mac check, as EAN-13 |
| `upc_e` | Fixture | Yes | Mac check, 8 digits |
| `code_128` | No fixture | Yes | Mac check |
| `data_matrix` | Fixture, with GS1 | Yes | Not requested |
| `code_39`, `code_93` | Fixture | Yes | Not requested |
| `itf` | Fixture | ITF-14 and Interleaved 2 of 5 | Mac check, ITF-14 |
| `codabar` | Fixture | iOS 15.4; the app supports 15.0 | Not requested |
| `pdf417`, `aztec` | Fixture | Yes | Not requested |

"Mac check" is one run of the app's Vision request on macOS over generated symbols. Its
payloads kept leading zeros and check digits in the forms `parseScan` accepts. No format has
been checked with a physical camera.

## Measurements

None of these are iPhone measurements. The Mac was heavily loaded by other work.

**ZXing alone**, Node on the Mac, 960 × 540 synthetic cluttered frames, 80 frames each:

| Frame | Median | p95 |
| --- | ---: | ---: |
| No code | 12.8 ms | 34.9 ms |
| QR code | 11.8 ms | 25.0 ms |

**Per step**, WKWebView in an iOS 27 Simulator, Debug app, `capacitor://` and the app's
content policy. The camera was a 1920 × 1080 canvas stream. Medians of 40 calls over two
rounds, load average about 80 to 230:

| Step | Per frame |
| --- | ---: |
| Main-thread path: draw the frame and read its pixels | 7 ms |
| Main-thread path: ZXing, which runs on that thread | 8–12 ms |
| Worker path: `createImageBitmap` with resize, the part left on the main thread | 3–4 ms |

**The whole loop**, same setup. A `MessageChannel` loop recorded how long the main thread was
held. Four alternating 8 s trials each, load average about 60 to 150:

| | Main thread | Worker |
| --- | ---: | ---: |
| Frames read per trial | 59, 59, 59, 46 | 58, 59, 59, 59 |
| Stalls over 16.7 ms per trial | 19, 15, 37, 50 | 11, 4, 19, 16 |
| Time held in stretches over 8 ms, ms per second | 128, 132, 141, 525 | 118, 98, 124, 124 |

Idle trials held 2 to 60 ms per second. The worker roughly halved stalls longer than a
display frame. Total held time fell much less, by about 10% in the typical trial, although
the per-step figures suggest more. In an earlier run at a load average above 200, the worker
showed no reduction in total held time. The synthetic video and the probe share the machine, so treat the size of the
gain as unproven until a phone profile.

In the same app the worker loaded the wasm and decoded 43 of 43 frames with the same text,
format and box as the main thread. With the worker script removed, the loop moved to the
main thread, read the label and never reported the scanner as unavailable.

## Checks

- `swift test --package-path apps/ios/NativeStore`: passed, with 3 opt-in or host-dependent
  tests skipped.
- `pnpm exec vitest run --project @kept/web src/camera src/components/scan
  src/components/boxcheck src/native`: 395 passed. `iphone-labels.test.ts` fails to load and
  one Arabic case in `scan-screen.test.tsx` fails; both also fail at `ccc87386`.
- `pnpm typecheck`, Biome on changed files, both i18n checks, the browser and iOS web builds,
  and a Debug Simulator build of the app: passed.

## On an iPhone, still to do

Record the model, iOS version, build and commit. Use a disposable household.

1. In each of the three scanners: first open, reopen, **Close camera**, leave the screen,
   background and return.
2. Label panel **Identify**: a QR read while NFC listens, then an NFC read while the camera
   looks.
3. Read every format above, including small thermal labels, low light and glare.
4. In Web Inspector, confirm the `scan` worker is running. Compare time to first read and
   Time Profiler main-thread samples against `ccc87386`, then check energy and heat.
5. Deny camera access and confirm typed entry still works.
6. Select 20 photos and confirm all 20 thumbnails appear.
7. Run the Phase 1 camera procedure with `-KeptNativeCameraProfile YES`.

## Not changed

No new camera controls, formats, workflows, bridge methods, Swift packages, dependencies,
entitlements, server endpoints or schema. NFC, printing, AI, search and sync code is as it was.
The browser app's scanners decode where they did. `ScannerView` has one new optional prop.

The browser scan session still starts a worker on each mount and stops it only on error.
That code is outside this change.
