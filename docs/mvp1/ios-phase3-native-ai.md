# Phase 3 native visual intelligence

Baseline `03af7dd1c97e4dfedac4c9e02eeec83edbbce1f5` was clean. Work is isolated on `optimization/phase-3-native-ai` in the `sheepkeep-ai` worktree. The goal is to reduce image traffic through WKWebView and stop obsolete inference while preserving existing inventory review, model selection and visual retrieval.

## Verified starting point and revised plan

| Area | Observed baseline | Implementation decision and acceptance |
| --- | --- | --- |
| Apple Intelligence | `KeptCaptureAI.swift` already uses a Swift Foundation Models session and an ImageIO-prepared CGImage. | Keep one context per recognition. Propagate cancellation and verify the availability gate on build. A reused session carries prior context and would change independent results. |
| ChatGPT and server photo AI | `ChatGPTPlan.swift` builds the existing multimodal payload, and `KeptCaptureAI.swift` sends native assets. Each capture photo yields a separate response. | Keep the prompts, JPEG profiles, request order, response schemas and merge behavior. Cancel native preparation and requests using the existing transfer owner. Verify cancellation and that a failed batch cannot post stale candidates. |
| Assistant | `native/assistant.tsx` uses `assistant/inputs.tsx` to encode a browser File, then serializes the photo in the Capacitor request. The server normalizes photos to 1024 pixels. | Reuse the native picker and leased file. Put only the asset ID and turn fields on the bridge. Keep the same turn endpoint, photo limit, idempotency, history and confirmation flow. Browser/File fallback stays available. Verify JPEG metadata, limits, request keys and immediate cleanup of abandoned assets. |
| Visual retrieval | Native asset uploads already use file-backed JPEG, and the UI retains/deletes the server input if upload completes after cancellation. OpenCLIP generation and matching live under `visual-search/` and `scripts/visual-retrieval/`. | Keep encoding, authorization, ranking and exact layer ownership. Make legacy File preparation abortable. Preserve late-response cleanup rather than aborting a sent upload before its server input is known. Verify search and cancellation fixtures. |
| Barcode and proposal merge | Native Vision supplies codes. Shared TypeScript validates GTINs and merges ordered evidence, with no image data required. | Keep shared parsing and normalization. Reuse existing parity tests. Deduplication, persistent caching, model warming and parallel provider calls need measured evidence and provider-quality tests before adoption. |

UIKit/Capacitor owns bridge, photo and session lifecycle. React owns forms and review state. SwiftPM and the existing App scheme build for iOS 18+. Foundation Models keeps its compiler and iOS availability checks. Existing permission strings, entitlements, signing and web fallback cover this scope. Android uses the web path and needs no native change in this phase.

## Execution and verification

1. Reuse Phase 1 ImageIO and Phase 5 transfer ownership for assistant attachment preparation and cancellation. Validate against the current Swift package and simulator/device SDK constraints first. Planned checks include selected Swift photo/transfer tests and compilation of the existing app scheme.
2. Route only existing photo operations through the native helpers. Validate native versus legacy inputs, duplicate starts, cancellation during preparation, discarded results, attachment cleanup, and byte counts at the bridge. Planned checks include focused native adapter/assistant, capture and visual search Vitest files.
3. Recheck the ordinary web assistant, server assistant and visual-search fixtures. Build the web bundle, sync the iOS assets, and build the iOS Simulator app. Inspect an existing simulator flow where available. Record what device hardware, signed build and live providers can and cannot establish.

The server contract and model outputs remain the comparison points. If the server cap, fallback path, or request identity differs from the observed source, revise the affected step before merging. The main risks are narrower photo formats, request replay after a lost reply, and late results from an abandoned view. Verify with image fixtures, stable idempotency and stale-work tests. The work is reversible by reverting the phase commits. There are no migrations, new dependencies, or external release steps. Integration and provider/device qualification stay separate. The executor owns the local worktree and updates the verification record below.

Self-review considered mixed bridge inputs, cancellation racing admission, signed URL lifetime, the existing visual input delete contract, and maintaining recorded prompt/output behavior. The plan keeps prior input limits and a File fallback, and labels exact bridge bytes separately from timing, CPU, battery and retrieval quality.

## Results

| Workflow | Verified behavior |
| --- | --- |
| Assistant attachment | The native picker uses a scoped Photos or Files asset. The WebView sends its ID and turn fields. Swift sends the existing JSON request with the same size limit, authorization and replay key. Native app fixtures cover a lost reply followed by retry and release after acceptance. The shared File path still passes its existing model filtering and confirmation tests. |
| Apple Intelligence, ChatGPT and server recognition | The request owner tracks image preparation and network or model work. Cancel suggestions reaches that owner and suppresses late results. Swift fixtures cover cancellation before admission, isolation from other transfers, and URLSession cancellation when a session ends. Prompts, response decoding and ordered proposal merging use the existing implementations. Provider quality is covered by recorded responses only. |
| Item details and barcode lookup | Photo details still use the selected files and the same review controls. Cancelling or leaving a view suppresses stale suggestions. Product lookup still prefers the existing Vision result and shared GTIN rules. |
| Visual retrieval | The file-based native upload still uses the existing JPEG and server-input cleanup path. The legacy file reader stops on cancellation before native upload. Its successful payload and query are unchanged. Real encoder contract tests and the household corpus check cover the existing OpenCLIP path. |

The assistant preserves eligible JPEGs byte for byte when their dimensions, size and recognized ImageIO metadata permit reuse. Photos that need work go through the existing ImageIO orientation, downsampling and flattening code. A simulator request initially exposed the unnecessary re-encode by increasing the 15,514-byte fixture to 24,725 bytes. The final fixture guards the original bytes. The server applies its existing normalization to both inputs.

| Workload | Baseline | Phase 3 | Measurement |
| --- | ---: | ---: | --- |
| Assistant bridge call arguments, one fixture JPEG | 21,017 B | 370 B | UTF-8 length of the serialized Capacitor argument object. Transport wrapper overhead is excluded. |
| Image Base64 in that bridge call | 20,688 B | 0 B | Length of the JPEG Base64 string in the old call. |
| Assistant JPEG on the server wire, same fixture | 15,514 B | 15,514 B | Decoded bytes. The simulator fixture asserts byte equality against the source. |
| Native server photo preparation and JSON serialization | 2 work submissions | 1 work submission | Source count on the same successful request. |
| Simulator requests after an early cancel and one subsequent send | — | 1 turn POST | Loopback backend and WebView fixture. |

The fixture was `apps/server/test/fixtures/eval/thing-mug.jpg`. The payload comparison serializes the old native HTTP arguments (`context`, `path`, `method`, `idempotencyKey`, and `body` containing the photo) and the new arguments (`context`, `threadId`, `assetId`, `requestId`, `idempotencyKey`, and text-only `body`). Count both with `Buffer.byteLength(JSON.stringify(args))`. Device startup, inference latency, memory, CPU, energy and thermal impact remain unmeasured.

## Retrieval quality

Both revisions used the same locally available pinned OpenCLIP encoder, Caltech archive hash, query manifest and scoring protocol. All 230 query-level first-correct ranks and outcomes matched. Full-image text returned the expected item first for 43 of 63 positive queries and in the top five for 53. Region-aware text returned 44 and 60 respectively. Photo queries returned 42 of 59 first and 48 in the top five. These are parity measurements for the existing fixture corpus. Live inventory results vary with photographed objects, coverage and indexed evidence.

## Verification and integration

- **Pass** `swift test --package-path apps/ios/NativeStore --filter 'PhotoTests|SessionTransfersTests'`.
- **Pass** focused Vitest files under `apps/web/src/native` for adapters, visual search and seven selected app scenarios. The shared web assistant and visual-search screen tests passed. The server assistant, visual-search route and provider tests passed. The configured real encoder passed all five cases in `encoder-contract.test.ts`.
- **Pass** `pnpm typecheck`, `pnpm lint`, `pnpm --filter @kept/web build`, and `pnpm --filter @kept/ios sync`. Lint reports 11 existing warnings.
- **Pass** Xcode 27.2 App scheme, Debug iOS Simulator and unsigned Release iOS device builds. The normal simulator app reached Home against a synthetic Keychain session and loopback fixture. A scratch simulator bundle exercised the production bridge with a leased JPEG, verified early cancellation, HTTP 202, and release. The React tests cover user interaction with the assistant and photo picker.
- **Pass** exact rank and outcome parity with the checkout's `scripts/visual-retrieval/qualify-household.py`. Use the existing archive and start the encoder from the pinned checkpoint. Run the same script before and after against that one encoder.
- **Device follow-up** Live Apple Intelligence and ChatGPT quality, physical Photos and camera behavior, energy and memory remain unverified. Simulator evidence covers bridge and lifecycle behavior. Existing provider selection, authorization and server contracts remain the basis for integration.

The implementation touches `KeptCaptureAI.swift`, the existing image processor and transfer owner, the bridge registration, and the React capture, assistant and visual-search adapters. The main integration points are `KeptBridge.swift`, `bridge.ts` and `adapters.ts`. Ship the native binary and its bundled web assets together. This work is local to the Phase 3 branch.

Apple documents that a Foundation Models session carries context between requests. Independent capture photos continue to use separate sessions. [LanguageModelSession](https://developer.apple.com/documentation/foundationmodels/languagemodelsession)
