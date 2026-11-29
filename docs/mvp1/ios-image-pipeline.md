# iOS image pipeline Phase 1

The iPhone app now keeps Photos selections in native files from import through preview,
AI preparation and outbox staging. Native-selected photos send descriptors through
Capacitor. The original uploads from a protected file and remains independently available
through the existing inventory and Quick Look routes.

## Changed paths

| Stage | Baseline at `2d17b852` | Phase 1 |
| --- | --- | --- |
| Select and save | WebView `File` objects, blob previews and 512 KiB Base64 staging chunks | PhotosUI file representations copied while valid, with opaque IDs and a native outbox staging call. Photo controls that previously offered a Files choice keep it through the system document picker. The explicit Files and clipboard controls and PDF attachments retain their WebView route. |
| Preview | WebView decoded newly selected originals. The server generated 400 px thumbnails, 1200 px share images and 2048 px displays. | ImageIO generates 256 or 512 px local previews on demand. Browse, rooms and galleries keep using signed server renditions and lazy loading. |
| Upload and sync | Native file-backed original upload, with a JPEG display fallback buffered in Swift | Existing original upload, IDs, checksums and durable queue. The same ImageIO processor prepares the display fallback and streams it from a file. |
| AI and search | Capture suggestions used a WebView-prepared Base64 JPEG. Photo search sent a whole Base64 file to Swift. | Apple Intelligence receives downsampled pixels. Search receives a file-backed JPEG over the binary endpoint. Swift encodes only for the existing server and ChatGPT JSON APIs. Vision supplies still-photo product codes to the existing validation. |
| Offline place covers | Base64 JPEG in the SQLite cache, then a decoded blob URL in the WebView | Protected JPEG files and cover identity in SQLite. Legacy covers remain readable until refreshed. One authorized signed-file lookup fills a cold cover. |

`PhotoProcessor.swift` owns metadata, orientation, downsampling and encoding.
`PhotoWork.swift` allows two active operations and 16 queued operations.
`PhotoFiles.swift` owns temporary selections, shared preview work, the 32 MiB derivative
budget and the 20-place offline cover limit. Image rendering and hashing run away from
the main actor. WebKit owns decoded display memory. The image-only scheme checks the
current Keychain connection and resolves tokens issued for that scope. Cover replacement
and sign-out invalidate tokens. Temporary work is cleaned up independently from pending
and held outbox originals.

`KeptPhotos.swift` connects PhotosUI and WebKit to the existing bridge. The native media,
capture and search adapters and React photo controls consume its descriptors.
`Outbox.swift` retains its manifest, checksum, repair and completion rules. The old
standalone Swift visual-query JPEG implementation was removed in favor of the shared
processor. The existing server endpoints, database, sync payload, package dependencies,
deployment target and entitlements support both client versions. Rolling back the cache
change may require reconnecting to regenerate disposable offline covers.

The single-photo UIKit camera is available for qualification with
`-KeptNativeCameraProfile YES` in the Xcode launch arguments. Normal builds use the
established WebView capture control until the native camera passes physical checks.
The full batch camera, visual indexing and sync redesign remain future work.

## Measured staging

Apple M5, macOS 26.6.2, Swift Release, local APFS. Five paired runs per row with
alternating order. Each run included staging, the durable outbox commit and verification
of every original hash. The legacy driver models the production 512 KiB chunk loop and
native decoder with Swift Base64 encoding. The file driver runs the new app's outbox
staging path. The host comparison excludes WebView IPC, acquisition, rendering, network
transfer and sync replay.

| Workload | Legacy median ms (range) | Native file median ms (range) | Median reduction | Legacy → file staging calls | Legacy → file image bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 × 4032 × 3024 | 10.62 (9.68–21.14) | 7.07 (5.48–11.11) | 33.5% | 6 → 1 | 4,102,204 → 0 |
| 1 × 8192 × 6144 | 24.39 (22.12–63.69) | 9.88 (8.29–12.62) | 59.5% | 16 → 1 | 10,485,916 → 0 |
| 25 mixed photos | 424.82 (314.88–529.47) | 176.89 (131.60–297.29) | 58.4% | 270 → 25 | 179,159,644 → 0 |
| 100 mixed photos | 1605.11 (1191.73–2613.21) | 714.90 (574.59–975.08) | 55.5% | 1100 → 100 | 729,406,000 → 0 |

The 12 MP single-photo ranges overlap. The 50 MP photo is a large-image proxy for a
48 MP camera original. The batch driver repeats these two inputs across groups of up to
20, with preloaded input data and warm filesystem caches. The timing spread warrants
re-checking the magnitude on an otherwise idle device. Staging call and payload counts
were identical in every run.

Reproduce with ordinary JPEG originals between 1 and 25 MiB. Give
`KEPT_IMAGE_BENCHMARK_INPUTS` newline-separated local paths and run the benchmark from the
repository root. It prints individual runs and checks readback hashes. The published
inputs are [Street to Kitchen interior by Valereee (CC0)](https://commons.wikimedia.org/wiki/File:Street_to_Kitchen_interior.jpg)
and [Apple-iPhone.jpeg by IPHONE ONE (CC BY-SA 4.0)](https://commons.wikimedia.org/wiki/File:Apple-iPhone.jpeg).

```sh
KEPT_IMAGE_BENCHMARK_INPUTS="$(printf '%s\n' "$fixture_photo_12mp" "$fixture_photo_large")" \
  swift test -c release --package-path apps/ios/NativeStore --filter PhotoBenchmark
```

## Verification

- **iOS Simulator** — Release build with a disposable HTTPS Fastify fixture. The
  fixture preloaded a real Kept native session and supplied the two public photos
  through `NSItemProvider`. The bundled React capture path rendered both native 256 px
  previews and recorded one staging call with zero image bytes for each original.
  A single capture survived force-quit while the fixture server was unreachable.
  On reconnect, the server received two byte-identical originals, accepted the
  565,557-byte binary fallback display for the large photo, and recorded one item
  with two attachments. The Workshop reference cover rendered from its 35,234-byte
  protected file after another offline relaunch. The SQLite entry held its metadata.
  The source chooser displayed Photos and Files, and its Photos choice opened the
  system Photos picker.
- **AI transport** — The same fixture received a JSON proposal request and a
  1,194,648-byte binary search input from native photo handles. It returned the
  configured provider-unavailable responses. Provider inference and native barcode
  accuracy still require hardware or a provider-enabled fixture.
- **Automated checks** — 21 focused Swift tests passed for file-backed commit and repair,
  scopes, queued cancellation, HEIC, EXIF, alpha, malformed inputs, coalescing and
  cache eviction. 149 focused web tests passed for descriptor staging, legacy chunks,
  capture, visual search, photo details, and place-photo editing and invalidation.
  64 server tests passed and two were skipped. Their fixtures cover original and
  derivative upload, signed reads, sync compatibility and AI endpoints. All six
  browser photo-viewer end-to-end tests passed at phone and desktop sizes.
  The workspace typecheck and i18n check, browser build, and iOS Release builds for
  Simulator and unsigned arm64 passed.

## Physical-device procedure

Build the baseline instrumentation commit `e63c6ba3` and the feature branch in Release for
the same iPhone, using a disposable HTTPS household and identical fixtures. In an
inspectable QA build set `sessionStorage.keptImageProfile = '1'` in Safari Web Inspector.
Collect `kept.image.*` performance entries and the native `Images` signposts. Use
Time Profiler for main-thread work, Allocations for app and WebContent memory, and
Animation Hitches for the 500-thumb and 1,000-image browsing passes. Record display
refresh rate, thermal state, power mode and network conditions. Run cold and warm
trials separately, verify the same visible and durable outcomes, and record canceled
and failed attempts alongside successes.

Exercise the actual Photos picker, camera permission and cancellation, 12 MP and
48 MP capture, iCloud-managed Photos, 25- and 100-photo batches, loss of connectivity,
low storage, mid-save interruption, shared attachments, and camera and AI workflows.
Compare camera orientation, metadata and image detail before enabling the native
camera by default. Gallery frame rates, sustained device memory, energy, and
physical camera and provider results are still pending. No production rollout is part
of this change.
